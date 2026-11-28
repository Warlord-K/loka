import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOps, pushStep, stepOps, UNDO_LIMIT } from "./canvas-undo.ts";

const item = (id, extra = {}) => ({ id, kind: "sticky", x: 0, y: 0, w: 100, h: 80, text: id, ...extra });
const doc = (items, edges = []) => ({ items, edges });

test("undoing an add removes the item", () => {
  const before = doc([item("a")]);
  const after = doc([item("a"), item("b")]);
  assert.deepEqual(stepOps(after, after, before), [{ op: "remove", ids: ["b"] }]);
});

test("undoing a delete brings back the item and its arrows", () => {
  const before = doc([item("a"), item("b")], [{ id: "e1", from: "a", to: "b" }]);
  const after = doc([item("a")]);
  assert.deepEqual(stepOps(after, after, before), [
    { op: "add", items: [item("b")] },
    { op: "connect", edges: [{ id: "e1", from: "a", to: "b" }] },
  ]);
});

test("undoing a move restores only the changed fields", () => {
  const before = doc([item("a", { x: 10, y: 20 })]);
  const after = doc([item("a", { x: 50, y: 20 })]);
  assert.deepEqual(stepOps(after, after, before), [{ op: "update", items: [{ id: "a", x: 10 }] }]);
});

test("undo skips items someone else already removed", () => {
  const before = doc([item("a", { x: 10 })]);
  const after = doc([item("a", { x: 50 })]);
  assert.deepEqual(stepOps(doc([]), after, before), []);
});

test("unlocking an item locked by the step sets it back to false", () => {
  const before = doc([item("a")]);
  const after = doc([item("a", { locked: true })]);
  assert.deepEqual(stepOps(after, after, before), [{ op: "update", items: [{ id: "a", locked: false }] }]);
});

test("redo replays the change and the stack stays bounded", () => {
  const before = doc([item("a")]);
  const after = doc([item("a"), item("b")]);
  assert.deepEqual(stepOps(before, before, after), [{ op: "add", items: [item("b")] }]);
  let stack = [];
  for (let i = 0; i < UNDO_LIMIT + 5; i += 1) stack = pushStep(stack, { before: doc([]), after: doc([item(`i${i}`)]) });
  assert.equal(stack.length, UNDO_LIMIT);
  assert.equal(pushStep([], { before, after: before }).length, 0);
});

test("applying undo ops locally lands on the earlier board at once", () => {
  const before = doc([item("a", { x: 10 }), item("b")], [{ id: "e1", from: "a", to: "b" }]);
  const after = doc([item("a", { x: 40 }), item("c")]);
  assert.deepEqual(applyOps(after, stepOps(after, after, before)), doc([item("a", { x: 10 }), item("b")], [{ id: "e1", from: "a", to: "b" }]));
});

test("applying redo ops locally lands on the later board", () => {
  const before = doc([item("a", { x: 10 }), item("b")], [{ id: "e1", from: "a", to: "b" }]);
  const after = doc([item("a", { x: 40 }), item("c")]);
  assert.deepEqual(applyOps(before, stepOps(before, before, after)), after);
});
