import { test } from "node:test";
import assert from "node:assert/strict";

import { Announcer, type Politeness, type QueueOptions } from "../src/announcer.ts";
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

test("each message holds its region for a full clearAfterMs", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  driver.announce("B", "assertive");
  assert.deepEqual(regions(), ["A", ""]);

  t.mock.timers.tick(999);
  assert.deepEqual(regions(), ["A", ""], "the hold is not cut short");

  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", "B"], "and the queue moves on exactly then");

  t.mock.timers.tick(999);
  assert.deepEqual(regions(), ["", "B"]);

  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""], "a drained queue leaves both regions blank");
});

// One hold does not fit both "Saved" and a three-sentence error, so a message
// may bring its own and the next one still gets the queue's.
test("a message with its own hold keeps the region for exactly that long", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("The card was declined. Try another. Nothing was charged.", {
    holdMs: 3000,
  });
  driver.announce("Saved");

  t.mock.timers.tick(2999);
  assert.deepEqual(
    regions(),
    ["The card was declined. Try another. Nothing was charged.", ""],
    "its own 3000 ms, not the queue's 1000",
  );

  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["Saved", ""], "replaced at 3000 ms");

  t.mock.timers.tick(999);
  assert.deepEqual(regions(), ["Saved", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(
    regions(),
    ["", ""],
    "and a message with no own hold is cleared at 4000, after the queue's hold",
  );
});

// The shortest hold the bounds accept is still one a timer keeps: the drain it
// arms has to reach the next message rather than the same tick's end.
test("the shortest hold a timer can keep still drains in order", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest({ clearAfterMs: 1 });

  driver.announce("A", { holdMs: 1 });
  driver.announce("B");
  assert.deepEqual(regions(), ["A", ""]);

  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["B", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""]);

  const shown = painted
    .map(([polite]) => polite)
    .filter((text, index, all) => text !== all[index - 1]);
  assert.deepEqual(shown, ["A", "B", ""], "once each, in order");
});

// Resetting the timer on every announce would let a steady stream of messages
// keep the current one on screen for ever while the queue starves behind it.
test("a stream of announces cannot extend the hold on what is showing", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.announce("m0");
  t.mock.timers.tick(500);
  driver.announce("m1");
  assert.deepEqual(regions(), ["m0", ""], "a new message does not replace what is showing");

  t.mock.timers.tick(499);
  assert.deepEqual(regions(), ["m0", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["m1", ""], "replaced at 1000 ms, not at 1500");

  driver.announce("m2");
  for (let i = 3; i < 10; i++) {
    t.mock.timers.tick(500);
    driver.announce(`m${i}`);
  }
  for (let i = 0; i < 12; i++) t.mock.timers.tick(1000);

  const shown = painted
    .map(([polite]) => polite)
    .filter((text, index, all) => text !== all[index - 1]);
  assert.deepEqual(
    shown,
    [...Array.from({ length: 10 }, (_, i) => `m${i}`), ""],
    "ten announces at half the hold are still read once each, in order",
  );
});

// The queue ignores a blank message, so there is nothing for a drain to clear.
test("a blank announce arms no drain", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.announce("  ");
  const paints = painted.length;

  t.mock.timers.tick(5000);
  assert.equal(painted.length, paints, "nothing was queued, so nothing fires later");
  assert.deepEqual(regions(), ["", ""]);
});

test("a message after a blank announce still gets its full hold", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("  ");
  t.mock.timers.tick(900);
  driver.announce("Saved");
  assert.deepEqual(regions(), ["Saved", ""]);

  t.mock.timers.tick(999);
  assert.deepEqual(
    regions(),
    ["Saved", ""],
    "still painted at 1899 ms: no drain was armed at 0",
  );

  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""], "cleared at 1900 ms, a full hold after it arrived");
});

