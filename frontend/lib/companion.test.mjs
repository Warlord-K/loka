import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_COMPANION,
  MAIN_TAB,
  MAX_PANES,
  MAX_TABS,
  WEB_SLOTS,
  activeKey,
  allTabs,
  centerColumns,
  centerTabsCount,
  closeTab,
  collapsePanes,
  snapshotSplit,
  splitLabel,
  restoreSplit,
  readSavedSplits,
  rememberSplit,
  openInPlace,
  newGroup,
  companionForStorage,
  cycleTab,
  focusPane,
  openBeside,
  openChatSplit,
  placeBeside,
  makeTab,
  makeThreadTab,
  makeViewTab,
  moveTab,
  newWebTab,
  openTab,
  paneOf,
  readCompanion,
  rehomeHiddenMain,
  resizePanes,
  stageCompanionTab,
  showMain,
  showTab,
  splitTab,
  tabLabel,
  tabShown,
  titleTab,
  webSlot,
} from "./companion.ts";

const R = "aaaaaaaa-0000-4000-8000-000000000001";
const Q = "bbbbbbbb-0000-4000-8000-000000000002";
const S = "cccccccc-0000-4000-8000-000000000003";
const D = "eeeeeeee-0000-4000-8000-000000000005";
const keys = (state) => state.panes.map((p) => p.tabs.map((t) => t.key));

test("a fresh layout has the main view as the only middle tab and an empty staging slot", () => {
  assert.deepEqual(keys(EMPTY_COMPANION), [[], [MAIN_TAB]]);
  assert.deepEqual(EMPTY_COMPANION.panes.map((p) => p.region), ["right", "center"]);
  assert.equal(tabShown(EMPTY_COMPANION, MAIN_TAB), true);
  assert.equal(closeTab(EMPTY_COMPANION, MAIN_TAB), EMPTY_COMPANION, "the main tab never closes");
  assert.equal(placeBeside(EMPTY_COMPANION, MAIN_TAB, "left"), EMPTY_COMPANION, "the main tab stays where it is");
});

test("opening a tab focuses it and never duplicates it", () => {
  let state = openTab(EMPTY_COMPANION, makeTab("report", R, "Launch notes"), 1);
  state = openTab(state, makeTab("quest", Q), 1);
  state = openTab(state, makeTab("report", R));
  assert.deepEqual(keys(state)[1], [MAIN_TAB, `report:${R}`, `quest:${Q}`]);
  assert.equal(state.panes[1].active, `report:${R}`);
  assert.equal(state.open, false);
  assert.equal(allTabs(state).find((t) => t.key === `report:${R}`).title, "Launch notes", "a reopen keeps the known title");
});

test("opening beside makes a split to the right, reuses it, and moves a hidden sibling out", () => {
  const agent = makeTab("agent", R, "Priya");
  let state = openTab(EMPTY_COMPANION, agent, 1);
  state = openBeside(state, makeTab("report", Q));
  assert.deepEqual(centerColumns(state).map((col) => keys(state)[col[0]]), [[MAIN_TAB, agent.key], [`report:${Q}`]]);
  assert.equal(activeKey(state), `report:${Q}`);
  state = focusPane(state, paneOf(state, agent.key));
  state = openBeside(state, makeTab("report", S));
  assert.equal(centerColumns(state).length, 2, "the next link reuses the column on the right");
  assert.equal(paneOf(state, `report:${S}`), paneOf(state, `report:${Q}`));
  const again = openBeside(state, makeTab("report", Q));
  assert.equal(allTabs(again).filter((t) => t.key === `report:${Q}`).length, 1);
  assert.equal(activeKey(again), `report:${Q}`);

  let sibling = openTab(openTab(EMPTY_COMPANION, agent, 1), makeTab("report", Q), 1);
  sibling = showTab(sibling, paneOf(sibling, agent.key), agent.key);
  sibling = openBeside(sibling, makeTab("report", Q));
  assert.equal(centerColumns(sibling).length, 2);
  assert.notEqual(paneOf(sibling, `report:${Q}`), paneOf(sibling, agent.key));
});

