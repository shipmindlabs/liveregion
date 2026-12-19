/**
 * Where the parts added last meet each other: a per-message hold and a slot, a
 * reporter that calls back into the queue it is reporting on, and a driver that
 * is stopped under a message carrying its own hold.
 *
 * The queue and the driver both, because several of these only go wrong once a
 * timer has been armed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  Announcer,
  MAX_CLEAR_MS,
  type Announcement,
  type QueueOptions,
} from "../src/announcer.ts";
import { Driver } from "../src/driver.ts";

function driverUnderTest(options: QueueOptions = {}) {
  const painted: Array<[string, string]> = [];
  const driver = new Driver(new Announcer(options), (polite, assertive) => {
    painted.push([polite, assertive]);
  });
  return {
    driver,
    painted,
    regions: (): readonly [string, string] => painted.at(-1) ?? ["", ""],
  };
}

// A key is a key by being given, not by being truthy: a caller keying slots on
// something that can be empty would otherwise find that value queueing a
// history while every other one supersedes itself.
test("an empty string is a key like any other, not an absent one", () => {
  const announcer = new Announcer();
  announcer.announce("Holding");
  announcer.announce("1 of 3 uploaded", { replaces: "" });
  announcer.announce("2 of 3 uploaded", { replaces: "" });
  announcer.announce("Saved");
  announcer.announce("3 of 3 uploaded", { replaces: "" });

  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["3 of 3 uploaded", "Saved"],
    "one waiting value, in the place the first one took",
  );
});

// Superseding is about the order, and making a repeat distinct is about the
// text: a caller who handles the second themselves still gets the first.
test("a slot still supersedes with deduplication off", () => {
  const announcer = new Announcer({ deduplicate: false });
  announcer.announce("Uploading");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });

  assert.deepEqual(
    announcer.waiting.map((a) => a.text),
    ["1 of 2 uploaded"],
    "the fresher value, left exactly as it was given",
  );
});

test("a superseded value takes the slot's place, not its identity", () => {
  const delivered: Announcement[] = [];
  const announcer = new Announcer({ onDeliver: (a) => delivered.push(a) });

  announcer.announce("Uploading");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  const superseded = announcer.waiting[0]!;
  announcer.announce("2 of 2 uploaded", { replaces: "upload" });
  announcer.advance();

  assert.ok(
    announcer.current!.id > superseded.id,
    "a message queued after the one it replaced, not that one edited",
  );
  assert.ok(
    !delivered.some((a) => a.id === superseded.id),
    "and the value nobody heard is reported to nobody",
  );
  assert.equal(
    delivered.at(-1),
    announcer.current,
    "what is reported is the announcement the region is showing",
  );
});

// The hold is checked before the slot is looked up, so a bad option costs the
// caller the message they wrote and not the value already waiting under its
// key: a progress counter that throws once would otherwise lose its place.
test("a refused hold leaves the value waiting in the slot alone", () => {
  const announcer = new Announcer();
  announcer.announce("Uploading");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });

  assert.throws(
    () => announcer.announce("2 of 2 uploaded", { replaces: "upload", holdMs: 0 }),
    RangeError,
  );

  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["1 of 2 uploaded"],
    "the slot still holds the value it held",
  );
});

// What is showing is not a slot, in either region: an alert being read is not
// cut off by a fresher one under the same key.
test("an assertive value showing keeps its hold against a fresher one", () => {
  const announcer = new Announcer();
  announcer.announce("Upload failed", { politeness: "assertive", replaces: "upload" });
  announcer.announce("A");
  announcer.announce("Upload failed again", {
    politeness: "assertive",
    replaces: "upload",
  });

  assert.equal(announcer.current?.message, "Upload failed");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["Upload failed again", "A"],
    "the fresher alert waits behind it, and still ahead of the polite one",
  );
});

// clear() is one of the three ways a queued message is dropped, and a reporter
// is allowed to be the one asking for it: an error handler that logs and resets
// the page runs inside the delivery of the message it is logging.
test("an onDeliver that clears drops the queue it was reporting on", () => {
  const log: string[] = [];
  const announcer: Announcer = new Announcer({
    onDeliver: (a) => {
      log.push(a.message);
      if (a.message === "B") announcer.clear();
    },
  });

  announcer.announce("A").announce("B").announce("C");

  assert.equal(announcer.advance(), null, "the message that cleared left nothing current");
  assert.deepEqual(announcer.waiting, []);
  assert.deepEqual(log, ["A", "B"], "B was current, and C never became so");
});

// The message is current before the callback runs, so a reporter that announces
// under the key it was just given finds no slot to take: the value showing is
// not in the queue, and the follow-up waits behind it.
test("a reporter announcing under its own key opens a new slot", () => {
  const announcer: Announcer = new Announcer({
    onDeliver: (a) => {
      if (a.message === "1 of 2 uploaded") {
        announcer.announce("2 of 2 uploaded", { replaces: "upload" });
      }
    },
  });

  announcer.announce("1 of 2 uploaded", { replaces: "upload" });

  assert.equal(announcer.current?.message, "1 of 2 uploaded", "not displaced by its own report");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["2 of 2 uploaded"],
  );
});

// What a region was cleared of is still the last text it was given, so a
// repeat across a clear is made distinct too. The trailing character is not
// read out, so an unnecessary one costs nothing, and it does not accumulate:
// the comparison is against the text held, not against every text held.
test("a repeat across a clear is distinct, and no more distinct than that", () => {
  const announcer = new Announcer();
  announcer.announce("3 results");
  announcer.clear();
  announcer.announce("3 results");
  const across = announcer.current!;

  assert.equal(across.message, "3 results", "the message a user hears is the same");
  assert.equal(across.text, "3 results\u200b");

  announcer.announce("3 results");
  assert.equal(
    announcer.waiting[0]?.text,
    "3 results",
    "back to the plain text, which is a change from the one before it",
  );
});

test("a reporter that clears from inside a drain leaves nothing armed", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const holder: { driver?: Driver } = {};
  const { driver, painted, regions } = driverUnderTest({
    onDeliver: (a) => {
      if (a.message === "B") holder.driver?.clear();
    },
  });
  holder.driver = driver;

  driver.announce("A");
  driver.announce("B");
  driver.announce("C");

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""], "the drain that delivered B cleared the region");

  const paints = painted.length;
  t.mock.timers.tick(10000);
  assert.equal(painted.length, paints, "and armed no drain for a queue that is empty");
});

// The edge of the accepted range is a hold a timer keeps, not one it rounds or
// drops: this is the "never clear" an Infinity was reached for.
test("the longest hold a timer can keep is armed as given", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("Still here", { holdMs: MAX_CLEAR_MS });
  driver.announce("Saved");

  t.mock.timers.tick(MAX_CLEAR_MS - 1);
  assert.deepEqual(regions(), ["Still here", ""], "not a tick early");
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["Saved", ""], "and the queue moves on exactly then");

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""], "the next one taking the queue's hold again");
});

// A restart hands the showing message a full hold, and a full hold for a
// message that brought its own is that one, not the queue's.
test("a message with its own hold is held afresh by that hold on restart", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest({ clearAfterMs: 100 });

  driver.announce("The card was declined. Try another.", { holdMs: 2000 });
  driver.announce("Saved");

  t.mock.timers.tick(1500);
  driver.stop();
  driver.start();

  t.mock.timers.tick(1999);
  assert.deepEqual(
    regions(),
    ["The card was declined. Try another.", ""],
    "its own 2000 ms over again, not the queue's 100",
  );
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["Saved", ""]);

  t.mock.timers.tick(100);
  assert.deepEqual(regions(), ["", ""]);
});
