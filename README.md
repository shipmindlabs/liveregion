# liveregion

Screen-reader announcements for React, with the three parts everyone gets wrong
handled once.

An ARIA live region looks like a one-liner and behaves like a queue with
hardware quirks.

```console
$ npm run demo
queued, in order within a politeness:

  1. [polite   ] "Filtering"
  2. [assertive] "Payment declined"
  3. [polite   ] "3 results"
  4. [polite   ] "3 results"  (made distinct so it is read again)

  region cleared

the assertive message did not wait behind the two counts,
and "Filtering" was not cut off to make room for it.

without queueing, a screen reader would have announced:
  "Payment declined"   — the last write wins, the rest are lost
```

**Two messages in one frame become one.** The region's text is replaced, and the
screen reader announces what it finds when it looks — the second message, never
the first. So messages are queued and delivered with a gap, in order within a
politeness.

**The same text twice is silence.** Setting a node's text to what it already
says is not a change. "3 results" after "3 results" announces nothing, and the
user concludes the filter did not run. A repeat is made distinct with a trailing
zero-width space: not read out, no effect on layout, and the change is real.

**`assertive` interrupts whatever is being read.** It is for something that has
gone wrong right now, so a *Payment declined* does not wait a full hold behind
each queued polite message: it is placed after the last waiting assertive one
and ahead of every waiting polite one, and the polite ones keep their own order.
What is already showing stays — a message cut off mid-word is a message nobody
got. Using `assertive` for *saved successfully* makes an application exhausting
to use, so politeness is per message and the default is polite.

## Use

```tsx
function App() {
  const { announce, politeProps, assertiveProps } = useAnnouncer();

  return (
    <>
      <button onClick={() => announce(`${count} results`)}>Filter</button>
      <button onClick={() => announce("Payment declined", "assertive")}>Pay</button>

      <div {...politeProps} />
      <div {...assertiveProps} />
    </>
  );
}
```

Both regions are rendered from the start. A region's politeness is read when the
page loads, not when its text changes, so a single region that switches between
polite and assertive does not work in several screen readers.

An empty or whitespace-only message is ignored, and ignored completely: it is
not queued, and it does not start the timer that clears the region. A real
message announced a moment later still gets its full time on screen.

The hook's effect can run more than once — StrictMode remounts, an `<Activity>`
hidden and shown again, Fast Refresh. The cleanup cancels the pending clear and
the next run arms a fresh one, so the queue keeps moving and anything announced
in between is still read.

There is one queue for the life of the component, so a changed option does not
build a second one behind the first: a new `clearAfterMs` applies from the next
message the queue drains, and the hold already running keeps the length it
started with rather than being cut short. `deduplicate` is read once, when the
queue is created.

A `clearAfterMs` a timer cannot keep is a `RangeError` naming the option and the
value, at the point the value is given. `NaN`, zero and negative delays reach
`setTimeout` as zero, and anything above 2147483647 ms overflows and fires at
once — which is how an `Infinity` written to mean *never clear* empties the
region before anyone has read it. The accepted range is a finite 1 to
2147483647, exported as `MAX_CLEAR_MS`.

## A hold for one message

One hold does not fit both *Saved* and a three-sentence error, so the second
argument is either a politeness or an object:

```tsx
announce("Saved");
announce("Payment declined", "assertive");
announce("The card was declined. Try another. Nothing was charged.", {
  politeness: "assertive",
  holdMs: 4000,
});
```

A message with a `holdMs` is held for that long and the next one is held for the
queue's `clearAfterMs` again. The same bounds and the same `RangeError` apply —
a finite 1 to `MAX_CLEAR_MS`, refused where the value is given — so a `holdMs`
of zero throws rather than clearing the region in the same tick. An unknown
politeness is refused where it is given, like a hold, rather than queued as a
message neither region shows.

## A status that supersedes itself

A counter that announces on every step queues every step. Ten of them at a
one-second hold is ten seconds of history, and the number the user hears last is
the number that was true ten seconds ago. A message may name a slot it replaces:

```tsx
announce(`${done} of ${total} uploaded`, { replaces: "upload" });
```

The message waiting under the same key and politeness is dropped and the newer
one takes the position that one already held, so there is at most one waiting
message per key and it carries the latest value. Keeping the position is what
keeps the order: the messages queued around the slot hear a fresher number in
its place, never a later one.

What is already showing is not a slot. A message in the region keeps its hold,
and the next one under the same key waits behind it as usual — the user hears
the value that was true when the announcement started, and then the newest.

The key is per message and there is no default, because most messages are not a
slot: *Saved* and *Payment declined* are both worth hearing, where *3 of 10* is
only worth hearing once it is *10 of 10*.

## What was actually announced

The library logs nothing of its own. `onDeliver` is called with each
announcement at the moment it becomes current — once per message, in the order
they are delivered, and that is where to log:

```tsx
<AnnouncerProvider onDeliver={(a) => console.debug(`[${a.politeness}] ${a.message}`)}>
```

