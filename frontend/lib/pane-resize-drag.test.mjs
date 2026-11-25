import assert from "node:assert/strict";
import { test } from "node:test";
import { startPaneResizeDrag } from "./pane-resize-drag.ts";

class FakeTarget {
  listeners = new Map();
  captured = new Set();

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
  }

  setPointerCapture(pointerId) {
    this.captured.add(pointerId);
  }

  hasPointerCapture(pointerId) {
    return this.captured.has(pointerId);
  }

  releasePointerCapture(pointerId) {
    this.captured.delete(pointerId);
  }

  emit(type, event) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

function fixture() {
  const target = new FakeTarget();
  const frames = new Map();
  const bodyStyle = { cursor: "default", userSelect: "text" };
  let frameId = 0;
  const environment = {
    requestFrame(callback) {
      const id = ++frameId;
      frames.set(id, callback);
      return id;
    },
    cancelFrame(id) {
      frames.delete(id);
    },
    bodyStyle,
  };
  const runFrames = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  };
  return { target, frames, bodyStyle, environment, runFrames };
}

test("pointer moves coalesce to one preview per frame", () => {
  const f = fixture();
  const previews = [];
  const commits = [];
  startPaneResizeDrag({ target: f.target, pointerId: 7, start: 10, axis: "x", cursor: "col-resize", preview: (value) => previews.push(value), commit: (value) => commits.push(value), rollback() {} }, f.environment);
  f.target.emit("pointermove", { pointerId: 7, clientX: 12 });
  f.target.emit("pointermove", { pointerId: 7, clientX: 15 });
  assert.deepEqual(previews, []);
  assert.equal(f.frames.size, 1);
  f.runFrames();
  assert.deepEqual(previews, [15]);
  assert.deepEqual(commits, []);
});

test("pointer release flushes the final coordinate and commits once", () => {
  const f = fixture();
  const previews = [];
  const commits = [];
  startPaneResizeDrag({ target: f.target, pointerId: 3, start: 4, axis: "y", cursor: "row-resize", preview: (value) => previews.push(value), commit: (value) => commits.push(value), rollback() {} }, f.environment);
  f.target.emit("pointermove", { pointerId: 3, clientY: 8 });
  f.target.emit("pointerup", { pointerId: 3, clientY: 11 });
  assert.deepEqual(previews, [11]);
  assert.deepEqual(commits, [11]);
  assert.equal(f.frames.size, 0);
  assert.equal(f.target.captured.has(3), false);
  assert.deepEqual(f.bodyStyle, { cursor: "default", userSelect: "text" });
});

test("cancel discards a pending frame and rolls back", () => {
  const f = fixture();
  const previews = [];
  let commits = 0;
  let rollbacks = 0;
  startPaneResizeDrag({ target: f.target, pointerId: 5, start: 1, axis: "x", cursor: "col-resize", preview: (value) => previews.push(value), commit: () => commits++, rollback: () => rollbacks++ }, f.environment);
  f.target.emit("pointermove", { pointerId: 5, clientX: 9 });
  f.target.emit("pointercancel", { pointerId: 5, clientX: 9 });
  f.runFrames();
  assert.deepEqual(previews, []);
  assert.equal(commits, 0);
  assert.equal(rollbacks, 1);
});

test("unrelated pointers and clicks do not preview or commit", () => {
  const f = fixture();
  let previews = 0;
  let commits = 0;
  let rollbacks = 0;
  startPaneResizeDrag({ target: f.target, pointerId: 2, start: 20, axis: "x", cursor: "col-resize", preview: () => previews++, commit: () => commits++, rollback: () => rollbacks++ }, f.environment);
  f.target.emit("pointermove", { pointerId: 9, clientX: 30 });
  f.target.emit("pointerup", { pointerId: 9, clientX: 30 });
  assert.equal(f.target.captured.has(2), true);
  assert.equal(f.bodyStyle.cursor, "col-resize");
  f.target.emit("pointerup", { pointerId: 2, clientX: 20 });
  assert.equal(previews, 0);
  assert.equal(commits, 0);
  assert.equal(rollbacks, 1);
});

test("one drag ending does not clear another drag's global cursor", () => {
  const f = fixture();
  const other = new FakeTarget();
  const first = startPaneResizeDrag({ target: f.target, pointerId: 1, start: 0, axis: "x", cursor: "col-resize", preview() {}, commit() {}, rollback() {} }, f.environment);
  const second = startPaneResizeDrag({ target: other, pointerId: 2, start: 0, axis: "y", cursor: "row-resize", preview() {}, commit() {}, rollback() {} }, f.environment);
  assert.equal(f.bodyStyle.cursor, "row-resize");
  first.cancel();
  assert.equal(f.bodyStyle.cursor, "row-resize");
  assert.equal(f.bodyStyle.userSelect, "none");
  second.cancel();
  assert.deepEqual(f.bodyStyle, { cursor: "default", userSelect: "text" });
});
