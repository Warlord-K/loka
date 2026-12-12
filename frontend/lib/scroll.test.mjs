import { test } from "node:test";
import assert from "node:assert/strict";
import { scrollWithin } from "./scroll.ts";

test("scrollWithin smoothly scrolls vertically even when the container has no horizontal overflow", () => {
  const prevComputed = globalThis.getComputedStyle;
  const prevWindow = globalThis.window;
  const prevEvent = globalThis.Event;
  const calls = [];
  let jumped = 0;

  const area = {
    parentElement: null,
    scrollHeight: 2400,
    clientHeight: 600,
    scrollWidth: 800,
    clientWidth: 800,
    scrollTop: 0,
    scrollLeft: 0,
    clientTop: 0,
    getBoundingClientRect: () => ({ top: 100, left: 0, width: 800, height: 600 }),
    dispatchEvent: () => {
      jumped += 1;
      return true;
    },
    scrollTo: (opts) => calls.push(opts),
  };
  const heading = {
    parentElement: area,
    getBoundingClientRect: () => ({ top: 1500, left: 0, width: 700, height: 32 }),
  };

  globalThis.getComputedStyle = (node) =>
    node === area
      ? { overflowY: "auto", overflowX: "hidden", scrollMarginTop: "16px" }
      : { overflowY: "visible", overflowX: "visible", scrollMarginTop: "16px" };
  globalThis.window = { matchMedia: () => ({ matches: false }) };

  try {
    scrollWithin(heading, { block: "start", smooth: true });
    assert.equal(jumped, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].behavior, "smooth");
    assert.equal(calls[0].top, 1384);
    assert.equal(area.scrollTop, 1384 - 600 * 1.25);
  } finally {
    globalThis.getComputedStyle = prevComputed;
    globalThis.window = prevWindow;
    globalThis.Event = prevEvent;
  }
});
