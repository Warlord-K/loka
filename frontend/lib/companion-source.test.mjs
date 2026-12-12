import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { COMPANION_SOURCE_DRAG, COMPANION_SOURCE_EVENT, companionSourceProps, companionWebSource } from "../components/world/companion-source.ts";

test("accepts safe web sources", () => {
  assert.deepEqual(companionWebSource("https://example.com/path", "Example"), { kind: "web", url: "https://example.com/path", title: "Example" });
  assert.equal(companionWebSource("report:abc123"), null);
  assert.equal(companionWebSource("https://user:secret@example.com"), null);
  assert.equal(companionWebSource("not a url"), null);
});

test("claims menus and drags only when a host accepts them", (t) => {
  const previous = globalThis.window;
  const target = new EventTarget();
  globalThis.window = target;
  t.after(() => {
    globalThis.window = previous;
  });
  const source = { kind: "quest", id: "abc123", title: "Launch" };
  const props = companionSourceProps(source);
  const menu = { currentTarget: { getBoundingClientRect: () => ({ left: 10, bottom: 20 }), matches: () => true }, clientX: 4, clientY: 5, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  props.onContextMenu(menu);
  assert.equal(menu.prevented, undefined);

  const received = [];
  target.addEventListener(COMPANION_SOURCE_EVENT, (event) => {
    received.push(event.detail);
    event.preventDefault();
  });
  props.onContextMenu(menu);
  assert.equal(menu.prevented, true);
  assert.equal(menu.stopped, true);
  assert.deepEqual(received[0], { type: "menu", source, trigger: menu.currentTarget, x: 4, y: 5 });

  const values = new Map();
  const dragTarget = {};
  const drag = { currentTarget: dragTarget, dataTransfer: { effectAllowed: "none", setData: (kind, value) => values.set(kind, value) }, stopPropagation() { this.stopped = true; } };
  props.onDragStart(drag);
  assert.equal(values.get(COMPANION_SOURCE_DRAG), "quest");
  assert.equal(drag.stopped, true);
  assert.equal(received[1].type, "drag");
  companionSourceProps(source).onDragEnd({ currentTarget: dragTarget, stopPropagation() {} });
  assert.equal(received[2].type, "end");
});

test("source drag defers React drag state with requestAnimationFrame for WKWebView", () => {
  const world = readFileSync(new URL("../components/world/shell/companion-store.ts", import.meta.url), "utf8");
  assert.match(world, /if \(detail\.type === "drag"\) \{\s*sourceDrag\.current = prepared;\s*window\.requestAnimationFrame\(/);
});
