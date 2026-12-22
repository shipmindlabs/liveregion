import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  Announcer,
  MAX_CLEAR_MS,
  useAnnouncer,
  VISUALLY_HIDDEN,
  type Announcement,
  type Politeness,
} from "../src/index.ts";

// Two messages written in the same frame become one: the region's text is
// replaced, and the reader announces what it finds, which is the second.
test("messages are queued rather than overwriting each other", () => {
  const announcer = new Announcer();
  announcer.announce("Saving").announce("Saved").announce("Sent");

  assert.equal(announcer.current?.message, "Saving");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["Saved", "Sent"],
  );

  assert.equal(announcer.advance()?.message, "Saved");
  assert.equal(announcer.advance()?.message, "Sent");
  assert.equal(announcer.advance(), null, "the region is cleared once the queue drains");
});

// Setting a node's text to what it already says is not a change, so a screen
// reader stays silent - and the user thinks the filter did not run.
test("the same message twice is made distinct so it is announced twice", () => {
  const announcer = new Announcer();
  announcer.announce("3 results");
  const first = announcer.current!;
  announcer.announce("3 results");
  const second = announcer.waiting[0]!;

  assert.equal(first.message, second.message, "the message a user hears is the same");
  assert.notEqual(first.text, second.text, "the text written to the DOM must differ");
  // The distinguishing character is not read out and does not affect layout.
  assert.equal(second.text.replace(/\u200b/g, ""), "3 results");
});

// The comparison a region makes is against the text it is holding, not against
// every text it has held, so the third of three identical messages is a change
// by going back to the plain text.
test("a third identical message is made distinct from the second, not the first", () => {
  const announcer = new Announcer();
  announcer.announce("3 results").announce("3 results").announce("3 results");

  const texts = [announcer.current!.text, ...announcer.waiting.map((a) => a.text)];
  assert.deepEqual(texts, ["3 results", "3 results\u200b", "3 results"]);
  for (let i = 1; i < texts.length; i++) {
    assert.notEqual(texts[i], texts[i - 1], "each one is a change from the one before");
  }
  assert.deepEqual(
    texts.map((text) => text.replace(/\u200b/g, "")),
    ["3 results", "3 results", "3 results"],
    "and the message heard is the same one three times",
  );
});

test("deduplication can be switched off for a caller who handles it", () => {
  const announcer = new Announcer({ deduplicate: false });
  announcer.announce("3 results");
  announcer.announce("3 results");
  assert.equal(announcer.current?.text, announcer.waiting[0]?.text);
});

test("politeness levels do not interfere with each other's repeats", () => {
  const announcer = new Announcer();
  announcer.announce("Busy", "polite");
  announcer.announce("Busy", "assertive");

  // Different regions, so neither needs distinguishing from the other.
  assert.equal(announcer.current?.text, "Busy");
  assert.equal(announcer.waiting[0]?.text, "Busy");
});

// Assertive is for what has gone wrong right now, so it must not wait a full
// hold behind each queued polite message.
test("an assertive message waits ahead of the polite ones", () => {
  const announcer = new Announcer();
  announcer.announce("A").announce("B").announce("C");
  announcer.announce("X", "assertive").announce("Y", "assertive");

  assert.equal(announcer.current?.message, "A", "what is showing is never replaced");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["X", "Y", "B", "C"],
    "assertive in arrival order, then the polite ones in theirs",
  );
});

test("overtaking does not undo what made a repeated message distinct", () => {
  const announcer = new Announcer();
  announcer.announce("3 results");
  announcer.announce("3 results");
  announcer.announce("X", "assertive");

  assert.deepEqual(
    announcer.waiting.map((a) => a.text),
    ["X", "3 results\u200b"],
  );
});

test("an empty message is ignored rather than queued", () => {
  const announcer = new Announcer();
  announcer.announce("").announce("   ").announce("\n");
  assert.equal(announcer.current, null);
  assert.equal(announcer.waiting.length, 0);
});

