import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_COMPANION,
  allTabs,
  centerColumns,
  closeTab,
  collapsePanes,
  cycleTab,
  focusPane,
  makeTab,
  makeViewTab,
  openBeside,
  openChatSplit,
  openTab,
  paneOf,
  splitTab,
} from "./companion.ts";
import { addViewTab, closeViewTab, readViewTabs } from "./view-tabs.ts";
import { channelSide, resolveQuoteTarget, sideQuoteTarget, sideTarget } from "./side-target.ts";
import {
  applyLiveEvent,
  getLiveChatDraft,
  getLiveRun,
  markRunCompleted,
  resetLiveStore,
  settleCompletedRuns,
  stableMessageKey,
  wasRunStreamed,
} from "./live-stream.ts";
 import { createAgentMessageCache, latestMessageCreatedAt, mergeMessageDelta } from "./agent-chat.ts";
 import { notSent, sendFailure } from "./send-failure.ts";
 import { paletteScore } from "./palette-search.ts";
import { mergeReportCandidates, navigationForeground, reportCollection } from "./exact-world-navigation.ts";

const REPORT_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const AGENT_ID = "11111111-2222-4333-8444-555555555555";
const CHANNEL_ID = "22222222-3333-4444-8555-666666666666";

test("tab, split, and side-panel routing reducers maintain pane focus and collapse invariants", () => {
  const reportTab = makeTab("report", REPORT_ID, "Phase 0 Blueprint");
  const agentTab = makeTab("agent", AGENT_ID, "Abhi");
  const questsView = makeViewTab("quests");
  assert.ok(reportTab && agentTab);

  let state = openTab(EMPTY_COMPANION, reportTab, 1);
  assert.equal(paneOf(state, reportTab.key), 1);

  state = openBeside(state, questsView, "right", 1);
  assert.equal(centerColumns(state).length, 2);
  assert.ok(paneOf(state, questsView.key) >= 0);

  state = openChatSplit(state, agentTab, "right", 1);
  assert.ok(paneOf(state, agentTab.key) >= 0);
  const splitBefore = state.panes.length;

  const extraView = makeViewTab("pages");
  state = openTab(state, extraView, 1);
  state = splitTab(state, extraView.key, "right");
  assert.ok(state.panes.length >= splitBefore);

  const focused = focusPane(state, 1);
  assert.equal(focused.focus, 1);
  const cycled = cycleTab(focused, 1);
  assert.equal(cycled.focus, 1);

  const extraIndices = state.panes.map((_, i) => i).filter((i) => i > 1);
  const collapsed = collapsePanes(state, extraIndices, 1);
  assert.equal(centerColumns(collapsed).length, 1);
  assert.equal(allTabs(collapsed).length, allTabs(state).length);

  const afterClose = closeTab(collapsed, reportTab.key);
  assert.equal(paneOf(afterClose, reportTab.key), -1);

  const tabs = addViewTab(addViewTab(["chat"], "quests"), "pages");
  assert.deepEqual(tabs, ["chat", "quests", "pages"]);
  assert.deepEqual(closeViewTab(tabs, "quests", "quests"), { tabs: ["chat", "pages"], next: "pages" });
  assert.deepEqual(readViewTabs(JSON.stringify(["chat", "quests", "chat", "invalid"])), ["chat", "quests"]);

   assert.deepEqual(sideTarget(channelSide(CHANNEL_ID)), { kind: "channel", id: CHANNEL_ID });
   assert.equal(sideQuoteTarget(channelSide(CHANNEL_ID), AGENT_ID), `channel:${CHANNEL_ID}`);
   const resolved = resolveQuoteTarget({
     companionHost: true,
     companion: state,
     wide: true,
     lastChatTabKey: null,
     chatViewTarget: null,
     openDialogAgentId: null,
     sideTarget: channelSide(CHANNEL_ID),
     mainAgentId: AGENT_ID,
   });
   assert.equal(resolved?.quoteTarget, `agent:${AGENT_ID}`);
 });