// The other way round: a blank arriving mid-hold must leave the running drain
// alone, which it would not if it cancelled or re-armed one.
test("a blank announce during a hold neither clears it nor shortens it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.announce("Saved");
  t.mock.timers.tick(500);
  driver.announce("   ");
  assert.deepEqual(regions(), ["Saved", ""], "the region still shows the real message");

  t.mock.timers.tick(499);
  assert.deepEqual(regions(), ["Saved", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""], "cleared at 1000 ms, its own full hold");

  const shown = painted
    .map(([polite]) => polite)
    .filter((text, index, all) => text !== all[index - 1]);
  assert.deepEqual(shown, ["Saved", ""], "and the blank is no message of its own");
});

test("clear blanks both regions and cancels the armed drain", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.announce("A");
  driver.announce("B", "assertive");
  t.mock.timers.tick(500);
  driver.clear();
  assert.deepEqual(regions(), ["", ""]);

  const paints = painted.length;
  t.mock.timers.tick(5000);
  assert.equal(painted.length, paints, "a cancelled drain paints nothing later");
});

// An effect that cleared the timeout but kept the handle left pump() believing
// a drain was armed, so the region held its text until someone called clear().
test("a stopped drain is forgotten, so start arms a new one", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  driver.announce("B", "assertive");
  driver.stop();
  driver.start();

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", "B"], "the queue moves on after an effect re-run");
});

// A re-run of the effect can start a driver that is already draining, so start
// has to be a no-op there rather than a second drain on the same message.
test("start on a driver that is already draining arms nothing more", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.announce("A");
  driver.announce("B");
  driver.start();
  driver.start();

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["B", ""], "one drain fired, not three");
  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);

  const shown = painted
    .map(([polite]) => polite)
    .filter((text, index, all) => text !== all[index - 1]);
  assert.deepEqual(shown, ["A", "B", ""], "and both messages are read once each");
});

test("a stopped driver queues without arming a drain", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  driver.stop();
  driver.announce("C");

  t.mock.timers.tick(10000);
  assert.deepEqual(regions(), ["A", ""], "nothing drains while there is no host");

  driver.start();
  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["C", ""], "and what arrived in between is not lost");
});

// The hold a stop interrupted is not resumed where it left off: the message
// spent that time on screen unheard, and the restart gives it a full one.
test("a message showing when the driver stops is held afresh from the restart", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  driver.announce("B");
  t.mock.timers.tick(500);
  driver.stop();

  t.mock.timers.tick(5000);
  assert.deepEqual(regions(), ["A", ""], "the cancelled drain does not fire while stopped");

  driver.start();
  t.mock.timers.tick(999);
  assert.deepEqual(regions(), ["A", ""], "a full hold, not the 500 ms that were left");
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["B", ""]);
});

test("clear does not start a stopped driver", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  driver.stop();
  driver.clear();
  assert.deepEqual(regions(), ["", ""]);

  driver.announce("B");
  t.mock.timers.tick(5000);
  assert.deepEqual(regions(), ["B", ""], "painted, but there is still no host to drain it");

  driver.start();
  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);
});

test("start arms nothing when no message is showing", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.start();
  const paints = painted.length;
  t.mock.timers.tick(5000);
  assert.equal(painted.length, paints, "an empty queue needs no drain");

  driver.announce("Saved");
  t.mock.timers.tick(999);
  assert.deepEqual(regions(), ["Saved", ""], "so the first message gets its full hold");
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""]);
});

// A changed option used to build a second queue beside this one, and the two
// drained into the same regions. One queue, a new hold from the next drain on.
test("a changed clearAfterMs keeps the queue and applies from the next drain", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.announce("A");
  driver.announce("B");
  driver.announce("C");

  t.mock.timers.tick(500);
  driver.setClearAfterMs(3000);
  assert.deepEqual(regions(), ["A", ""]);

  t.mock.timers.tick(499);
  assert.deepEqual(regions(), ["A", ""], "the drain already armed keeps its length");
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["B", ""], "so A is replaced at 1000 ms");

  t.mock.timers.tick(2999);
  assert.deepEqual(regions(), ["B", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["C", ""], "and B holds the new 3000 ms, until 4000");

  t.mock.timers.tick(2999);
  assert.deepEqual(regions(), ["C", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""], "as does C, until 7000");

  const shown = painted
    .map(([polite]) => polite)
    .filter((text, index, all) => text !== all[index - 1]);
  assert.deepEqual(shown, ["A", "B", "C", ""], "all three painted once each, in order");
});