test("messages are trimmed, because a stray newline is not content", () => {
  const announcer = new Announcer();
  announcer.announce("  Saved  ");
  assert.equal(announcer.current?.message, "Saved");
});

test("clearing drops everything, including what is showing", () => {
  const announcer = new Announcer();
  announcer.announce("one").announce("two");
  announcer.clear();
  assert.equal(announcer.current, null);
  assert.equal(announcer.waiting.length, 0);
});

test("each announcement carries its own politeness", () => {
  const announcer = new Announcer();
  announcer.announce("Loading", "polite");
  announcer.announce("Payment failed", "assertive");

  assert.equal(announcer.current?.politeness, "polite");
  assert.equal(announcer.waiting[0]?.politeness, "assertive");
});

// Reporting at announce() would name messages that a later clear() drops, and
// name a message long before anyone hears it.
test("each announcement is reported once, as it becomes current", () => {
  const log: string[] = [];
  const announcer = new Announcer({ onDeliver: (a) => log.push(a.message) });

  announcer.announce("A").announce("B").announce("C");
  assert.deepEqual(log, ["A"], "the first message on an idle queue is reported too");

  announcer.advance();
  announcer.clear();
  assert.deepEqual(log, ["A", "B"], "C never became current, so it was never heard");
});

// Delivery order is not arrival order: an assertive message overtakes the
// polite ones waiting, and the reports follow the region, not the calls.
test("onDeliver reports the order the messages were delivered in", () => {
  const log: string[] = [];
  const announcer = new Announcer({ onDeliver: (a) => log.push(a.message) });

  announcer.announce("A").announce("B");
  announcer.announce("X", "assertive");
  announcer.advance();
  announcer.advance();
  assert.deepEqual(log, ["A", "X", "B"]);

  announcer.advance();
  assert.deepEqual(log, ["A", "X", "B"], "a drained queue reports no empty announcement");
});

test("a message never queued or never current is never reported", () => {
  const log: string[] = [];
  const announcer = new Announcer({ onDeliver: (a) => log.push(a.message) });

  announcer.announce("   ");
  assert.deepEqual(log, [], "a blank message is not an announcement");

  announcer.announce("A").announce("B");
  announcer.clear();
  announcer.announce("C");
  assert.deepEqual(log, ["A", "C"], "B was dropped, and C became current at once");
});

test("the announcement reported is the one the region shows", () => {
  const delivered: Announcement[] = [];
  const announcer = new Announcer({ onDeliver: (a) => delivered.push(a) });

  announcer.announce("3 results");
  announcer.announce("3 results", { holdMs: 2000 });
  announcer.advance();

  assert.deepEqual(
    delivered.map((a) => a.message),
    ["3 results", "3 results"],
  );
  assert.deepEqual(
    delivered.map((a) => a.text),
    ["3 results", "3 results\u200b"],
    "the distinct text, not the message, is what reached the DOM",
  );
  assert.deepEqual(
    delivered.map((a) => a.holdMs),
    [undefined, 2000],
    "and the hold it was given",
  );
});

test("a throwing onDeliver does not stall the queue", (t) => {
  const scheduled: Array<() => void> = [];
  t.mock.method(globalThis, "queueMicrotask", (callback: () => void) => {
    scheduled.push(callback);
  });

  const failure = new Error("the logger is broken");
  const announcer = new Announcer({
    onDeliver: () => {
      throw failure;
    },
  });

  announcer.announce("A").announce("B");
  assert.equal(announcer.current?.message, "A", "the message is current either way");
  assert.equal(announcer.advance()?.message, "B", "and the next advance still works");

  assert.equal(scheduled.length, 2, "one scheduled rethrow per failed report");
  assert.throws(
    () => scheduled[0]!(),
    (error: unknown) => error === failure,
    "the host sees the original error, unhandled",
  );
});

