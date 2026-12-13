import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AnnouncerProvider, useAnnounce, type UseAnnounce } from "../src/index.ts";

function Consumer() {
  const { announce } = useAnnounce();
  return createElement("button", { onClick: () => announce("Saved") }, "Save");
}

// The queue itself is not exposed, so two consumers that were handed the same
// announce and clear were handed the same queue.
function Capture({ into }: { into: UseAnnounce[] }) {
  into.push(useAnnounce());
  return null;
}

function occurrences(html: string, pattern: RegExp): number {
  return html.match(pattern)?.length ?? 0;
}

// Two calls to useAnnouncer mean two pairs of regions fed by two queues, and
// two messages can then change regions in the same frame.
test("two consumers under one provider share a single pair of regions", () => {
  const html = renderToStaticMarkup(
    createElement(
      AnnouncerProvider,
      null,
      createElement(Consumer),
      createElement(Consumer),
    ),
  );

  assert.equal(occurrences(html, /aria-live="polite"/g), 1);
  assert.equal(occurrences(html, /aria-live="assertive"/g), 1);
  assert.equal(occurrences(html, /<button/g), 2, "both consumers rendered");
});

// A layout that provides and a route that provides again is how a page ends up
// with two queues by accident.
test("a provider inside another adds no regions of its own", () => {
  const html = renderToStaticMarkup(
    createElement(
      AnnouncerProvider,
      null,
      createElement(
        AnnouncerProvider,
        { clearAfterMs: 50 },
        createElement(Consumer),
      ),
    ),
  );

  assert.equal(occurrences(html, /aria-live="polite"/g), 1);
  assert.equal(occurrences(html, /aria-live="assertive"/g), 1);
  assert.equal(occurrences(html, /<button/g), 1, "the inner children still render");
});

// Rendering one pair of regions is half of it: what is below the inner provider
// has to announce into the queue those regions belong to.
test("a consumer under a nested provider announces into the outer queue", () => {
  const captured: UseAnnounce[] = [];

  renderToStaticMarkup(
    createElement(
      AnnouncerProvider,
      null,
      createElement(Capture, { into: captured }),
      createElement(
        AnnouncerProvider,
        { clearAfterMs: 50 },
        createElement(
          AnnouncerProvider,
          null,
          createElement(Capture, { into: captured }),
        ),
      ),
    ),
  );

  assert.equal(captured.length, 2, "both consumers rendered");
  assert.equal(
    captured[0],
    captured[1],
    "two levels of nesting still hand out the one queue",
  );
});

// This is the arrangement the nesting rule exists to replace: side by side, the
// providers are two queues and two pairs of regions.
test("two providers side by side are two queues", () => {
  const captured: UseAnnounce[] = [];

  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(AnnouncerProvider, null, createElement(Capture, { into: captured })),
      createElement(AnnouncerProvider, null, createElement(Capture, { into: captured })),
    ),
  );

  assert.notEqual(captured[0], captured[1]);
  assert.equal(occurrences(html, /aria-live="polite"/g), 2);
  assert.equal(occurrences(html, /aria-live="assertive"/g), 2);
});

// Context reaches a subtree, not a page: a component beside the provider is not
// below it, and announcing there would announce into nothing.
test("a consumer beside the provider is not below it", () => {
  assert.throws(
    () =>
      renderToStaticMarkup(
        createElement(
          "div",
          null,
          createElement(AnnouncerProvider, null),
          createElement(Consumer),
        ),
      ),
    /AnnouncerProvider/,
  );
});

// The regions come last so that the markup a caller wrote keeps its own order,
// and a provider with nothing in it is still the pair of regions a page needs.
test("the regions are rendered after the children", () => {
  const html = renderToStaticMarkup(
    createElement(AnnouncerProvider, null, createElement(Consumer)),
  );

  assert.ok(
    html.indexOf("<button") < html.indexOf('aria-live="polite"'),
    "the children come first",
  );

  const empty = renderToStaticMarkup(createElement(AnnouncerProvider, null));
  assert.equal(occurrences(empty, /aria-live="polite"/g), 1);
  assert.equal(occurrences(empty, /aria-live="assertive"/g), 1);
});

test("the provider refuses an impossible hold at render", () => {
  assert.throws(
    () =>
      renderToStaticMarkup(
        createElement(AnnouncerProvider, { clearAfterMs: 0 }, createElement(Consumer)),
      ),
    RangeError,
  );
});

// A nested provider's options are ignored, which is not the same as unread: a
// hold no timer can keep is still refused where it was written.
test("a nested provider refuses an impossible hold where it is given", () => {
  assert.throws(
    () =>
      renderToStaticMarkup(
        createElement(
          AnnouncerProvider,
          null,
          createElement(
            AnnouncerProvider,
            { clearAfterMs: Infinity },
            createElement(Consumer),
          ),
        ),
      ),
    RangeError,
  );
});

test("announcing without a provider says which one is missing", () => {
  assert.throws(() => renderToStaticMarkup(createElement(Consumer)), /AnnouncerProvider/);
});
