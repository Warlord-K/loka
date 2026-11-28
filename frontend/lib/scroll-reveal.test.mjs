import assert from "node:assert/strict";
import test from "node:test";
import { createScrollRevealController } from "./scroll-reveal.ts";

function fakeElement(props) {
  const attrs = new Map();
  return {
    scrollHeight: props.sh,
    clientHeight: props.ch,
    scrollWidth: props.sw ?? 100,
    clientWidth: props.cw ?? 100,
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
    classList: { contains: (name) => name === props.hiddenClass },
    has: (k) => attrs.has(k),
  };
}

test("ignores non-overflowing or scrollbar-none targets", () => {
  const { reveal, cleanup } = createScrollRevealController({ setTimer: () => 1, clearTimer: () => {} });
  const fit = fakeElement({ sh: 400, ch: 400 });
  const hidden = fakeElement({ sh: 800, ch: 400, hiddenClass: "scrollbar-none" });
  reveal(fit);
  reveal(hidden);
  assert.equal(fit.has("data-scrolling"), false);
  assert.equal(hidden.has("data-scrolling"), false);
  cleanup();
});

test("sets data-scrolling while scrolling and resets after delay", () => {
  const pending = new Map();
  let nextId = 1;
  const cleared = [];
  const { reveal, cleanup } = createScrollRevealController({
    delayMs: 500,
    setTimer: (fn) => {
      const id = nextId++;
      pending.set(id, fn);
      return id;
    },
    clearTimer: (id) => {
      cleared.push(id);
      pending.delete(id);
    },
  });
  const el = fakeElement({ sh: 900, ch: 400 });
  reveal(el);
  assert.equal(el.has("data-scrolling"), true);
  reveal(el);
  assert.deepEqual(cleared, [1]);
  assert.equal(el.has("data-scrolling"), true);
  pending.get(2)();
  assert.equal(el.has("data-scrolling"), false);
  reveal(el);
  assert.equal(el.has("data-scrolling"), true);
  cleanup();
  assert.equal(el.has("data-scrolling"), false);
});