test("reporting carries on after a report that threw", (t) => {
  const scheduled: Array<() => void> = [];
  t.mock.method(globalThis, "queueMicrotask", (callback: () => void) => {
    scheduled.push(callback);
  });

  const log: string[] = [];
  const announcer = new Announcer({
    onDeliver: (a) => {
      log.push(a.message);
      if (a.message === "A") throw new Error("the logger is broken");
    },
  });

  announcer.announce("A").announce("B");
  announcer.advance();

  assert.deepEqual(log, ["A", "B"], "one broken report is not the end of reporting");
  assert.equal(scheduled.length, 1, "and only the failed one is rethrown");
});

// A reporter that announces is the one way back into the queue from inside it.
// The message is current before the callback runs, so the follow-up is queued
// behind it rather than taking the turn of the message being reported.
test("an onDeliver that announces queues behind the message it was given", () => {
  const log: string[] = [];
  const announcer: Announcer = new Announcer({
    onDeliver: (a) => {
      log.push(a.message);
      if (a.message === "A") announcer.announce("A was announced");
    },
  });

  announcer.announce("A");
  assert.equal(announcer.current?.message, "A", "what is showing is not displaced");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["A was announced"],
  );

  assert.equal(announcer.advance()?.message, "A was announced");
  assert.deepEqual(log, ["A", "A was announced"], "each of them reported once");
});

// One hold does not fit both "Saved" and a three-sentence error.
test("a message can carry its own hold", () => {
  const announcer = new Announcer();
  announcer.announce("Saved");
  announcer.announce("The card was declined. Try another. Nothing was charged.", {
    holdMs: 4000,
  });
  announcer.announce("Payment declined", { politeness: "assertive", holdMs: 2500 });

  assert.equal(announcer.current?.holdMs, undefined, "no own hold means the queue's");
  assert.deepEqual(
    announcer.waiting.map((a) => [a.politeness, a.holdMs]),
    [
      ["assertive", 2500],
      ["polite", 4000],
    ],
  );
});

test("the second argument is still a politeness on its own", () => {
  const announcer = new Announcer();
  announcer.announce("Payment declined", "assertive");

  assert.equal(announcer.current?.politeness, "assertive");
  assert.equal(announcer.current?.holdMs, undefined);
});

// Bounded like the queue default, and refused where it is given: a holdMs of 0
// would reach setTimeout as zero and clear the region in the same tick.
test("a per-message hold no timer can keep is refused, naming holdMs", () => {
  const announcer = new Announcer();
  for (const holdMs of [NaN, 0, -1, Infinity, 2 ** 31]) {
    assert.throws(
      () => announcer.announce("Saved", { holdMs }),
      (error: unknown) =>
        error instanceof RangeError &&
        error.message.includes("holdMs") &&
        error.message.includes(String(holdMs)),
      `${holdMs} ms is not a hold`,
    );
  }
  assert.equal(announcer.current, null, "and the refused message was not queued");
});

// The value is checked where it is written, before the message is looked at: a
// hold of zero is a mistake whether or not the text turns out to be blank, and
// a caller who only hears about it for non-empty text hears about it later.
test("an impossible hold is refused even on a message that would be ignored", () => {
  const announcer = new Announcer();

  assert.throws(
    () => announcer.announce("   ", { holdMs: 0 }),
    (error: unknown) => error instanceof RangeError && error.message.includes("holdMs"),
  );

  assert.equal(announcer.current, null, "and the blank message is still not queued");
  assert.deepEqual(announcer.waiting, []);
});

test("the per-message holds a timer can keep are accepted, up to the edge", () => {
  const announcer = new Announcer();
  announcer.announce("one", { holdMs: 1 });
  announcer.announce("two", { holdMs: MAX_CLEAR_MS });

  assert.equal(announcer.current?.holdMs, 1);
  assert.equal(announcer.waiting[0]?.holdMs, MAX_CLEAR_MS);
});

test("a refused per-message hold leaves what is queued alone", () => {
  const announcer = new Announcer();
  announcer.announce("Saved");

  assert.throws(() => announcer.announce("Payment declined", { holdMs: 0 }), RangeError);

  assert.equal(announcer.current?.message, "Saved", "what is showing is untouched");
  assert.deepEqual(announcer.waiting, [], "and the refused message is nowhere");
});

