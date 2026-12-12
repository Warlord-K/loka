import { test } from "node:test";
import assert from "node:assert/strict";
import { addViewTab, closeViewTab, isViewTab, MAX_VIEW_TABS, readViewTabs } from "./view-tabs.ts";

const agent = "agent:0f8fad5b-d9cb-469f-a165-70867728950e";

test("only known views and agent windows are view tabs", () => {
  for (const ok of ["chat", "lists", "pages", "workspaces", "browser", "terminal", "academy", "quests", "agents", "quick", "workshop", "schedules", "usage", "feeds", "history", "changelog", agent]) assert.ok(isViewTab(ok), ok);
  for (const bad of ["main", "board", "agent:nope", "", null, 3, "lists "]) assert.equal(isViewTab(bad), false, String(bad));
});

test("a new view opens on the right and an open one is only focused", () => {
  assert.deepEqual(addViewTab(["chat"], "lists"), ["chat", "lists"]);
  assert.deepEqual(addViewTab(["chat", "lists"], "chat"), ["chat", "lists"]);
  const full = Array.from({ length: MAX_VIEW_TABS }, (_, i) => `agent:0f8fad5b-d9cb-469f-a165-7086772895${String(i).padStart(2, "0")}`);
  const added = addViewTab(full, "chat");
  assert.equal(added.length, MAX_VIEW_TABS);
  assert.equal(added.at(-1), "chat");
});

test("closing the shown view moves to its neighbour, closing the last leaves nothing", () => {
  assert.deepEqual(closeViewTab(["chat", "lists", "pages"], "lists", "lists"), { tabs: ["chat", "pages"], next: "pages" });
  assert.deepEqual(closeViewTab(["chat", "lists", "pages"], "pages", "pages"), { tabs: ["chat", "lists"], next: "lists" });
  assert.deepEqual(closeViewTab(["chat", "lists"], "chat", "lists"), { tabs: ["lists"], next: "lists" });
  assert.deepEqual(closeViewTab(["chat"], "chat", "chat"), { tabs: [], next: null });
});

test("saved tabs drop anything unknown and repeated", () => {
  assert.deepEqual(readViewTabs(JSON.stringify(["chat", "chat", "nope", agent, 4])), ["chat", agent]);
  assert.deepEqual(readViewTabs("not json"), []);
  assert.deepEqual(readViewTabs(null), []);
});
