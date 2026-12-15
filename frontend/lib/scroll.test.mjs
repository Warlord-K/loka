import { test } from "node:test";
import assert from "node:assert/strict";
import { isGliding, scrollWithin } from "./scroll.ts";

function harness({ reduce = false } = {}) {
  const frames = [];
  let now = 0;
  const listeners = new Map();
  const area = {
    parentElement: null,
    isConnected: true,
    scrollHeight: 2400,
    clientHeight: 600,
    scrollWidth: 800,
    clientWidth: 800,
    scrollTop: 0,
    scrollLeft: 0,
    clientTop: 0,
    style: { scrollBehavior: "" },
    dataset: {},
    jumps: 0,
    getBoundingClientRect: () => ({ top: 100, left: 0, width: 800, height: 600 }),
    dispatchEvent() {
      this.jumps += 1;
      return true;
    },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
    scrollTo(opts) {
      this.scrollTop = opts.top;
    },
  };
  const target = { top: 1500 };
  const heading = {
    parentElement: area,
    isConnected: true,
    getBoundingClientRect: () => ({ top: target.top - area.scrollTop, left: 0, width: 700, height: 32 }),
  };
  const saved = {
    getComputedStyle: globalThis.getComputedStyle,
    window: globalThis.window,
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
    Event: globalThis.Event,
  };
  globalThis.getComputedStyle = (node) =>
    node === area
      ? { overflowY: "auto", overflowX: "hidden", scrollMarginTop: "16px" }
      : { overflowY: "visible", overflowX: "visible", scrollMarginTop: "16px" };
  globalThis.window = { matchMedia: () => ({ matches: reduce }) };
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  globalThis.cancelAnimationFrame = () => {};
  globalThis.Event ??= class {
    constructor(type) {
      this.type = type;
    }
  };
  const run = (limit = 400) => {
    for (let i = 0; i < limit && frames.length; i += 1) {
      now += 16;
      frames.shift()(now);
    }
  };
  const restore = () => {
    globalThis.getComputedStyle = saved.getComputedStyle;
    globalThis.window = saved.window;
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.caf;
    globalThis.Event = saved.Event;
  };
  return { area, heading, target, listeners, run, restore };
}

const expectedTop = (headingTop) => headingTop - 100 - 16;

test("scrollWithin glides vertically and lands exactly on the target", () => {
  const h = harness();
  let arrived = null;
  try {
    scrollWithin(h.heading, { block: "start", smooth: true, onArrive: (ok) => (arrived = ok) });
    assert.equal(h.area.jumps, 1);
    assert.equal(h.area.scrollTop, expectedTop(1500) - 600 * 1.25);
    assert.ok(isGliding(h.area));
    h.run();
    assert.equal(arrived, true);
    assert.equal(h.area.scrollTop, expectedTop(1500));
    assert.equal(isGliding(h.area), false);
    assert.equal(h.area.dataset.gliding, undefined);
  } finally {
    h.restore();
  }
});

test("scrollWithin keeps aiming at the target when rows above it change height mid-glide", () => {
  const h = harness();
  try {
    scrollWithin(h.heading, { block: "start", smooth: true });
    h.run(4);
    h.target.top = 1700;
    h.run();
    assert.equal(h.area.scrollTop, expectedTop(1700));
  } finally {
    h.restore();
  }
});

test("scrollWithin stops gliding when the person scrolls", () => {
  const h = harness();
  let arrived = null;
  try {
    scrollWithin(h.heading, { block: "start", smooth: true, onArrive: (ok) => (arrived = ok) });
    h.run(3);
    h.listeners.get("wheel")();
    assert.equal(arrived, false);
    assert.equal(isGliding(h.area), false);
  } finally {
    h.restore();
  }
});

test("scrollWithin jumps straight there when reduced motion is on", () => {
  const h = harness({ reduce: true });
  let arrived = null;
  try {
    scrollWithin(h.heading, { block: "start", smooth: true, onArrive: (ok) => (arrived = ok) });
    assert.equal(arrived, true);
    assert.equal(h.area.scrollTop, expectedTop(1500));
  } finally {
    h.restore();
  }
});

test("reveal places short messages a little above center and tall ones at the top", () => {
  const h = harness({ reduce: true });
  try {
    scrollWithin(h.heading, { block: "reveal", smooth: true });
    const room = 600 - 32;
    assert.equal(h.area.scrollTop, 1500 - 100 - room * 0.4);
  } finally {
    h.restore();
  }
});