// A host paints the polite region and the assertive one and no others, so a
// misspelled politeness is a message that is queued, becomes current, is
// reported as delivered and reaches no region at all, while holding the queue
// for a full hold.
test("a politeness no region shows is refused, naming it and the value", () => {
  const announcer = new Announcer();

  assert.throws(
    () => announcer.announce("Saved", "assertve" as unknown as Politeness),
    (error: unknown) =>
      error instanceof RangeError &&
      error.message.includes("politeness") &&
      error.message.includes("assertve"),
  );

  assert.equal(announcer.current, null, "and the refused message was not queued");
  assert.deepEqual(announcer.waiting, []);
});

// Untyped JavaScript hands over whatever it has, which is not always a string.
test("a politeness that is not a string is refused as well", () => {
  const announcer = new Announcer();

  assert.throws(
    () => announcer.announce("Saved", { politeness: {} as unknown as Politeness }),
    (error: unknown) => error instanceof RangeError && error.message.includes("politeness"),
  );

  assert.equal(announcer.current, null);
  assert.deepEqual(announcer.waiting, []);
});

// Checked where it is written, before the message is looked at: the politeness
// is a mistake whether or not the text turns out to be blank.
test("an unknown politeness is refused even on a message that would be ignored", () => {
  const announcer = new Announcer();

  assert.throws(
    () => announcer.announce("   ", { politeness: "Assertive" as unknown as Politeness }),
    (error: unknown) => error instanceof RangeError && error.message.includes("politeness"),
  );

  assert.equal(announcer.current, null, "and the blank message is still not queued");
  assert.deepEqual(announcer.waiting, []);
});

test("a refused politeness leaves what is queued alone", () => {
  const announcer = new Announcer();
  announcer.announce("Saved");
  announcer.announce("Sent");

  assert.throws(
    () => announcer.announce("Payment declined", "asertive" as unknown as Politeness),
    RangeError,
  );

  assert.equal(announcer.current?.message, "Saved", "what is showing is untouched");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["Sent"],
    "and the refused message is nowhere",
  );
});

test("no politeness at all is still polite", () => {
  const announcer = new Announcer();
  announcer.announce("Saved", { politeness: undefined });
  assert.equal(announcer.current?.politeness, "polite");
});

// Without the check this is a "trim is not a function" from inside the queue,
// which names neither the argument nor what was wrong with it.
test("a message that is not a string is refused, naming message", () => {
  const announcer = new Announcer();

  assert.throws(
    () => announcer.announce(3 as unknown as string),
    (error: unknown) => error instanceof TypeError && error.message.includes("message"),
  );

  assert.equal(announcer.current, null);
  assert.deepEqual(announcer.waiting, []);
});

// A counter that announces every step queues every step, and the number read
// out last is the number that was true ten holds ago.
test("a newer message takes the place of the one waiting under its key", () => {
  const announcer = new Announcer();
  announcer.announce("Uploading");
  announcer.announce("1 of 10 uploaded", { replaces: "upload" });
  announcer.announce("2 of 10 uploaded", { replaces: "upload" });
  announcer.announce("3 of 10 uploaded", { replaces: "upload" });

  assert.equal(announcer.current?.message, "Uploading");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["3 of 10 uploaded"],
    "one waiting message per key, holding the latest value",
  );
});

test("a replaced slot keeps the position it was queued in", () => {
  const announcer = new Announcer();
  announcer.announce("Holding");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("Saved");
  announcer.announce("2 of 2 uploaded", { replaces: "upload" });

  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["2 of 2 uploaded", "Saved"],
    "a fresher value, not a later place in the order",
  );
});

test("what is already showing is not a slot", () => {
  const announcer = new Announcer();
  announcer.announce("1 of 3 uploaded", { replaces: "upload" });
  announcer.announce("2 of 3 uploaded", { replaces: "upload" });

  assert.equal(announcer.current?.message, "1 of 3 uploaded", "it keeps its hold");
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["2 of 3 uploaded"],
  );

  announcer.announce("3 of 3 uploaded", { replaces: "upload" });
  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["3 of 3 uploaded"],
    "and the one waiting behind it is the slot",
  );
});