test("chat split opens directly beside the triggering pane without covering an adjacent non-chat pane", () => {
  const pages = makeViewTab("pages");
  const workspaces = makeViewTab("workspaces");
  const chat = makeTab("agent", R, "Olive");
  const room = makeTab("room", Q, "Launch week room");
  let state = openTab(EMPTY_COMPANION, pages, 1);
  state = placeBeside(stageCompanionTab(state, workspaces), workspaces.key, "right", paneOf(state, pages.key));
  state = openChatSplit(state, chat, "right", paneOf(state, pages.key));
  assert.deepEqual(centerColumns(state).map((col) => keys(state)[col[0]]), [[MAIN_TAB, pages.key], [chat.key], [workspaces.key]]);
  state = openChatSplit(state, room, "right", paneOf(state, workspaces.key));
  assert.deepEqual(centerColumns(state).map((col) => keys(state)[col[0]]), [[MAIN_TAB, pages.key], [chat.key], [workspaces.key], [room.key]]);
  state = closeTab(state, chat.key);
  assert.deepEqual(centerColumns(state).map((col) => keys(state)[col[0]]), [[MAIN_TAB, pages.key], [workspaces.key], [room.key]]);
});

test("a companion source places without eviction and moves an existing entity", () => {
  const report = makeTab("report", R, "Launch notes");
  const beside = placeBeside(stageCompanionTab(EMPTY_COMPANION, report), report.key, "right");
  assert.equal(centerColumns(beside).length, 2);
  assert.equal(beside.panes[paneOf(beside, report.key)].active, report.key);
  assert.equal(beside.panes[0].tabs.length, 0, "the staging slot never keeps a tab");
  const placed = moveTab(stageCompanionTab(EMPTY_COMPANION, report), report.key, paneOf(EMPTY_COMPANION, MAIN_TAB));
  assert.equal(paneOf(placed, report.key), paneOf(placed, MAIN_TAB));
  assert.equal(placed.panes[paneOf(placed, report.key)].active, report.key);

  const moved = placeBeside(stageCompanionTab(placed, makeTab("report", R, "Changed title")), report.key, "right");
  assert.equal(centerColumns(moved).length, 2);
  assert.equal(allTabs(moved).filter((tab) => tab.key === report.key).length, 1);
  assert.equal(allTabs(moved).find((tab) => tab.key === report.key).title, "Launch notes");

  let full = EMPTY_COMPANION;
  for (let i = 0; i < MAX_TABS - 1; i++) full = openTab(full, makeTab("report", `dddddddd-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`), 1);
  assert.equal(stageCompanionTab(full, makeTab("quest", Q)), null);
});

test("tabs opened in the middle sit beside the main view and the side stays closed", () => {
  let state = openTab(EMPTY_COMPANION, makeTab("agent", R, "Priya"));
  assert.deepEqual(keys(state)[1], [MAIN_TAB, `agent:${R}`]);
  assert.equal(state.open, false);
  assert.equal(tabShown(state, `agent:${R}`), true);
  state = showMain(state);
  assert.equal(state.panes[1].active, MAIN_TAB);
});

test("the browser and the terminal each have one tab, and bad ids make no tab", () => {
  assert.equal(makeTab("browser", null).key, "browser");
  assert.equal(makeTab("terminal", "x").key, "terminal");
  assert.equal(makeTab("report", "x"), null);
  assert.equal(makeTab("quest", null), null);
  assert.equal(tabLabel(makeTab("terminal", null)), "Terminal");
});

test("tabs are capped, dropping the oldest other tab but never the main view", () => {
  let state = EMPTY_COMPANION;
  for (let i = 0; i < MAX_TABS + 3; i++) state = openTab(state, makeTab("report", `cccccccc-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`), 1);
  assert.equal(allTabs(state).length, MAX_TABS);
  assert.ok(allTabs(state).some((t) => t.key === MAIN_TAB));
});

test("closing the active tab moves to its neighbour, then back to the main view", () => {
  let state = openTab(openTab(EMPTY_COMPANION, makeTab("report", R), 1), makeTab("quest", Q), 1);
  state = closeTab(showTab(state, 1, `report:${R}`), `report:${R}`);
  assert.equal(state.panes[1].active, `quest:${Q}`);
  state = closeTab(state, `quest:${Q}`);
  assert.deepEqual(keys(state), [[], [MAIN_TAB]]);
  assert.equal(state.panes[1].active, MAIN_TAB);
  assert.equal(state.open, false);
  assert.equal(closeTab(state, "nope"), state);
});