// A hold changed while the host is away still reaches the one queue, and the
// drain that start arms is the first one that can take it.
test("a hold changed while the driver is stopped applies when it starts", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  driver.stop();
  driver.setClearAfterMs(200);
  driver.start();

  t.mock.timers.tick(199);
  assert.deepEqual(regions(), ["A", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""], "the new 200 ms, not the 1000 it was queued under");
});

// A message that brought its own hold does not take the queue's at all, so a
// changed clearAfterMs reaches the messages that have none and no others.
test("a changed clearAfterMs leaves a message's own hold alone", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("Long", { holdMs: 2000 });
  driver.announce("Saved");

  t.mock.timers.tick(500);
  driver.setClearAfterMs(100);

  t.mock.timers.tick(1499);
  assert.deepEqual(regions(), ["Long", ""], "its own 2000 ms, whatever the queue's is now");
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["Saved", ""], "replaced at 2000 ms");

  t.mock.timers.tick(99);
  assert.deepEqual(regions(), ["Saved", ""]);
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""], "and the one with no own hold takes the new 100");
});

test("an assertive message keeps its own hold when it overtakes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  driver.announce("B");
  driver.announce("Payment declined", { politeness: "assertive", holdMs: 2000 });

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", "Payment declined"], "ahead of the waiting polite one");

  t.mock.timers.tick(1999);
  assert.deepEqual(regions(), ["", "Payment declined"], "for the 2000 ms it asked for");
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["B", ""], "and then the polite one it overtook");

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);
});

// A waiting status is superseded in place, so the value in between never
// reaches a region: the user hears the latest one, in the slot's turn.
test("a status superseded while waiting is never painted", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  driver.announce("Uploading");
  driver.announce("1 of 3 uploaded", { replaces: "upload" });
  driver.announce("2 of 3 uploaded", { replaces: "upload" });

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["2 of 3 uploaded", ""], "the latest value, in the slot's place");
  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);

  const shown = painted
    .map(([polite]) => polite)
    .filter((text, index, all) => text !== all[index - 1]);
  assert.deepEqual(shown, ["Uploading", "2 of 3 uploaded", ""]);
});

// What is showing is not a slot: it keeps its hold, and the newer value waits
// behind it like any other message.
test("a status showing in the region keeps its hold against a newer value", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("1 of 3 uploaded", { replaces: "upload" });
  driver.announce("2 of 3 uploaded", { replaces: "upload" });

  t.mock.timers.tick(999);
  assert.deepEqual(regions(), ["1 of 3 uploaded", ""], "not cut short by the fresher value");
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["2 of 3 uploaded", ""]);
  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);
});

test("a hold no timer can keep is refused mid-drain, without disturbing it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest();

  driver.announce("A");
  assert.throws(() => driver.announce("Saved", { holdMs: 0 }), RangeError);

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""], "A kept its hold, and nothing was queued behind it");

  driver.announce("Saved");
  assert.deepEqual(regions(), ["Saved", ""], "and the driver takes messages again");
  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);
});

// A politeness neither region shows used to hold the queue for a full hold with
// both regions blank, so the next real message waited behind nothing.
test("a refused announce arms no drain and paints nothing", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, painted, regions } = driverUnderTest();

  assert.throws(
    () => driver.announce("Payment declined", "assertve" as unknown as Politeness),
    RangeError,
  );
  assert.equal(painted.length, 0, "the refusal reaches neither region");

  t.mock.timers.tick(900);
  assert.equal(painted.length, 0);
  driver.announce("Saved");
  assert.deepEqual(regions(), ["Saved", ""], "shown at once, with nothing ahead of it");

  t.mock.timers.tick(999);
  assert.deepEqual(
    regions(),
    ["Saved", ""],
    "still painted at 1899 ms: no drain was armed at 0",
  );
  t.mock.timers.tick(1);
  assert.deepEqual(regions(), ["", ""], "cleared after its own full hold");
});