test("a key does not reach another key, or a message without one", () => {
  const announcer = new Announcer();
  announcer.announce("Holding");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("3 results", { replaces: "filter" });
  announcer.announce("1 of 2 uploaded");
  announcer.announce("2 of 2 uploaded", { replaces: "upload" });

  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["2 of 2 uploaded", "3 results", "1 of 2 uploaded"],
  );
});

// The two regions are read independently, so an alert and a status under one
// name are two things to hear, not one superseding the other.
test("a slot is per politeness as well as per key", () => {
  const announcer = new Announcer();
  announcer.announce("Holding");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("Upload failed", { politeness: "assertive", replaces: "upload" });

  assert.deepEqual(
    announcer.waiting.map((a) => [a.politeness, a.message]),
    [
      ["assertive", "Upload failed"],
      ["polite", "1 of 2 uploaded"],
    ],
  );
});

// An assertive slot keeps the place assertive messages are given, so a fresher
// alert does not fall in behind the polite ones its predecessor overtook.
test("an assertive slot keeps its place ahead of the waiting polite ones", () => {
  const announcer = new Announcer();
  announcer.announce("Holding");
  announcer.announce("A");
  announcer.announce("Upload failed", { politeness: "assertive", replaces: "upload" });
  announcer.announce("B");
  announcer.announce("Upload failed again", {
    politeness: "assertive",
    replaces: "upload",
  });

  assert.deepEqual(
    announcer.waiting.map((a) => [a.politeness, a.message]),
    [
      ["assertive", "Upload failed again"],
      ["polite", "A"],
      ["polite", "B"],
    ],
  );
});

// Keeping the position means keeping it as it is now, which includes having
// been overtaken: a fresher count does not get back ahead of an assertive
// message that passed the value it replaces.
test("a slot an assertive message overtook stays behind it", () => {
  const announcer = new Announcer();
  announcer.announce("Holding");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("Payment declined", "assertive");
  announcer.announce("2 of 2 uploaded", { replaces: "upload" });

  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["Payment declined", "2 of 2 uploaded"],
  );
});

// A blank message is ignored completely, and that includes the key it names:
// emptying the slot for a message nobody can hear would lose the number that
// was waiting there.
test("a blank message neither takes a slot nor empties it", () => {
  const announcer = new Announcer();
  announcer.announce("Uploading");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("   ", { replaces: "upload" });

  assert.deepEqual(
    announcer.waiting.map((a) => a.message),
    ["1 of 2 uploaded"],
  );
});

// clear() drops the waiting message, slot and all, so the next value under that
// key has nothing to replace.
test("clearing takes the slot with the rest of the queue", () => {
  const announcer = new Announcer();
  announcer.announce("Uploading");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.clear();
  announcer.announce("2 of 2 uploaded", { replaces: "upload" });

  assert.equal(
    announcer.current?.message,
    "2 of 2 uploaded",
    "an empty queue has no slot to take, so the value is current at once",
  );
  assert.deepEqual(announcer.waiting, []);
});

// The superseded value was made distinct when it was queued, so the one that
// takes its place is compared against that text. A counter that repeats a
// value is still a change to the region, which is all the region needs.
test("a value that supersedes an identical one is still a change", () => {
  const announcer = new Announcer();
  announcer.announce("Uploading");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });

  const waiting = announcer.waiting[0]!;
  assert.equal(waiting.message, "1 of 2 uploaded", "the message is the same one");
  assert.notEqual(waiting.text, waiting.message, "the text it reaches the DOM as is not");
  assert.equal(waiting.text.replace(/\u200b/g, ""), "1 of 2 uploaded");
});

test("a replaced message is never reported as delivered", () => {
  const log: string[] = [];
  const announcer = new Announcer({ onDeliver: (a) => log.push(a.message) });

  announcer.announce("Uploading");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("2 of 2 uploaded", { replaces: "upload" });
  announcer.advance();
  announcer.advance();

  assert.deepEqual(
    log,
    ["Uploading", "2 of 2 uploaded"],
    "the first value never became current, so nobody heard it",
  );
});