test("the middle splits like an editor: right makes a column, down stacks in a column", () => {
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeTab("agent", R)), makeTab("report", Q)), makeTab("report", S));
  state = splitTab(state, `report:${Q}`, "right");
  assert.deepEqual(centerColumns(state).map((col) => col.map((i) => keys(state)[i])), [[[MAIN_TAB, `agent:${R}`, `report:${S}`]], [[`report:${Q}`]]]);
  assert.equal(activeKey(state), `report:${Q}`);
  state = splitTab(state, `report:${S}`, "down");
  const cols = centerColumns(state).map((col) => col.map((i) => keys(state)[i]));
  assert.deepEqual(cols, [[[MAIN_TAB, `agent:${R}`], [`report:${S}`]], [[`report:${Q}`]]]);
  const lone = paneOf(state, `report:${Q}`);
  assert.equal(splitTab(state, `report:${Q}`, "down"), state, "a lone tab has nothing to split from");
  state = moveTab(state, `report:${Q}`, paneOf(state, MAIN_TAB));
  assert.equal(centerColumns(state).length, 1, "an emptied column closes");
  assert.ok(lone > 0);
  state = splitTab(state, `agent:${R}`, "right");
  state = splitTab(state, `report:${Q}`, "right");
  assert.equal(centerColumns(state).length, 3);
});

test("a split lands right after the column it came from", () => {
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeTab("agent", R)), makeTab("report", Q)), makeTab("report", S));
  state = splitTab(state, `report:${S}`, "right");
  state = showTab(state, paneOf(state, MAIN_TAB), `report:${Q}`);
  state = splitTab(state, `report:${Q}`, "right");
  const order = centerColumns(state).map((col) => keys(state)[col[0]][0]);
  assert.deepEqual(order, [MAIN_TAB, `report:${Q}`, `report:${S}`]);
});

