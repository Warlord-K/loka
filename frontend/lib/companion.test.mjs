import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_TAB, EMPTY_COMPANION, MAX_PANES, MAX_TABS, allTabs, closeTab, companionForStorage, makeTab, moveTab, openTab, paneOf, readCompanion, showTab, splitTab, tabLabel, tabShown, titleTab } from "./companion.ts";

const R = "aaaaaaaa-0000-4000-8000-000000000001";
const Q = "bbbbbbbb-0000-4000-8000-000000000002";
const keys = (state) => state.panes.map((p) => p.tabs.map((t) => t.key));

test("opening a tab focuses it and never duplicates it", () => {
  let state = openTab(EMPTY_COMPANION, makeTab("report", R, "Launch notes"));
  state = openTab(state, makeTab("quest", Q));
  state = openTab(state, makeTab("report", R));
  assert.deepEqual(keys(state), [[`report:${R}`, `quest:${Q}`]]);
  assert.equal(state.panes[0].active, `report:${R}`);
  assert.equal(state.open, true);
  assert.equal(allTabs(state)[0].title, "Launch notes", "a reopen keeps the known title");
});

test("the browser and the terminal each have one tab, and bad ids make no tab", () => {
  assert.equal(makeTab("browser", null).key, "browser");
  assert.equal(makeTab("terminal", "x").key, "terminal");
  assert.equal(makeTab("report", "x"), null);
  assert.equal(makeTab("quest", null), null);
  assert.equal(tabLabel(makeTab("terminal", null)), "Terminal");
});

test("tabs are capped across panes, dropping the oldest other tab", () => {
  let state = EMPTY_COMPANION;
  for (let i = 0; i < MAX_TABS + 3; i++) state = openTab(state, makeTab("report", `cccccccc-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`));
  assert.equal(allTabs(state).length, MAX_TABS);
  assert.equal(state.panes[0].active, state.panes[0].tabs.at(-1).key);
});

test("closing the active tab moves to its neighbour, then back to the chat", () => {
  let state = openTab(openTab(EMPTY_COMPANION, makeTab("report", R)), makeTab("quest", Q));
  state = closeTab(showTab(state, 0, `report:${R}`), `report:${R}`);
  assert.equal(state.panes[0].active, `quest:${Q}`);
  state = closeTab(state, `quest:${Q}`);
  assert.deepEqual(state, { panes: [{ tabs: [], active: CHAT_TAB }], focus: 0, open: false });
  assert.equal(closeTab(state, "nope"), state);
});

test("a tab splits into a new pane, up to three, and moves between panes", () => {
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeTab("report", R)), makeTab("quest", Q)), makeTab("terminal", null));
  state = splitTab(state, "terminal");
  assert.deepEqual(keys(state), [[`report:${R}`, `quest:${Q}`], ["terminal"]]);
  assert.equal(state.focus, 1);
  state = splitTab(state, `quest:${Q}`);
  assert.equal(state.panes.length, MAX_PANES);
  assert.equal(splitTab(state, `report:${R}`), state, "no fourth side pane");
  state = moveTab(state, `quest:${Q}`, 1, 0);
  assert.deepEqual(keys(state), [[`report:${R}`], [`quest:${Q}`, "terminal"]], "an emptied pane closes");
  assert.equal(paneOf(state, `quest:${Q}`), 1);
  assert.equal(state.panes[1].active, `quest:${Q}`);
  assert.equal(splitTab(moveTab(state, "terminal", 0), "terminal").panes.length, 3);
});

test("new tabs land in the focused pane", () => {
  let state = splitTab(openTab(openTab(EMPTY_COMPANION, makeTab("report", R)), makeTab("terminal", null)), "terminal");
  state = openTab(state, makeTab("quest", Q));
  assert.deepEqual(keys(state), [[`report:${R}`], ["terminal", `quest:${Q}`]]);
  state = showTab(state, 0, CHAT_TAB);
  assert.equal(state.focus, 0);
  assert.equal(tabShown(state, `quest:${Q}`), true);
  assert.equal(tabShown(state, `report:${R}`), false);
});

test("titles fill in later", () => {
  let state = splitTab(openTab(openTab(EMPTY_COMPANION, makeTab("report", R)), makeTab("quest", Q)), `quest:${Q}`);
  state = titleTab(state, `quest:${Q}`, "  Ship   the drawer ");
  assert.equal(tabLabel(state.panes[1].tabs[0]), "Ship the drawer");
  assert.equal(titleTab(state, `quest:${Q}`, ""), state);
});

test("saved layouts load safely, including the older one-pane shape", () => {
  const old = JSON.stringify({ tabs: [{ kind: "report", id: R, title: "Notes" }, { kind: "browser" }, { kind: "evil", id: R }, { kind: "quest", id: "bad" }], active: "browser", open: true });
  const state = readCompanion(old);
  assert.deepEqual(keys(state), [[`report:${R}`, "browser"]]);
  assert.equal(state.panes[0].active, "browser");
  assert.equal(state.open, true);
  const many = JSON.stringify({ panes: [{ tabs: [{ kind: "report", id: R }] }, { tabs: [{ kind: "report", id: R }, { kind: "terminal" }], active: "terminal" }, { tabs: [] }, { tabs: [{ kind: "quest", id: Q }] }], focus: 9, open: true });
  const loaded = readCompanion(many);
  assert.deepEqual(keys(loaded), [[`report:${R}`], ["terminal"]], "duplicates, empty panes and a fourth pane are dropped");
  assert.equal(loaded.focus, 1);
  assert.deepEqual(readCompanion("{nope"), EMPTY_COMPANION);
  assert.deepEqual(readCompanion(JSON.stringify({ tabs: [], active: "browser", open: true })), EMPTY_COMPANION);
});

test("patch tabs work in memory but never enter or return from storage", () => {
  const patch = makeTab("patch", R, "Review these changes");
  const state = openTab(openTab(EMPTY_COMPANION, makeTab("report", Q, "Notes")), patch);
  assert.equal(tabLabel(patch), "Review these changes");
  const stored = companionForStorage(state);
  assert.deepEqual(keys(stored), [[`report:${Q}`]]);
  assert.equal(JSON.stringify(stored).includes(R), false);
  assert.equal(JSON.stringify(stored).includes("Review these changes"), false);
  assert.deepEqual(keys(readCompanion(JSON.stringify(state))), [[`report:${Q}`]]);
});