test("the message that takes a slot brings its own hold with it", () => {
  const announcer = new Announcer();
  announcer.announce("Holding");
  announcer.announce("1 of 2 uploaded", { replaces: "upload" });
  announcer.announce("2 of 2 uploaded", { replaces: "upload", holdMs: 2000 });

  assert.deepEqual(
    announcer.waiting.map((a) => [a.message, a.holdMs]),
    [["2 of 2 uploaded", 2000]],
  );
});

// NaN, zero and negative delays reach setTimeout as zero, and a delay above
// 2^31-1 overflows and fires at once - so Infinity, written to mean "never
// clear", would empty the region before a reader gets to it.
test("a hold no timer can keep is refused, naming the option and the value", () => {
  for (const clearAfterMs of [NaN, 0, -1, Infinity, 2 ** 31]) {
    assert.throws(
      () => new Announcer({ clearAfterMs }),
      (error: unknown) =>
        error instanceof RangeError &&
        error.message.includes("clearAfterMs") &&
        error.message.includes(String(clearAfterMs)),
      `${clearAfterMs} ms is not a hold`,
    );
  }
});

test("the holds a timer can keep are accepted, up to the edge", () => {
  assert.equal(new Announcer({ clearAfterMs: 1 }).clearAfterMs, 1);
  assert.equal(new Announcer({ clearAfterMs: 2 ** 31 - 1 }).clearAfterMs, MAX_CLEAR_MS);
});

test("a refused hold leaves the one in use alone", () => {
  const announcer = new Announcer({ clearAfterMs: 50 });
  assert.throws(() => announcer.setClearAfterMs(0), RangeError);
  assert.equal(announcer.clearAfterMs, 50);
});

// A changed hold reaches the messages that have none, and a message that is
// already waiting with its own keeps it: the option and the per-message value
// are not the same setting.
test("a changed hold does not reach a message that brought its own", () => {
  const announcer = new Announcer();
  announcer.announce("Saved");
  announcer.announce("Long", { holdMs: 4000 });
  announcer.setClearAfterMs(100);

  assert.equal(announcer.clearAfterMs, 100);
  assert.equal(announcer.waiting[0]?.holdMs, 4000, "queued with its own, and still has it");
  assert.equal(announcer.current?.holdMs, undefined, "and this one still takes the queue's");
});

test("the hook refuses an impossible hold at render", () => {
  function Announcements() {
    useAnnouncer({ clearAfterMs: NaN });
    return null;
  }

  assert.throws(() => renderToStaticMarkup(createElement(Announcements)), RangeError);
});

// A region's politeness is read when the page loads, not when its text changes,
// so one region that switches modes does not work in several screen readers.
test("the hook renders both regions from the start", () => {
  function Announcements() {
    const { politeProps, assertiveProps } = useAnnouncer();
    return createElement("div", null, [
      createElement("div", { ...politeProps, key: "polite" }),
      createElement("div", { ...assertiveProps, key: "assertive" }),
    ]);
  }

  const html = renderToStaticMarkup(createElement(Announcements));
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /aria-live="assertive"/);
  assert.match(html, /role="status"/);
  assert.match(html, /role="alert"/);
  // Whole contents read, not just the changed part.
  assert.equal(html.match(/aria-atomic="true"/g)?.length, 2);
});

// display:none and visibility:hidden remove the region from the accessibility
// tree, which is the most common reason an announcement is never heard.
test("the hiding style keeps the region in the accessibility tree", () => {
  assert.equal(VISUALLY_HIDDEN.display, undefined);
  assert.equal(VISUALLY_HIDDEN.visibility, undefined);
  assert.equal(VISUALLY_HIDDEN.position, "absolute");
  assert.equal(VISUALLY_HIDDEN.width, 1);
  assert.equal(VISUALLY_HIDDEN.clipPath, "inset(50%)");
});