test("SSE live-stream delta reconciliation deduplicates seq, strips control blocks, and settles cleanly", () => {
  resetLiveStore();
  const runId = "run-live-1";
  const baseEvent = {
    seq: 1,
    type: "run.live",
    agent_id: AGENT_ID,
    session_id: "sess-1",
    run_id: runId,
    task_id: null,
    created_at: "2026-12-11T00:00:00Z",
  };

  applyLiveEvent({
    ...baseEvent,
    payload: { kind: "thinking", block_id: 0, seq: 1, delta: "Checking logs", done: true, chat: true, run_kind: "turn" },
  });
  applyLiveEvent({
    ...baseEvent,
    payload: { kind: "text", block_id: 1, seq: 1, delta: "Hello ", done: false, chat: true, run_kind: "turn" },
  });
  applyLiveEvent({
    ...baseEvent,
    payload: { kind: "text", block_id: 1, seq: 1, delta: "DUPLICATE ", done: false, chat: true, run_kind: "turn" },
  });
  applyLiveEvent({
    ...baseEvent,
    payload: { kind: "text", block_id: 1, seq: 2, delta: "world\n<!-- actions\n[]\nactions -->", done: true, chat: true, run_kind: "turn" },
  });

  assert.equal(wasRunStreamed(runId), true);
  const draft = getLiveChatDraft(AGENT_ID, { surface: "main", persistedRunIds: new Set() });
  assert.ok(draft);
  assert.equal(draft.text, "Hello world");
  assert.equal(draft.thinking?.text, "Checking logs");
  assert.equal(draft.streaming, false);

  const suppressed = getLiveChatDraft(AGENT_ID, { surface: "main", persistedRunIds: new Set([runId]) });
  assert.equal(suppressed, null);

  markRunCompleted(runId);
  assert.ok(getLiveRun(runId)?.completedAt);
  settleCompletedRuns(AGENT_ID, { surface: "main" });
  assert.equal(getLiveRun(runId), null);

  const seenRuns = new Set();
  assert.equal(stableMessageKey({ id: "m1", author_kind: "agent", run_id: runId }, seenRuns), `run:${runId}`);
  assert.equal(stableMessageKey({ id: "m2", author_kind: "agent", run_id: runId }, seenRuns), "m2");
  resetLiveStore();
});

test("optimistic message send reconciliation and rollback preserve ordering and classify failures", () => {
  const m1 = { id: "m-1", agent_id: AGENT_ID, author_kind: "user", body: "first", created_at: "2026-12-11T00:00:01Z" };
  const optimistic = { id: "temp-1", agent_id: AGENT_ID, author_kind: "user", body: "second", created_at: "2026-12-11T00:00:02Z" };
  const confirmed = { id: "m-2", agent_id: AGENT_ID, author_kind: "user", body: "second", created_at: "2026-12-11T00:00:02Z" };

  const afterOptimistic = mergeMessageDelta([m1], [optimistic]);
  assert.deepEqual(afterOptimistic.map((m) => m.id), ["m-1", "temp-1"]);
  assert.equal(latestMessageCreatedAt(afterOptimistic), "2026-12-11T00:00:02Z");

  const unchanged = mergeMessageDelta(afterOptimistic, [{ ...optimistic }]);
  assert.equal(unchanged, afterOptimistic);

  const rolledBack = afterOptimistic.filter((m) => m.id !== optimistic.id);
  assert.deepEqual(rolledBack.map((m) => m.id), ["m-1"]);

   const reconciled = mergeMessageDelta(rolledBack, [confirmed]);
   assert.deepEqual(reconciled.map((m) => m.id), ["m-1", "m-2"]);

   const cache = createAgentMessageCache({ maxAgents: 2, maxMessages: 1 });
   cache.set("a1", [m1, confirmed]);
   assert.deepEqual(cache.get("a1")?.map((m) => m.id), ["m-2"]);

   assert.equal(sendFailure(new Error("503 Service Unavailable")).retry, true);
   assert.equal(sendFailure(new Error("403 Forbidden")).retry, false);
   const full = sendFailure(new Error("500 no space left on device"));
   assert.equal(full.retry, false);
   assert.match(notSent(full), /out of disk space/i);
 });

 test("Cmd+K palette search typo tolerance and exact-world navigation foreground policies stay intact", () => {
   assert.ok(paletteScore("region:home", "hmoe", ["home"]) > 0, "transposition typo must match home");
   assert.ok(paletteScore("view:workspaces", "wrkspce", ["workspaces"]) > 0, "multi-char typo must match workspaces");
   assert.ok(paletteScore("cmd:verify", "verify", ["Run verify.sh"]) > paletteScore("cmd:other", "verify", ["unrelated item"]));
   assert.equal(paletteScore("region:home", "zzzz", ["home", "quests"]), 0);
  assert.equal(reportCollection({ kind: "canvas" }), "workspaces");
  assert.equal(navigationForeground("report").panel, "reports");
  assert.equal(navigationForeground("report").overlay, true);
  assert.equal(navigationForeground("region").leaveInterior, true);
  assert.equal(navigationForeground("team").board, "teams");
  assert.equal(navigationForeground("quest").panel, "history");

  const merged = mergeReportCandidates([{ id: "r1", v: 1 }], [{ id: "r1", v: 2 }, { id: "r2", v: 1 }]);
  assert.deepEqual(merged, [{ id: "r1", v: 2 }, { id: "r2", v: 1 }]);
  assert.ok(paletteScore("catalog:sentry", "snetry", ["Sentry", "sentry", "error logs", "monitoring"]) > 0, "catalog search tolerates transposition typos");
  assert.ok(paletteScore("catalog:figma", "fimga", ["Figma", "figma", "design files"]) > 0, "catalog search matches Figma with typo");
  assert.ok(paletteScore("catalog:linear", "lnear", ["Linear", "linear", "issues"]) > 0, "catalog search matches Linear with typo");
  assert.equal(paletteScore("catalog:sentry", "zzzz", ["Sentry", "sentry", "error logs"]), 0);
});