test("a refused clearAfterMs leaves the drains on the hold in use", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { driver, regions } = driverUnderTest({ clearAfterMs: 500 });

  driver.announce("A");
  driver.announce("B");
  assert.throws(() => driver.setClearAfterMs(Infinity), RangeError);

  t.mock.timers.tick(500);
  assert.deepEqual(regions(), ["B", ""], "A still held its 500 ms");
  t.mock.timers.tick(500);
  assert.deepEqual(regions(), ["", ""], "and B the same, not a hold a timer cannot keep");
});

// Being queued is not being delivered: the report follows the region.
test("each message is reported once, as the region starts showing it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delivered: string[] = [];
  const { driver, regions } = driverUnderTest({
    onDeliver: (a) => delivered.push(a.message),
  });

  driver.announce("A");
  driver.announce("B");
  assert.deepEqual(delivered, ["A"], "B is queued, which is not delivered");

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["B", ""]);
  assert.deepEqual(delivered, ["A", "B"]);

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);
  assert.deepEqual(delivered, ["A", "B"], "the blank that drains the queue is no message");
});

test("a message cleared before its turn is never reported", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delivered: string[] = [];
  const { driver } = driverUnderTest({ onDeliver: (a) => delivered.push(a.message) });

  driver.announce("A");
  driver.announce("B");
  t.mock.timers.tick(500);
  driver.clear();

  t.mock.timers.tick(5000);
  assert.deepEqual(delivered, ["A"], "B was dropped with the drain that would have shown it");
});

// A superseded value is dropped where it waited, so a reporter never names a
// number the region did not show.
test("a superseded status is not reported, and the fresher one is", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delivered: string[] = [];
  const { driver } = driverUnderTest({ onDeliver: (a) => delivered.push(a.message) });

  driver.announce("Uploading");
  driver.announce("1 of 3 uploaded", { replaces: "upload" });
  driver.announce("2 of 3 uploaded", { replaces: "upload" });
  assert.deepEqual(delivered, ["Uploading"]);

  t.mock.timers.tick(1000);
  assert.deepEqual(delivered, ["Uploading", "2 of 3 uploaded"]);
  t.mock.timers.tick(1000);
  assert.deepEqual(delivered, ["Uploading", "2 of 3 uploaded"], "one report per message");
});

test("a stopped driver reports nothing until it is started again", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delivered: string[] = [];
  const { driver } = driverUnderTest({ onDeliver: (a) => delivered.push(a.message) });

  driver.announce("A");
  driver.stop();
  driver.announce("B");

  t.mock.timers.tick(10000);
  assert.deepEqual(delivered, ["A"], "nothing drains, so nothing becomes current");

  driver.start();
  t.mock.timers.tick(1000);
  assert.deepEqual(delivered, ["A", "B"], "and what waited through the stop is reported");
});

test("a throwing onDeliver does not stall the drain", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scheduled: Array<() => void> = [];
  t.mock.method(globalThis, "queueMicrotask", (callback: () => void) => {
    scheduled.push(callback);
  });

  const { driver, regions } = driverUnderTest({
    onDeliver: () => {
      throw new Error("the logger is broken");
    },
  });

  driver.announce("A");
  driver.announce("B");
  assert.deepEqual(regions(), ["A", ""], "the region shows it either way");

  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["B", ""], "the drain after a failed report still arms");
  t.mock.timers.tick(1000);
  assert.deepEqual(regions(), ["", ""]);

  assert.equal(scheduled.length, 2, "one rethrow per failed report, handed to the host");
});
