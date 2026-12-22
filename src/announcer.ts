/**
 * Announcements for screen readers, with the parts everyone gets wrong handled
 * once.
 *
 * An ARIA live region looks like a one-liner and behaves like a queue with
 * hardware quirks:
 *
 *   * Two messages written in the same frame become one. The region's text is
 *     replaced, and a screen reader announces what it finds when it looks —
 *     which is the second message, and never the first.
 *   * The same text twice is silence. Setting a node's text to what it already
 *     says is not a change, so "3 results" after "3 results" says nothing, and
 *     the user is left thinking the filter did not run.
 *   * `assertive` interrupts whatever the user is reading. It is for something
 *     that has gone wrong right now, and using it for a saved-successfully
 *     message makes an application exhausting to use.
 *
 * This module is the queue and the rules. It touches no DOM, so the awkward
 * parts are testable.
 */

export type Politeness = "polite" | "assertive";

export type Announcement = {
  readonly message: string;
  readonly politeness: Politeness;
  /** Distinct text for a repeated message; see `deduplicate`. */
  readonly text: string;
  readonly id: number;
  /** This message's own hold, or undefined for the queue's `clearAfterMs`. */
  readonly holdMs?: number;
  /** The slot this message was queued under, if any; see `replaces`. */
  readonly replaces?: string;
};

export type AnnounceOptions = {
  readonly politeness?: Politeness;
  /**
   * How long this one message stays in the region, instead of the queue's
   * `clearAfterMs`. One hold does not fit both "Saved" and a three-sentence
   * error.
   *
   * Bounded like the queue default: a finite number of milliseconds from 1 to
   * `MAX_CLEAR_MS`; anything else is a `RangeError`.
   */
  readonly holdMs?: number;
  /**
   * A slot this message replaces: the message still waiting under the same key
   * and politeness is dropped, and this one takes the position that one held.
   *
   * For a status that supersedes itself — a progress counter, a result count —
   * where the latest value is the only one worth hearing and the values behind
   * it are history. A message already showing is not a slot: it keeps its hold,
   * and this one waits behind it as usual.
   */
  readonly replaces?: string;
};

export type QueueOptions = {
  /**
   * How long a message stays in the region before it is cleared. Too short and
   * a slow reader misses it; too long and stale text is read when the user
   * navigates back to the region.
   *
   * A finite number of milliseconds from 1 to `MAX_CLEAR_MS`; anything else is
   * a `RangeError`.
   */
  readonly clearAfterMs?: number;
  /**
   * Make a repeated message distinct so it is announced again. On by default,
   * because a filter that returns "3 results" twice must say so twice.
   *
   * Read when the queue is created and not afterwards. The React binding keeps
   * one queue for the life of the component, so changing this on a later render
   * has no effect on what is already queued or on what is announced next.
   */
  readonly deduplicate?: boolean;
  /**
   * Called with each announcement as it becomes current: once per message, in
   * the order they are delivered, and never for one that `clear` dropped before
   * its turn. This is where to log, because the queue itself logs nothing.
   *
   * Reporting at `announce` instead would name messages a later `clear` drops,
   * and name a message queued behind five others long before anyone hears it.
   *
   * A callback that throws does not stall the queue: the message is current
   * either way and the error is rethrown from a microtask, so it reaches the
   * host unhandled rather than the caller of `announce`.
   *
   * Read when the queue is created, like `deduplicate`.
   */
  readonly onDeliver?: (announcement: Announcement) => void;
};

export const DEFAULT_CLEAR_MS = 1000;

/**
 * The longest hold a timer can keep: `setTimeout` holds its delay in a signed
 * 32-bit integer of milliseconds.
 */
export const MAX_CLEAR_MS = 2_147_483_647;

/**
 * Refuse a hold no timer can keep, whether it is the queue's default or one
 * message's own.
 *
 * `NaN`, zero and negative delays reach `setTimeout` as zero, and a delay above
 * `MAX_CLEAR_MS` overflows and fires at once — so `Infinity`, written to mean
 * "never clear", empties the region before a reader gets to it. Each of them
 * looks like a working option and fails where it is hardest to see, which is
 * why the value is refused where it is given rather than where it is used.
 */
function checkHold(option: string, ms: number): number {
  if (!Number.isFinite(ms) || ms < 1 || ms > MAX_CLEAR_MS) {
    throw new RangeError(
      `${option} must be a finite number of milliseconds from 1 to ${MAX_CLEAR_MS}, not ${ms}`,
    );
  }
  return ms;
}

/**
 * Refuse a politeness no region shows.
 *
 * A host paints two regions, the polite one and the assertive one, so a
 * misspelled `assertve` — or any value arriving from untyped JavaScript — is a
 * message that is queued, becomes current, is reported as delivered and reaches
 * neither region, all while holding the queue for a full hold. Like a hold, it
 * is refused where it is written: where it is used there is nothing left to
 * tell anyone about.
 */
function checkPoliteness(politeness: unknown): Politeness {
  if (politeness === undefined) return "polite";
  if (politeness !== "polite" && politeness !== "assertive") {
    const given =
      typeof politeness === "string"
        ? `"${politeness}"`
        : Object.prototype.toString.call(politeness);
    throw new RangeError(`politeness must be "polite" or "assertive", not ${given}`);
  }
  return politeness;
}

/** A message that is not a string names itself, rather than `trim`. */
function checkMessage(message: unknown): string {
  if (typeof message !== "string") {
    throw new TypeError(`message must be a string, not ${typeof message}`);
  }
  return message;
}

