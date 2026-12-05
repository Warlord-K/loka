import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  CHAT_TAB,
  EMPTY_COMPANION,
  FULL_VIEW_LABEL,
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
  companionForStorage,
  cycleTab,
  dockTab,
  fullViewOf,
  makeTab,
  makeThreadTab,
  makeViewTab,
  moveTab,
  newShellTab,
  newWebTab,
  openFullView,
  openSideChatFullView,
  openTab,
  paneOf,
  readCompanion,
  regionPanes,
  rehomeHiddenMain,
  resizePanes,
  shellIds,
  stageCompanionTab,
  stageChatTab,
  showMain,
  showTab,
  sideChatView,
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
const side = (state) => showTab(state, 0, CHAT_TAB);

test("a fresh layout has the side chat on the right and the main view as the only middle tab", () => {
  assert.deepEqual(keys(EMPTY_COMPANION), [[], [MAIN_TAB]]);
  assert.deepEqual(EMPTY_COMPANION.panes.map((p) => p.region), ["right", "center"]);
  assert.equal(tabShown(EMPTY_COMPANION, MAIN_TAB), true);
  assert.equal(closeTab(EMPTY_COMPANION, MAIN_TAB), EMPTY_COMPANION, "the main tab never closes");
  assert.equal(dockTab(EMPTY_COMPANION, MAIN_TAB, "left"), EMPTY_COMPANION, "the main tab stays in the middle");
});

test("opening a tab focuses it and never duplicates it", () => {
  let state = openTab(side(EMPTY_COMPANION), makeTab("report", R, "Launch notes"));
  state = openTab(state, makeTab("quest", Q));
  state = openTab(state, makeTab("report", R));
  assert.deepEqual(keys(state)[0], [`report:${R}`, `quest:${Q}`]);
  assert.equal(state.panes[0].active, `report:${R}`);
  assert.equal(state.open, true);
  assert.equal(allTabs(state)[0].title, "Launch notes", "a reopen keeps the known title");
});

test("an implicit chat stages without focus changes, eviction, or duplicate metadata", () => {
  const agent = makeTab("agent", R, "Priya");
  const staged = stageChatTab(EMPTY_COMPANION, agent);
  assert.notEqual(staged, EMPTY_COMPANION);
  assert.deepEqual(keys(EMPTY_COMPANION), [[], [MAIN_TAB]]);
  assert.deepEqual(keys(staged), [[agent.key], [MAIN_TAB]]);
  assert.equal(staged.panes[0].active, CHAT_TAB);
  assert.equal(staged.focus, EMPTY_COMPANION.focus);
  assert.equal(staged.open, EMPTY_COMPANION.open);
  const moved = moveTab(staged, agent.key, paneOf(staged, MAIN_TAB));
  assert.equal(paneOf(moved, agent.key), paneOf(moved, MAIN_TAB));
  assert.equal(allTabs(moved).filter((tab) => tab.key === agent.key).length, 1);

  const existing = openTab(EMPTY_COMPANION, makeTab("agent", R, "Known title"), 1);
  assert.equal(stageChatTab(existing, makeTab("agent", R, "Side title")), existing);
  assert.equal(allTabs(existing).find((tab) => tab.key === agent.key).title, "Known title");

  let full = EMPTY_COMPANION;
  for (let i = 0; i < MAX_TABS - 1; i++) full = openTab(full, makeTab("report", `cccccccc-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`), 1);
  assert.equal(allTabs(full).length, MAX_TABS);
  assert.equal(stageChatTab(full, makeTab("channel", Q, "General")), null);
  assert.equal(stageChatTab(EMPTY_COMPANION, makeTab("report", Q)), null);
});

