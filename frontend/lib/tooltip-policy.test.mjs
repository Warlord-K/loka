import { test } from "node:test";
import assert from "node:assert/strict";
import { tipWorthShowing } from "./tooltip-policy.ts";

test("shortcut tooltips always show", () => {
  assert.equal(tipWorthShowing("Close tab (Cmd W)", "", false, true), true);
  assert.equal(tipWorthShowing("Search (Cmd K)", "Search everything", false, true), true);
});

test("buttons that already say what they do get no tooltip unless their text is cut off", () => {
  assert.equal(tipWorthShowing("Show the page on its own", "Full screen", false, false), false);
  assert.equal(tipWorthShowing("Spring launch plan", "Spring launch pl", true, false), true);
});

test("plain close and back icons get no tooltip, unclear icons keep theirs", () => {
  assert.equal(tipWorthShowing("Close tab", "", false, false), false);
  assert.equal(tipWorthShowing("Back to chats", "", false, false), false);
  assert.equal(tipWorthShowing("Fork Juniper", "", false, false), true);
  assert.equal(tipWorthShowing("Notifications", "4", false, false), true);
});

test("common icon actions, pictures and menu rows stay quiet", () => {
  assert.equal(tipWorthShowing("Copy a link", "", false, false), false);
  assert.equal(tipWorthShowing("More options", "", false, false), false);
  assert.equal(tipWorthShowing("Zoom in", "", false, false), false);
  assert.equal(tipWorthShowing("Olive", "", false, false, true), false);
  assert.equal(tipWorthShowing("A long row title that was cut", "A long row", true, false, true), true);
  assert.equal(tipWorthShowing("Links to and from this workspace", "", false, false), true);
});