test("the pane cap holds however the middle is split", () => {
  let state = EMPTY_COMPANION;
  for (let i = 0; i < 12; i++) state = openTab(state, makeTab("report", `dddddddd-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`), 1);
  for (let i = 0; i < 12; i++) state = splitTab(state, `report:dddddddd-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, i % 2 ? "down" : "right");
  assert.equal(state.panes.length, MAX_PANES);
});

test("a tab splits to the left, right or below the pane it sits in", () => {
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeTab("report", R), 1), makeTab("quest", Q), 1), makeTab("terminal", null), 1);
  state = placeBeside(state, "terminal", "down");
  assert.deepEqual(centerColumns(state).map((col) => col.map((i) => keys(state)[i])), [[[MAIN_TAB, `report:${R}`, `quest:${Q}`], ["terminal"]]]);
  assert.equal(activeKey(state), "terminal");
  state = placeBeside(state, `report:${R}`, "left", paneOf(state, MAIN_TAB));
  assert.deepEqual(centerColumns(state).map((col) => keys(state)[col[0]][0]), [`report:${R}`, MAIN_TAB]);
  state = placeBeside(state, "terminal", "right", paneOf(state, "terminal"));
  assert.deepEqual(centerColumns(state).map((col) => keys(state)[col[0]][0]), [`report:${R}`, MAIN_TAB, "terminal"], "a lone stacked tab can still take its own column");
  assert.equal(placeBeside(state, "terminal", "down", paneOf(state, "terminal")), state, "a lone tab has nothing to split from");
  assert.ok(state.panes.every((p) => p.region === "center" || p.tabs.length === 0));
});

test("tab cycling wraps through the tabs of the focused pane", () => {
  let state = showTab(openTab(openTab(EMPTY_COMPANION, makeTab("report", R), 1), makeTab("quest", Q), 1), 1, MAIN_TAB);
  state = cycleTab(state, 1);
  assert.equal(state.panes[1].active, `report:${R}`);
  state = cycleTab(cycleTab(state, 1), 1);
  assert.equal(state.panes[1].active, MAIN_TAB);
  assert.equal(cycleTab(state, -1).panes[1].active, `quest:${Q}`);
});

test("collapsing a split merges its tabs behind the surviving pane and focuses it", () => {
  let state = openTab(openTab(EMPTY_COMPANION, makeTab("agent", R)), makeTab("report", Q));
  state = splitTab(state, `report:${Q}`, "right");
  const left = paneOf(state, MAIN_TAB);
  const right = paneOf(state, `report:${Q}`);
  const coveredLeft = collapsePanes(state, [left], right);
  assert.equal(centerColumns(coveredLeft).length, 1);
  assert.equal(coveredLeft.panes[1].active, `report:${Q}`);
  assert.equal(activeKey(coveredLeft), `report:${Q}`);
  const coveredRight = collapsePanes(state, [right], left);
  assert.equal(centerColumns(coveredRight).length, 1);
  assert.equal(coveredRight.panes[1].active, `agent:${R}`);
  assert.equal(activeKey(coveredRight), `agent:${R}`);
});

test("expanding one pane to full view keeps tab groups and gives it the full width", () => {
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeTab("agent", R)), makeTab("report", Q)), makeTab("quest", Q));
  state = splitTab(state, `report:${Q}`, "right");
  const right = paneOf(state, `report:${Q}`);
  state = { ...state, panes: state.panes.map((p, i) => (i === right ? { ...p, w: 0.4 } : p)) };
  state = newGroup(state, `report:${Q}`);
  const grouped = state.panes[paneOf(state, `report:${Q}`)];
  assert.ok(grouped.groups?.length, "the split pane holds a group");
  const into = paneOf(state, MAIN_TAB);
  const merged = collapsePanes(state, [paneOf(state, `report:${Q}`)], into);
  const survivor = merged.panes[paneOf(merged, MAIN_TAB)];
  assert.equal(centerColumns(merged).length, 1);
  assert.equal(survivor.groups?.length, 1, "the group survives the merge");
  assert.ok(survivor.tabs.find((t) => t.key === `report:${Q}`)?.group, "the moved tab stays in its group");
  const narrow = paneOf(state, `report:${Q}`);
  const main = state.panes[paneOf(state, MAIN_TAB)];
  assert.ok(Math.abs(state.panes[narrow].w / main.w - 0.4) < 1e-9, "the narrow pane keeps its share");
  const widened = collapsePanes(state, [paneOf(state, MAIN_TAB)], narrow);
  assert.equal(widened.panes[paneOf(widened, `report:${Q}`)].w, 1, "the pane left on its own takes the full width");
});

test("a sidebar view replaces the active tab and folds a split into one pane", () => {
  let state = openTab(openTab(EMPTY_COMPANION, makeTab("agent", R)), makeTab("report", Q));
  const replaced = openInPlace(state, makeViewTab("quests"));
  const keys = allTabs(replaced).map((t) => t.key);
  assert.ok(keys.includes("view:quests"));
  assert.ok(!keys.includes(`report:${Q}`), "the active tab is replaced, not joined by a new one");
  assert.equal(activeKey(replaced), "view:quests");
  state = splitTab(state, `report:${Q}`, "right");
  assert.equal(centerColumns(state).length, 2);
  const folded = openInPlace(state, makeViewTab("lists"));
  assert.equal(centerColumns(folded).length, 1, "the split folds into one full pane");
  assert.equal(activeKey(folded), "view:lists");
  const again = openInPlace(folded, makeViewTab("lists"));
  assert.equal(allTabs(again).filter((t) => t.key === "view:lists").length, 1, "an open view is focused, never duplicated");
});

test("a split view is saved like a tab group and comes back after switching away", () => {
  let state = openTab(openTab(EMPTY_COMPANION, makeTab("agent", R, "Juniper")), makeTab("report", Q, "Launch plan"));
  state = splitTab(state, `report:${Q}`, "right");
  const split = snapshotSplit(state, "abc123");
  assert.ok(split, "two panes make a split");
  assert.equal(split.panes.length, 2);
  assert.equal(splitLabel(split), "Juniper | Launch plan");
  assert.equal(snapshotSplit(EMPTY_COMPANION, "abc123"), null, "a single pane is not a split");
  const away = openInPlace(state, makeViewTab("quests"));
  assert.equal(centerColumns(away).length, 1);
  const back = restoreSplit(away, split);
  assert.equal(centerColumns(back).length, 2, "the split comes back side by side");
  const keys = allTabs(back).map((t) => t.key);
  assert.ok(keys.includes(`agent:${R}`) && keys.includes(`report:${Q}`));
  assert.equal(allTabs(back).filter((t) => t.key === `report:${Q}`).length, 1, "no tab is duplicated");
  const stored = readSavedSplits(JSON.stringify([split, { id: "bad id", panes: [] }]));
  assert.equal(stored.length, 1);
  assert.equal(splitLabel(stored[0]), "Juniper | Launch plan");
  assert.equal(rememberSplit(rememberSplit([], split), { ...split, id: "def456" }).length, 1, "the same split is kept once");
  assert.deepEqual(readSavedSplits("not json"), []);
});

test("titles fill in later", () => {
  let state = openTab(EMPTY_COMPANION, makeTab("quest", Q));
  state = titleTab(state, `quest:${Q}`, "  Ship   the drawer ");
  assert.equal(tabLabel(allTabs(state).find((t) => t.key === `quest:${Q}`)), "Ship the drawer");
  assert.equal(titleTab(state, `quest:${Q}`, ""), state);
});

test("web pages are separate tabs, each on its own browser slot", () => {
  let state = EMPTY_COMPANION;
  const seen = new Set();
  for (let i = 0; i < WEB_SLOTS.length; i++) {
    const tab = newWebTab(state);
    assert.ok(tab);
    assert.equal(seen.has(webSlot(tab)), false);
    seen.add(webSlot(tab));
    state = openTab(state, tab);
  }
  assert.equal(newWebTab(state), null, "slots run out instead of sharing a page");
  const first = allTabs(state).find((t) => t.kind === "web");
  state = closeTab(state, first.key);
  assert.equal(webSlot(newWebTab(state)), webSlot(first), "a closed tab frees its slot");
  assert.equal(makeTab("web", "abcdef123", null, "3"), null, "slots below the classic browser's are refused");
});

test("chats, channels, the terminal and agent browsers are tabs too, and old single shell tabs are dropped", () => {
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeTab("agent", R, "Priya")), makeTab("channel", Q)), makeTab("terminal", null));
  state = openTab(state, makeTab("agentbrowser", R));
  assert.deepEqual(allTabs(state).slice(1).map((t) => tabLabel(t)), ["Priya", "Channel", "Terminal", "Agent browser"]);
  assert.equal(makeTab("terminal", D).key, "terminal", "there is one terminal tab");
  const old = readCompanion(JSON.stringify({ panes: [{ tabs: [] }, { region: "center", tabs: [{ kind: "main" }, { kind: "shell", id: "abcdef123", target: D }] }] }));
  assert.deepEqual(allTabs(old).map((t) => t.key), [MAIN_TAB]);
});

test("pane sizes are kept within sane bounds", () => {
  let state = splitTab(openTab(openTab(EMPTY_COMPANION, makeTab("agent", R)), makeTab("report", Q)), `report:${Q}`, "right");
  state = resizePanes(state, [{ index: 1, w: 3 }, { index: 2, w: 100 }]);
  assert.deepEqual([state.panes[1].w, state.panes[2].w], [3, 8]);
  const loaded = readCompanion(JSON.stringify(state));
  assert.ok(Math.abs(loaded.panes[2].w / loaded.panes[1].w - 8 / 3) < 1e-9, "a reload keeps the proportions");
  assert.ok(Math.abs(loaded.panes[1].w + loaded.panes[2].w - 2) < 1e-9, "the columns fill the width");
});

test("a pane left alone after a resize fills its whole column and row", () => {
  let state = openTab(openTab(EMPTY_COMPANION, makeTab("report", R), 1), makeTab("quest", Q), 1);
  state = placeBeside(state, `quest:${Q}`, "down");
  state = resizePanes(state, [{ index: paneOf(state, `report:${R}`), h: 0.4 }, { index: paneOf(state, `quest:${Q}`), h: 1.6 }]);
  state = closeTab(state, `quest:${Q}`);
  const left = state.panes[paneOf(state, `report:${R}`)];
  assert.equal(left.h, 1);
  assert.equal(left.w, 1);
});

test("saved layouts load safely, and older side and docked tabs come back as splits", () => {
  const oldest = readCompanion(JSON.stringify({ tabs: [{ kind: "report", id: R, title: "Notes" }, { kind: "browser" }, { kind: "evil", id: R }, { kind: "quest", id: "bad" }], active: "browser", open: true }));
  assert.deepEqual(keys(oldest), [[], [MAIN_TAB, `report:${R}`, "browser"]], "an old side pane moves into the middle with the main view");
  assert.equal(oldest.panes[1].active, "browser");
  assert.equal(oldest.open, false);
  const docked = readCompanion(JSON.stringify({ panes: [{ tabs: [], region: "right" }, { tabs: [{ kind: "terminal" }], region: "bottom" }, { tabs: [{ kind: "report", id: R }], region: "left" }, { tabs: [{ kind: "main" }], region: "center" }] }));
  assert.ok(docked.panes.every((p, i) => (i === 0 ? p.tabs.length === 0 : p.region === "center")), "only the middle holds tabs");
  assert.deepEqual(centerColumns(docked).map((col) => col.map((i) => keys(docked)[i])), [[[`report:${R}`]], [["terminal"], [MAIN_TAB]]]);
  const stray = readCompanion(JSON.stringify({ panes: [{ tabs: [], region: "left" }, { tabs: [{ kind: "main" }], region: "left" }] }));
  assert.equal(stray.panes[paneOf(stray, MAIN_TAB)].region, "center", "the main view never loads outside the middle");
  const twice = readCompanion(JSON.stringify({ panes: [{ tabs: [] }, { tabs: [{ kind: "web", id: "abcdef1234", target: "4" }, { kind: "web", id: "abcdef5678", target: "4" }], region: "center" }] }));
  assert.equal(allTabs(twice).filter((t) => t.kind === "web").length, 1, "two tabs never share a browser slot");
  assert.deepEqual(readCompanion("{nope"), EMPTY_COMPANION);
  assert.equal(readCompanion(null), EMPTY_COMPANION);
});

test("patch tabs work in memory but never enter or return from storage", () => {
  const patch = makeTab("patch", R, "Review these changes");
  const state = openTab(openTab(EMPTY_COMPANION, makeTab("report", Q, "Notes"), 1), patch, 1);
  assert.equal(tabLabel(patch), "Review these changes");
  const stored = companionForStorage(state);
  assert.deepEqual(keys(stored)[1], [MAIN_TAB, `report:${Q}`]);
  assert.equal(JSON.stringify(stored).includes(R), false);
  assert.deepEqual(keys(readCompanion(JSON.stringify(state)))[1], [MAIN_TAB, `report:${Q}`]);
});

test("a group keeps a short clean name through a save and a reload", async () => {
  const { EMPTY_COMPANION, renamePane, readCompanion } = await import("./companion.ts");
  const named = renamePane(EMPTY_COMPANION, 1, "  Launch   research  ");
  assert.equal(named.panes[1].name, "Launch research");
  assert.equal(readCompanion(JSON.stringify(named)).panes[1].name, "Launch research");
  assert.equal(renamePane(named, 1, "   ").panes[1].name, null);
  assert.equal(renamePane(named, 9, "x"), named);
});

test("view tabs split across groups and rehome hidden main without leaving empty panes", () => {
  let state = openTab(openTab(EMPTY_COMPANION, makeViewTab("lists")), makeViewTab("pages"));
  assert.equal(centerTabsCount(state), 2);
  state = splitTab(state, "view:pages", "right");
  assert.equal(centerColumns(state).length, 2);
  state = rehomeHiddenMain(closeTab(state, "view:lists"));
  assert.equal(centerColumns(state).length, 1);
  assert.equal(state.panes[1].active, "view:pages");
  assert.equal(makeTab("view", "bogus"), null);
  const loaded = readCompanion(JSON.stringify(companionForStorage(state)));
  assert.equal(paneOf(loaded, "view:pages"), 1);
});

test("thread tabs support channel and agent scopes and persist across storage", () => {
  const chThread = makeThreadTab("channel", R, "42", "#general thread");
  const agThread = makeThreadTab("agent", R, Q, "Nova thread");
  assert.ok(chThread && agThread);
  assert.equal(chThread.key, `thread:channel:${R}:42`);
  assert.equal(agThread.key, `thread:agent:${R}:${Q}`);
  assert.equal(makeThreadTab("channel", "bad", "42"), null);
  assert.equal(makeThreadTab("agent", R, "bad"), null);
  let state = openTab(openTab(EMPTY_COMPANION, chThread, 1), agThread, 1);
  state = placeBeside(state, agThread.key, "down");
  const loaded = readCompanion(JSON.stringify(companionForStorage(state)));
  assert.equal(paneOf(loaded, chThread.key), 1);
  assert.notEqual(paneOf(loaded, agThread.key), 1);
  assert.equal(allTabs(loaded).find((t) => t.key === chThread.key)?.target, `channel:${R}`);
  assert.equal(allTabs(loaded).find((t) => t.key === agThread.key)?.target, `agent:${R}`);
});

test("moveTab reorders tabs forward and backward within the same pane and supports settings", () => {
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeViewTab("lists")), makeViewTab("pages")), makeViewTab("settings"));
  const at = paneOf(state, "view:lists");
  assert.deepEqual(state.panes[at].tabs.map((t) => t.key), ["main", "view:lists", "view:pages", "view:settings"]);
  state = moveTab(state, "view:lists", at, 3);
  assert.deepEqual(state.panes[at].tabs.map((t) => t.key), ["main", "view:pages", "view:lists", "view:settings"]);
  state = moveTab(state, "view:settings", at, 0);
  assert.deepEqual(state.panes[at].tabs.map((t) => t.key), ["view:settings", "main", "view:pages", "view:lists"]);
});

test("dropping a tab on another groups them next to each other", async () => {
  const { groupWith, groupOf } = await import("./companion.ts");
  const a = makeTab("report", "aaaaaaaa", "A");
  const b = makeTab("report", "bbbbbbbb", "B");
  const c = makeTab("report", "cccccccc", "C");
  let state = [a, b, c].reduce((s, t) => openTab(s, t, 1), EMPTY_COMPANION);
  state = groupWith(state, c.key, a.key);
  const center = state.panes[paneOf(state, a.key)];
  assert.deepEqual(center.tabs.map((t) => t.key).filter((k) => k !== MAIN_TAB), [a.key, c.key, b.key]);
  assert.equal(groupOf(state, a.key)?.id, groupOf(state, c.key)?.id);
  assert.equal(groupOf(state, b.key), null);
  assert.equal(center.groups.length, 1);
});

test("groups survive storage and disappear when emptied", async () => {
  const { groupWith, groupOf, ungroupTab, updateGroup } = await import("./companion.ts");
  const a = makeTab("report", "aaaaaaaa", "A");
  const b = makeTab("report", "bbbbbbbb", "B");
  let state = [a, b].reduce((s, t) => openTab(s, t, 1), EMPTY_COMPANION);
  state = groupWith(state, b.key, a.key);
  const id = groupOf(state, a.key).id;
  state = updateGroup(state, id, { name: "Research", color: "coral" });
  const loaded = readCompanion(JSON.stringify(companionForStorage(state)));
  assert.equal(groupOf(loaded, b.key)?.name, "Research");
  assert.equal(groupOf(loaded, b.key)?.color, "coral");
  let gone = ungroupTab(ungroupTab(loaded, a.key), b.key);
  assert.equal(gone.panes.some((p) => p.groups?.length), false);
  gone = closeTab(loaded, a.key);
  assert.equal(groupOf(gone, b.key)?.id, id);
});

test("collapsing a group keeps its active tab selected and hides inactive members", async () => {
  const { groupWith, groupOf, updateGroup } = await import("./companion.ts");
  const a = makeTab("report", "aaaaaaaa", "A");
  const b = makeTab("report", "bbbbbbbb", "B");
  const c = makeTab("report", "cccccccc", "C");
  let state = [a, b, c].reduce((s, t) => openTab(s, t, 1), EMPTY_COMPANION);
  state = groupWith(state, b.key, a.key);
  const at = paneOf(state, a.key);
  state = showTab(state, at, b.key);
  const id = groupOf(state, a.key).id;
  state = updateGroup(state, id, { collapsed: true });
  assert.equal(state.panes[at].active, b.key);
  assert.equal(groupOf(state, a.key).collapsed, true);
  state = showTab(state, at, c.key);
  state = updateGroup(state, id, { collapsed: true });
  assert.equal(state.panes[at].active, c.key);
  state = showTab(state, at, a.key);
  assert.equal(groupOf(state, a.key).collapsed, false);
});

test("a group holding every tab in its pane still collapses and expands", async () => {
  const { groupWith, groupOf, updateGroup } = await import("./companion.ts");
  const a = makeTab("report", "aaaaaaaa", "A");
  const b = makeTab("report", "bbbbbbbb", "B");
  let state = [a, b].reduce((s, t) => openTab(s, t, 1), EMPTY_COMPANION);
  state = groupWith(state, b.key, a.key);
  const at = paneOf(state, a.key);
  state = { ...state, panes: state.panes.map((p, i) => (i === at ? { ...p, tabs: p.tabs.filter((t) => t.key !== MAIN_TAB) } : p)) };
  state = showTab(state, at, b.key);
  const id = groupOf(state, a.key).id;
  state = updateGroup(state, id, { collapsed: true });
  assert.equal(groupOf(state, a.key).collapsed, true);
  assert.equal(state.panes[at].active, b.key);
  state = updateGroup(state, id, { collapsed: false });
  assert.equal(groupOf(state, a.key).collapsed, false);
});

test("moving a grouped tab out of its group drops the group", async () => {
  const { groupWith, groupOf } = await import("./companion.ts");
  const a = makeTab("report", "aaaaaaaa", "A");
  const b = makeTab("report", "bbbbbbbb", "B");
  const c = makeTab("report", "cccccccc", "C");
  let state = [a, b, c].reduce((s, t) => openTab(s, t, 1), EMPTY_COMPANION);
  state = groupWith(state, b.key, a.key);
  const at = paneOf(state, a.key);
  state = moveTab(state, b.key, at, state.panes[at].tabs.length);
  assert.equal(groupOf(state, b.key), null);
  assert.ok(groupOf(state, a.key));
});

test("canvas report tabs keep their workspace hint", () => {
  const tab = makeTab("report", "aaaaaaaa", "Board", "canvas");
  assert.equal(tab.target, "canvas");
  assert.equal(tab.key, "report:aaaaaaaa");
  assert.equal(makeTab("report", "aaaaaaaa", "Doc", "other").target, undefined);
});

test("opening a new tab inserts it directly beside the active tab instead of at the end", () => {
  const a = makeTab("report", R, "A");
  const b = makeTab("quest", Q, "B");
  const c = makeTab("report", S, "C");
  const d = makeTab("report", D, "D");
  let state = openTab(openTab(openTab(EMPTY_COMPANION, a, 1), b, 1), c, 1);
  state = showTab(state, 1, a.key);
  state = openTab(state, d, 1);
  assert.deepEqual(keys(state)[1], [MAIN_TAB, a.key, d.key, b.key, c.key]);
  assert.equal(state.panes[1].active, d.key);
});

test("opening a new tab while active inside a group places it right after that group without joining it", async () => {
  const { groupWith, groupOf } = await import("./companion.ts");
  const a = makeTab("report", "aaaaaaaa", "A");
  const b = makeTab("report", "bbbbbbbb", "B");
  const c = makeTab("report", "cccccccc", "C");
  const d = makeTab("report", "dddddddd", "D");
  let state = [a, b, c].reduce((s, t) => openTab(s, t, 1), EMPTY_COMPANION);
  state = groupWith(state, b.key, a.key);
  const at = paneOf(state, a.key);
  state = showTab(state, at, a.key);
  state = openTab(state, d, at);
  assert.deepEqual(
    state.panes[at].tabs.map((t) => t.key).filter((k) => k !== MAIN_TAB),
    [a.key, b.key, d.key, c.key],
  );
  assert.equal(groupOf(state, d.key), null);
  assert.equal(groupOf(state, a.key)?.id, groupOf(state, b.key)?.id);
});

test("placing a companion source into a pane without a position opens it beside the active tab and focuses existing tabs in place", () => {
  const a = makeTab("report", R, "A");
  const b = makeTab("quest", Q, "B");
  const c = makeTab("report", S, "C");
  let state = openTab(openTab(EMPTY_COMPANION, a, 1), b, 1);
  state = showTab(state, 1, a.key);
  const placed = moveTab(stageCompanionTab(state, c), c.key, 1);
  assert.deepEqual(keys(placed)[1], [MAIN_TAB, a.key, c.key, b.key]);
  assert.equal(placed.panes[1].active, c.key);

  const focused = moveTab(stageCompanionTab(placed, a), a.key, 1);
  assert.deepEqual(keys(focused)[1], [MAIN_TAB, a.key, c.key, b.key]);
  assert.equal(focused.panes[1].active, a.key);
});

test("opening beside into an existing right column inserts beside that column's active tab", () => {
  const left = makeTab("agent", R, "Priya");
  const first = makeTab("report", Q, "First");
  const second = makeTab("report", S, "Second");
  const third = makeTab("report", D, "Third");
  let state = openTab(EMPTY_COMPANION, left, 1);
  state = openBeside(state, first, "right", 1);
  const rightPane = paneOf(state, first.key);
  state = openTab(state, second, rightPane);
  state = showTab(state, rightPane, first.key);
  state = focusPane(state, paneOf(state, left.key));
  state = openBeside(state, third, "right", paneOf(state, left.key));
  assert.deepEqual(keys(state)[paneOf(state, first.key)], [first.key, third.key, second.key]);
  assert.equal(activeKey(state), third.key);
});
