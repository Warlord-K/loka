import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BINDINGS, bindingConflict, comboFromEvent, comboKeys, readBindings } from "./shortcuts.ts";

const key = (code, mods = {}) => ({ key: code.replace(/^Key/, "").toLowerCase(), code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

test("combos use Cmd on a Mac and Ctrl elsewhere", () => {
  assert.equal(comboFromEvent(key("KeyN", { metaKey: true }), true), "Mod+KeyN");
  assert.equal(comboFromEvent(key("KeyN", { ctrlKey: true }), false), "Mod+KeyN");
  assert.equal(comboFromEvent(key("KeyN", { ctrlKey: true }), true), null);
  assert.equal(comboFromEvent(key("KeyN"), true), null);
  assert.equal(comboFromEvent({ ...key("KeyN", { metaKey: true }), key: "Meta" }, true), null);
  assert.equal(comboFromEvent(key("KeyT", { metaKey: true, altKey: true, shiftKey: true }), true), "Mod+Alt+Shift+KeyT");
});

test("keys read as keycaps", () => {
  assert.deepEqual(comboKeys("Mod+Alt+KeyN", true), ["⌘", "⌥", "N"]);
  assert.deepEqual(comboKeys("Mod+Shift+Backslash", false), ["Ctrl", "Shift", "\\"]);
});

test("saved bindings drop reserved, broken and duplicate combos", () => {
  assert.deepEqual(readBindings(null), DEFAULT_BINDINGS);
  assert.deepEqual(readBindings("nope"), DEFAULT_BINDINGS);
  const read = readBindings(JSON.stringify({ newTab: "Mod+KeyK", browserTab: "Mod+Alt+KeyB", terminalTab: "Mod+Alt+KeyB", closeTab: "Hyper+KeyW" }));
  assert.equal(read.newTab, DEFAULT_BINDINGS.newTab);
  assert.equal(read.browserTab, "Mod+Alt+KeyB");
  assert.equal(read.terminalTab, DEFAULT_BINDINGS.terminalTab);
  assert.equal(read.closeTab, DEFAULT_BINDINGS.closeTab);
});

test("conflicts name the other action", () => {
  assert.match(bindingConflict(DEFAULT_BINDINGS, "newTab", "Mod+KeyB"), /browser tab/);
  assert.match(bindingConflict(DEFAULT_BINDINGS, "newTab", "Mod+KeyK"), /already used/);
  assert.equal(bindingConflict(DEFAULT_BINDINGS, "newTab", "Mod+KeyN"), null);
  assert.equal(bindingConflict(DEFAULT_BINDINGS, "newTab", "Mod+Alt+KeyJ"), null);
});