test("a companion source places without eviction and moves an existing entity", () => {
  const report = makeTab("report", R, "Launch notes");
  const right = moveTab(stageCompanionTab(EMPTY_COMPANION, report), report.key, 0);
  assert.equal(paneOf(right, report.key), 0);
  assert.equal(right.panes[0].active, report.key);
  const placed = moveTab(stageCompanionTab(EMPTY_COMPANION, report), report.key, paneOf(EMPTY_COMPANION, MAIN_TAB));
  assert.equal(paneOf(placed, report.key), paneOf(placed, MAIN_TAB));
  assert.equal(placed.panes[paneOf(placed, report.key)].active, report.key);

  const moved = moveTab(stageCompanionTab(placed, makeTab("report", R, "Changed title")), report.key, 0);
  assert.equal(paneOf(moved, report.key), 0);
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
  let state = side(EMPTY_COMPANION);
  for (let i = 0; i < MAX_TABS + 3; i++) state = openTab(state, makeTab("report", `cccccccc-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`), 0);
  assert.equal(allTabs(state).length, MAX_TABS);
  assert.ok(allTabs(state).some((t) => t.key === MAIN_TAB));
});

test("closing the active tab moves to its neighbour, then back to the chat", () => {
  let state = openTab(openTab(side(EMPTY_COMPANION), makeTab("report", R)), makeTab("quest", Q));
  state = closeTab(showTab(state, 0, `report:${R}`), `report:${R}`);
  assert.equal(state.panes[0].active, `quest:${Q}`);
  state = closeTab(state, `quest:${Q}`);
  assert.deepEqual(keys(state), [[], [MAIN_TAB]]);
  assert.equal(state.panes[0].active, CHAT_TAB);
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

test("the pane cap holds across the middle and the docks", () => {
  let state = side(EMPTY_COMPANION);
  for (let i = 0; i < 12; i++) state = openTab(state, makeTab("report", `dddddddd-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`), 1);
  for (let i = 0; i < 12; i++) state = splitTab(state, `report:dddddddd-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, i % 2 ? "down" : "right");
  assert.equal(state.panes.length, MAX_PANES);
});

test("tabs dock to the left, right, bottom or the middle and keep their area", () => {
  let state = openTab(openTab(openTab(side(EMPTY_COMPANION), makeTab("report", R)), makeTab("quest", Q)), makeTab("terminal", null));
  state = dockTab(state, "terminal", "bottom");
  assert.deepEqual(state.panes.map((p) => p.region), ["right", "center", "bottom"]);
  assert.equal(activeKey(state), "terminal");
  state = dockTab(state, `quest:${Q}`, "bottom");
  assert.deepEqual(keys(state)[2], ["terminal", `quest:${Q}`]);
  state = dockTab(state, `report:${R}`, "left");
  assert.deepEqual(regionPanes(state, "left"), [3]);
  state = dockTab(state, "terminal", "center");
  assert.deepEqual(keys(state)[1], [MAIN_TAB, "terminal"]);
  assert.equal(state.panes[1].active, "terminal");
  state = dockTab(state, `report:${R}`, "right");
  assert.deepEqual(regionPanes(state, "left"), [], "an emptied area disappears");
});

test("tab cycling wraps through the chat and the tabs of the focused pane", () => {
  let state = showTab(openTab(openTab(side(EMPTY_COMPANION), makeTab("report", R)), makeTab("quest", Q)), 0, CHAT_TAB);
  state = cycleTab(state, 1);
  assert.equal(state.panes[0].active, `report:${R}`);
  state = cycleTab(cycleTab(state, 1), 1);
  assert.equal(state.panes[0].active, CHAT_TAB);
  assert.equal(cycleTab(state, -1).panes[0].active, `quest:${Q}`);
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

test("chats, channels, single shells and agent browsers are tabs too, and shells keep their device", () => {
  const shell = newShellTab(D);
  assert.equal(shell.target, D);
  assert.notEqual(newShellTab(D).key, shell.key);
  assert.equal(makeTab("shell", "abcdef123", "x", "not-a-device"), null);
  let state = openTab(openTab(openTab(EMPTY_COMPANION, makeTab("agent", R, "Priya")), makeTab("channel", Q)), shell);
  state = openTab(state, makeTab("agentbrowser", R));
  assert.deepEqual(allTabs(state).slice(1).map((t) => tabLabel(t)), ["Priya", "Channel", "Terminal", "Agent browser"]);
  assert.deepEqual(shellIds(state), [shell.id]);
  const loaded = readCompanion(JSON.stringify(companionForStorage(state)));
  assert.equal(allTabs(loaded).find((t) => t.kind === "shell").target, D);
});

test("pane sizes are kept within sane bounds", () => {
  let state = splitTab(openTab(openTab(EMPTY_COMPANION, makeTab("agent", R)), makeTab("report", Q)), `report:${Q}`, "right");
  state = resizePanes(state, [{ index: 1, w: 3 }, { index: 2, w: 100 }]);
  assert.deepEqual([state.panes[1].w, state.panes[2].w], [3, 8]);
  const loaded = readCompanion(JSON.stringify(state));
  assert.deepEqual([loaded.panes[1].w, loaded.panes[2].w], [3, 8]);
});

test("saved layouts load safely, including older shapes", () => {
  const oldest = readCompanion(JSON.stringify({ tabs: [{ kind: "report", id: R, title: "Notes" }, { kind: "browser" }, { kind: "evil", id: R }, { kind: "quest", id: "bad" }], active: "browser", open: true }));
  assert.deepEqual(keys(oldest), [[`report:${R}`, "browser"], [MAIN_TAB]], "an old layout gains the main view in the middle");
  assert.equal(oldest.panes[0].active, "browser");
  const docked = readCompanion(JSON.stringify({ panes: [{ tabs: [], region: "left" }, { tabs: [{ kind: "terminal" }], region: "bottom" }, { tabs: [{ kind: "main" }], region: "left" }], open: true }));
  assert.deepEqual(docked.panes.map((p) => p.region), ["right", "bottom", "center"], "the main view never loads outside the middle");
  const twice = readCompanion(JSON.stringify({ panes: [{ tabs: [] }, { tabs: [{ kind: "web", id: "abcdef1234", target: "4" }, { kind: "web", id: "abcdef5678", target: "4" }], region: "center" }] }));
  assert.equal(allTabs(twice).filter((t) => t.kind === "web").length, 1, "two tabs never share a browser slot");
  assert.deepEqual(readCompanion("{nope"), EMPTY_COMPANION);
  assert.equal(readCompanion(null), EMPTY_COMPANION);
});

test("patch tabs work in memory but never enter or return from storage", () => {
  const patch = makeTab("patch", R, "Review these changes");
  const state = openTab(openTab(side(EMPTY_COMPANION), makeTab("report", Q, "Notes")), patch);
  assert.equal(tabLabel(patch), "Review these changes");
  const stored = companionForStorage(state);
  assert.deepEqual(keys(stored)[0], [`report:${Q}`]);
  assert.equal(JSON.stringify(stored).includes(R), false);
  assert.deepEqual(keys(readCompanion(JSON.stringify(state)))[0], [`report:${Q}`]);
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
  let state = openTab(openTab(EMPTY_COMPANION, chThread, 0), agThread, 0);
  state = dockTab(state, agThread.key, "bottom");
  const loaded = readCompanion(JSON.stringify(companionForStorage(state)));
  assert.equal(paneOf(loaded, chThread.key), 0);
  assert.equal(allTabs(loaded).find((t) => t.key === chThread.key)?.target, `channel:${R}`);
  assert.equal(allTabs(loaded).find((t) => t.key === agThread.key)?.target, `agent:${R}`);
});

test("promoteToCenter expands docked tabs to full screen when center closes", async () => {
  const { promoteToCenter } = await import("./companion.ts");
  let state = openTab(openTab(EMPTY_COMPANION, makeViewTab("lists")), makeViewTab("pages"));
  state = dockTab(state, "view:lists", "left");
  state = closeTab(state, "view:pages");
  const promotedLeft = promoteToCenter(state);
  assert.equal(centerTabsCount(promotedLeft), 1);
  assert.equal(promotedLeft.panes[promotedLeft.focus]?.active, "view:lists");
  assert.equal(promotedLeft.panes.find((p) => p.tabs.some((t) => t.key === "view:lists"))?.region, "center");

  let rightDock = openTab(openTab(EMPTY_COMPANION, makeViewTab("lists")), makeViewTab("pages"));
  rightDock = dockTab(rightDock, "view:lists", "right");
  rightDock = { ...closeTab(rightDock, "view:pages"), open: true };
  const promotedRight = promoteToCenter(rightDock);
  assert.equal(centerTabsCount(promotedRight), 1);
  assert.equal(promotedRight.open, false);
  assert.equal(promotedRight.panes[promotedRight.focus]?.active, "view:lists");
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

function fullViewRecorder() {
  const calls = [];
  return {
    calls,
    effects: {
      closeTab: (key) => calls.push(["close", key]),
      moveToCenter: (key) => calls.push(["center", key]),
      hideSideChat: () => calls.push(["hide_chat"]),
      open: (view) => calls.push(["open", view.kind, view.id]),
    },
  };
}

test("pages, quests, agents and channels in a side pane open their own full view and leave the pane", () => {
  for (const [kind, id] of [["report", R], ["quest", Q], ["agent", S], ["channel", D]]) {
    const tab = makeTab(kind, id, "Title");
    assert.deepEqual(fullViewOf(tab), { kind, id });
    const { calls, effects } = fullViewRecorder();
    assert.equal(openFullView(tab, effects), true);
    assert.deepEqual(calls, [["close", tab.key], ["open", kind, id]]);
  }
});

test("every other side pane tab moves into the main view as it is", () => {
  const tabs = [makeTab("terminal", null), makeTab("browser", null), makeViewTab("pages"), newWebTab(EMPTY_COMPANION, "Docs"), newShellTab(R)];
  for (const tab of tabs) {
    assert.ok(tab);
    assert.deepEqual(fullViewOf(tab), { kind: "center", key: tab.key });
    const { calls, effects } = fullViewRecorder();
    assert.equal(openFullView(tab, effects), true);
    assert.deepEqual(calls, [["center", tab.key]]);
  }
});

test("the main tab and an empty pane have no full view", () => {
  for (const tab of [null, undefined, allTabs(EMPTY_COMPANION).find((t) => t.key === MAIN_TAB)]) {
    const { calls, effects } = fullViewRecorder();
    assert.equal(fullViewOf(tab), null);
    assert.equal(openFullView(tab, effects), false);
    assert.deepEqual(calls, []);
  }
});

test("the side chat opens its agent or channel in the main view and hides the side chat", () => {
  assert.deepEqual(sideChatView(S, null), { kind: "agent", id: S });
  assert.deepEqual(sideChatView(S, D), { kind: "channel", id: D });
  assert.equal(sideChatView(null, null), null);
  const { calls, effects } = fullViewRecorder();
  assert.equal(openSideChatFullView(sideChatView(S, null), effects), true);
  assert.deepEqual(calls, [["hide_chat"], ["open", "agent", S]]);
  const none = fullViewRecorder();
  assert.equal(openSideChatFullView(null, none.effects), false);
  assert.deepEqual(none.calls, []);
});

test("every side pane header shows the full view button next to its close button", () => {
  const game = readFileSync(new URL("../components/world/world-game.tsx", import.meta.url), "utf8");
  const header = game.slice(game.indexOf("const renderPane = "), game.indexOf('aria-label="Hide the side pane" title="Hide the side pane"'));
  assert.match(header, /\(current === CHAT_TAB \? chatHere && sideChatView\(sideAgent\?\.id, sideChannel\?\.id\) : fullViewOf\(shownTab\)\) && \(\s*<button type="button" onClick=\{\(\) => \(current === CHAT_TAB \? openSideChatFullView\(sideChatView\(sideAgent\?\.id, sideChannel\?\.id\), fullViewEffects\) : openFullView\(shownTab, fullViewEffects\)\)\} aria-label=\{FULL_VIEW_LABEL\} title=\{FULL_VIEW_LABEL\}/);
  assert.match(game, /open: \(view\) => \{\s*if \(view\.kind === "report"\) openReport\(view\.id, null, true\);\s*else if \(view\.kind === "agent"\) openAgent\(view\.id\);\s*else void navigate\(\{ kind: view\.kind, id: view\.id \}\);/);
  assert.equal(FULL_VIEW_LABEL, "Open in the main view");
});