/**
 * A queue that hands out one announcement at a time.
 *
 * Messages are not merged and not dropped: each one is delivered, in order
 * within a politeness, with a gap between them, because that is the only way a
 * screen reader reads all of them. An assertive message describes something
 * that has gone wrong now, so it waits ahead of the polite ones rather than
 * behind them.
 *
 * The contract this makes to a caller — the order, the hold, what counts as
 * delivered and the ways a queued message is dropped — is the Delivery section
 * of the README.
 */
export class Announcer {
  #queue: Announcement[] = [];
  #current: Announcement | null = null;
  #counter = 0;
  #lastText = new Map<Politeness, string>();
  #options: Required<Omit<QueueOptions, "onDeliver">>;
  #onDeliver: QueueOptions["onDeliver"];

  constructor(options: QueueOptions = {}) {
    this.#options = {
      clearAfterMs: checkHold("clearAfterMs", options.clearAfterMs ?? DEFAULT_CLEAR_MS),
      deduplicate: options.deduplicate ?? true,
    };
    this.#onDeliver = options.onDeliver;
  }

  get clearAfterMs(): number {
    return this.#options.clearAfterMs;
  }

  /**
   * Change the hold for messages drained from now on, so a changed option does
   * not need a second queue. The host owns the timers, so a hold that is
   * already running is the host's to finish.
   *
   * A hold no timer can keep is a `RangeError`, and the one in use is left as
   * it was.
   */
  setClearAfterMs(clearAfterMs: number): this {
    this.#options = {
      ...this.#options,
      clearAfterMs: checkHold("clearAfterMs", clearAfterMs),
    };
    return this;
  }

  /** What the region should currently contain, or null for empty. */
  get current(): Announcement | null {
    return this.#current;
  }

  get waiting(): readonly Announcement[] {
    return this.#queue;
  }

  /**
   * Queue a message. An empty or whitespace-only message is ignored rather than
   * queued: clearing the region is what `advance` does, and announcing nothing
   * is not a thing a user can hear.
   *
   * The second argument is a politeness, or an object carrying a politeness, a
   * `holdMs` for this message alone — bounded like the queue default, and
   * refused here rather than at the timer — and a `replaces` key. A politeness
   * other than `polite` or `assertive` is refused here too, before the message
   * is looked at, because there is no region such a message could reach.
   *
   * A message with a `replaces` key takes the place of the one still waiting
   * under the same key and politeness, keeping that one's position, so a status
   * that supersedes itself leaves one waiting message rather than a history.
   *
   * An assertive message goes after the last waiting assertive one and ahead of
   * every waiting polite one; polite messages stay first-in-first-out. What is
   * already showing is never replaced, because a message cut off mid-word is a
   * message the user did not get.
   */
  announce(message: string, options: Politeness | AnnounceOptions = {}): this {
    const settings: AnnounceOptions =
      typeof options === "string" ? { politeness: options } : options;
    const politeness = checkPoliteness(settings.politeness);
    const holdMs =
      settings.holdMs === undefined ? undefined : checkHold("holdMs", settings.holdMs);
    const replaces = settings.replaces;

    const trimmed = checkMessage(message).trim();
    if (trimmed === "") return this;

    const announcement: Announcement = {
      message: trimmed,
      politeness,
      text: this.#distinct(trimmed, politeness),
      id: ++this.#counter,
      holdMs,
      replaces,
    };

    // A newer value for a slot nobody has heard yet: the waiting one is
    // history. Taking its position rather than the end of the queue is what
    // keeps the slot's place in the order, so the messages around it only ever
    // hear a fresher number, never a later one.
    const slot =
      replaces === undefined
        ? -1
        : this.#queue.findIndex(
            (a) => a.replaces === replaces && a.politeness === politeness,
          );
    if (slot !== -1) {
      this.#queue[slot] = announcement;
      return this;
    }

    if (politeness === "assertive") {
      const firstPolite = this.#queue.findIndex((a) => a.politeness === "polite");
      this.#queue.splice(firstPolite === -1 ? this.#queue.length : firstPolite, 0, announcement);
    } else {
      this.#queue.push(announcement);
    }

    if (!this.#current) this.advance();
    return this;
  }

  /**
   * Move to the next message, or clear the region when none is left.
   *
   * Called by the host on a timer. Keeping it explicit means the queue has no
   * timers of its own, and a test does not have to wait for one.
   *
   * This is also the one place a message is reported to `onDeliver`, after it
   * is current: a message is current exactly once, and one that never becomes
   * current was never heard.
   */
  advance(): Announcement | null {
    this.#current = this.#queue.shift() ?? null;
    if (this.#current) this.#deliver(this.#current);
    return this.#current;
  }

  /** Drop everything, e.g. when the component unmounts mid-flow. */
  clear(): this {
    this.#queue = [];
    this.#current = null;
    return this;
  }

  /**
   * A broken reporter must not stop the queue that was working: the message is
   * current whatever the callback does, and the error is handed to the host as
   * an unhandled one instead of surfacing from whoever called `announce`.
   */
  #deliver(announcement: Announcement): void {
    if (!this.#onDeliver) return;
    try {
      this.#onDeliver(announcement);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  /**
   * Setting a node's text to what it already says is not a change, so a
   * screen reader stays silent. A trailing zero-width space makes the text
   * distinct without changing a single thing the user hears — it is not read
   * out, and it does not affect the visual layout of a visually hidden region.
   */
  #distinct(message: string, politeness: Politeness): string {
    if (!this.#options.deduplicate) return message;
    const previous = this.#lastText.get(politeness);
    const text = previous === message ? message + "\u200b" : message;
    this.#lastText.set(politeness, text);
    return text;
  }
}