Logging at `announce` instead would name messages a later `clear` drops, and
name a message queued behind five others long before anyone hears it. What
`onDeliver` reports is what a screen reader was given.

A callback that throws does not stall the queue: the message is current either
way, and the error is rethrown from a microtask, so it surfaces to the host
unhandled rather than to whoever called `announce`. Like `deduplicate`, the
callback is read once, when the queue is created.

## One pair of regions per page

The one-at-a-time guarantee holds within one queue. Two components that each
call `useAnnouncer` have two queues and two pairs of regions, so two messages
can change regions in the same frame and whether both are read is up to the
screen reader. For anything larger than one component, put the queue above the
messages:

```tsx
function App() {
  return (
    <AnnouncerProvider>
      <Filters />
      <Checkout />
    </AnnouncerProvider>
  );
}

function Filters() {
  const { announce } = useAnnounce();
  return <button onClick={() => announce(`${count} results`)}>Filter</button>;
}
```

The provider renders its children and then the two regions, and `useAnnounce`
gives any descendant `announce` and `clear`. Calling it with no provider above
throws rather than announcing into nothing.

A provider inside another renders only its children: its consumers share the
outer queue and the options passed to the inner one are ignored. A layout that
provides and a route that provides again is the usual way a page ends up with
two queues, and this is the way it does not.

## Delivery

The sections above are the quirks. This is the contract a caller can rely on
once a message has been handed to `announce`, within one queue.

**Order.** Messages are first-in-first-out within a politeness. An assertive
message is placed after the last waiting assertive one and ahead of every
waiting polite one, so the polite ones keep their order among themselves and
only wait longer. A message that takes a slot takes that slot's place in the
order rather than the end of the queue.

**Hold.** The message showing in a region is never cut short. A later announce
waits, however many arrive and whatever their politeness, and a changed
`clearAfterMs` applies from the next message drained rather than to the hold
already running. Each message is held for its own `holdMs`, or for the queue's
`clearAfterMs` where it has none, and both are a finite 1 to 2147483647 ms —
`MAX_CLEAR_MS`, which is the largest delay `setTimeout` keeps, because it holds
its delay in a signed 32-bit integer of milliseconds and anything above that
overflows and fires at once.

**Blank.** An empty or whitespace-only message is never queued and arms no
timer, so it cannot clear the region or shorten the hold of a real message that
follows it.

**Delivered.** A message counts as delivered when it becomes the current one:
that is when its text reaches the region and when `onDeliver` is called with it,
once per message, in delivery order. Being queued is not being delivered, and a
message still waiting has no guarantee beyond its place in the order.

**Dropped.** A queued message is dropped in exactly three ways, each of them
asked for: `clear()`, which drops both the waiting messages and the showing one;
unmounting the component that called `useAnnouncer` or the `AnnouncerProvider`
that owns the queue, which takes the queue with whatever is still in it; and a
newer message naming the same `replaces` key at the same politeness, which takes
the waiting one's place. Nothing else drops a message — not a re-render, not a
changed option, not an effect that runs twice, and not an `onDeliver` that
throws.

The regions exist to meet WCAG 2.2 success criterion 4.1.3 Status Messages
(Level AA): a status shown without moving focus has to be available to
assistive technology as well. The criterion asks that the message be presented;
the order and the hold above are what makes more than one of them presented in
practice.

## The hiding style

`VISUALLY_HIDDEN` is exported because this is the other common reason an
announcement is never heard: `display: none` and `visibility: hidden` remove the
element from the accessibility tree entirely. The clip-based technique keeps it
there.

## What it is not

**Not a toast component.** No markup for anything a sighted user sees. If a
message needs to be visible too, render it yourself and announce it here.

**Not a router announcer.** Announcing page changes on navigation is a related
job with its own timing problems, and it is not in here yet.

**Not a substitute for testing with a screen reader.** The behaviours above come
from how the specification and real readers work, and this library gets them
consistent — it cannot tell you whether the message you wrote is the one someone
needs to hear.

## Status

| | |
|---|---|
| Core | ordered queue, no merging, repeated messages made distinct, per-message politeness, assertive ahead of the waiting polite ones, trimming, clearing, a hold checked against what a timer can keep, a per-message hold within the same bounds, a waiting status superseded by a newer one under the same key |
| React | `useAnnouncer` with both regions, `AnnouncerProvider` and `useAnnounce` for one queue per page, a timer that drains the queue with each message's own hold, a drain that survives a re-run of the effect, one queue across a changed option |
| Debug | the library logs nothing itself; `onDeliver` reports each announcement once, as it becomes current, which is where to log |
| Docs | the delivery contract: order, hold, what counts as delivered, and the three ways a queued message is dropped |
| Not yet | route-change announcements |

The queue is a plain class with no timers of its own, which is why the awkward
cases are testable without waiting for anything.

## Development

```bash
npm test        # node --test, including a real React render
npm run demo
npm run typecheck
```

## License

MIT © [Shipmind Labs](https://shipmindlabs.com)
