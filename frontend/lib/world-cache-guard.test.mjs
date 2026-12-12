import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  applyLiveEvent,
  getLiveRun,
  markRunCompleted,
  resetLiveStore,
  settleCompletedRun,
  settleCompletedRunsByIds,
} from "./live-stream.ts";
import { qk } from "./query-keys.ts";
import {
  appendUniqueDelta,
  createSseWatermarkStore,
  createTombstoneStore,
  failOptimisticSend,
  guardedResourceRead,
  markOptimisticSendConfirmed,
  matchRetryConfirmedMessage,
  nextClientMutationId,
  reconcileOptimisticSends,
  removeOptimisticSend,
  worldScopeTag,
} from "./world-cache-guard.ts";

test("viewer/org/generation scope keys partition reads across identity and access changes", () => {
  const scopeA = worldScopeTag("user-a:org-1:write", 1);
  const scopeB = worldScopeTag("user-b:org-1:write", 2);
  const scopeAReturn = worldScopeTag("user-a:org-1:write", 3);

  assert.notEqual(scopeA, scopeB);
  assert.notEqual(scopeA, scopeAReturn);
  assert.deepEqual(qk.agents(), ["world", "agents"]);

  const scopedA = qk.scoped(scopeA);
  const scopedB = qk.scoped(scopeB);
  assert.notDeepEqual(scopedA.needsInput(), scopedB.needsInput());
  assert.notDeepEqual(scopedA.agentMessages("a1", "use", "latest"), scopedA.agentMessages("a1", "manage", "latest"));
  assert.notDeepEqual(
    scopedA.agentMessages("a1", "use", "latest"),
    scopedA.agentMessages("a1", "use", { around: "msg-42" }),
  );
  assert.deepEqual(scopedA.questRoom("t1"), ["world", "scoped", scopeA, "quest", "t1", "room"]);
  assert.deepEqual(scopedA.reportDetail("r1"), ["world", "scoped", scopeA, "report", "r1", "detail"]);
});

test("stale-GET watermark and SSE patch replay prevent old GET from overwriting newer SSE state", () => {
  const guard = createSseWatermarkStore("user-a:org-1", 1);
  const ticket = guard.beginRead("agents");

  guard.recordAgentStatusPatch(10, "agent-1", "thinking", "Running tests");
  guard.recordAgentJobPatch(11, "agent-1", "run-1", { activity: "Running cargo test", status: "running" });

  assert.equal(guard.canCommit(ticket), true);

  const staleSnapshot = [
    {
      id: "agent-1",
      status: "idle",
      status_detail: null,
      jobs: [{ run_id: "run-1", status: "queued", activity: null, waiting: null }],
    },
    {
      id: "agent-2",
      status: "idle",
      status_detail: null,
      jobs: [],
    },
  ];

  const reconciled = guard.reconcileAgents(ticket, staleSnapshot);
  assert.equal(reconciled.commit, true);
  assert.equal(reconciled.data[0].status, "thinking");
  assert.equal(reconciled.data[0].status_detail, "Running tests");
  assert.equal(reconciled.data[0].jobs[0].activity, "Running cargo test");
  assert.equal(reconciled.data[0].jobs[0].status, "running");
  assert.equal(reconciled.data[1].status, "idle");
  assert.equal(reconciled.unmatchedJobPatch, false);

  const staleTicket = guard.beginRead("agents");
  guard.invalidateAll();
  assert.equal(guard.canCommit(staleTicket), false);
  assert.equal(guard.reconcileAgents(staleTicket, staleSnapshot).commit, false);

  const freshTicket = guard.beginRead("needs-input");
  guard.recordEvent(25, ["needs-input"]);
  assert.equal(guard.hasNewerEvent(freshTicket), true);

  const nextTicket = guard.beginRead("needs-input");
  assert.equal(guard.canCommit(nextTicket), true);
  const crossScopeTicket = guard.beginRead("needs-input");
  guard.resetScope("user-b:org-2", 2);
  assert.equal(guard.canCommit(crossScopeTicket), false);
  assert.equal(guard.canCommit(nextTicket), false);
});

test("guardedResourceRead retries once on mid-flight SSE watermark, falls back to fresher cache, and aborts on scope change", async () => {
  const guard = createSseWatermarkStore("user-a:org-1", 1);
  let calls = 0;
  const res = await guardedResourceRead(guard, "needs-input", async () => {
    calls += 1;
    if (calls === 1) {
      guard.recordEvent(5, ["needs-input"]);
      return ["stale"];
    }
    return ["fresh"];
  });
  assert.equal(calls, 2);
  assert.deepEqual(res, ["fresh"]);

  let staleNotified = false;
  const fallbackRes = await guardedResourceRead(
    guard,
    "needs-input",
    async () => {
      guard.recordEvent(guard.currentSeq() + 1, ["needs-input"]);
      return ["stale-again"];
    },
    {
      fallback: () => ["sse-patched"],
      onStillStale: () => {
        staleNotified = true;
      },
    },
  );
  assert.deepEqual(fallbackRes, ["sse-patched"]);
  assert.equal(staleNotified, true);

  await assert.rejects(
    () =>
      guardedResourceRead(guard, "needs-input", async () => {
        guard.resetScope("user-b:org-2", 2);
        return ["old-scope"];
      }),
    (err) => err instanceof Error && err.name === "AbortError",
  );
});
test("dismissal tombstones block late GET resurrection, isolate rollback per opId, and clear on reopen", () => {
  let now = 1_000;
  const store = createTombstoneStore();

  const anchors = [
    { id: "m1", agent_id: "a1", input_tag: "review" },
    { id: "m2", agent_id: "a1", input_tag: "question" },
    { id: "m3", agent_id: "a2", input_tag: "review" },
  ];

  store.add(["m1"], "op-1", now, 10_000);
  store.add(["m2"], "op-2", now, 10_000);

  const filtered = store.filterAnchors(anchors, now);
  assert.deepEqual(
    filtered.map((a) => a.id),
    ["m3"],
  );

  store.rollback("op-1");
  assert.deepEqual(
    store.filterAnchors(anchors, now).map((a) => a.id),
    ["m1", "m3"],
  );

  store.acknowledge("op-2", now, 5_000);
  assert.equal(store.isDismissed({ id: "m2" }, now), true);
  store.removeIds(["m2"]);
  assert.equal(store.isDismissed({ id: "m2" }, now), false);

  store.addScopeClear({ agentId: "a1", tag: "review" }, "op-3", now, 10_000);
  assert.deepEqual(
    store.filterAnchors(anchors, now).map((a) => a.id),
    ["m2", "m3"],
  );

  now += 15_000;
  assert.deepEqual(
    store.filterAnchors(anchors, now).map((a) => a.id),
    ["m1", "m2", "m3"],
  );
});

test("optimistic send reconciliation handles duplicate bodies, mention-prefixed confirmed IDs, non-echoing sends, and timeout expiry", () => {
  const id1 = nextClientMutationId("msg");
  const id2 = nextClientMutationId("msg");
  assert.notEqual(id1, id2);

  const nowMs = Date.parse("2026-12-12T10:00:05Z");
  let pending = [
    { clientId: id1, targetKey: "room-1", body: "ship it", createdAt: "2026-12-12T10:00:00Z", status: "sending", knownIds: new Set(["srv-0"]) },
    { clientId: id2, targetKey: "room-1", body: "ship it", createdAt: "2026-12-12T10:00:01Z", status: "sending", knownIds: new Set(["srv-0"]) },
  ];

  const preExisting = [{ id: "srv-0", body: "ship it", created_at: "2026-12-12T09:59:59Z", author_kind: "user" }];
  assert.equal(reconcileOptimisticSends(pending, preExisting, { nowMs }).length, 2);

  pending = markOptimisticSendConfirmed(pending, id1, "srv-1", nowMs - 2_000);
  const afterFirst = reconcileOptimisticSends(
    pending,
    [{ id: "srv-1", body: "@abhi ship it", created_at: "2026-12-12T10:00:00Z", author_kind: "user" }],
    { nowMs },
  );
  assert.equal(afterFirst.length, 1);
  assert.equal(afterFirst[0].clientId, id2);

  const retryHit = matchRetryConfirmedMessage(
    afterFirst[0],
    [
      { id: "srv-0", body: "ship it", created_at: "2026-12-12T09:59:59Z", author_kind: "user" },
      { id: "srv-2", body: "ship it", created_at: "2026-12-12T10:00:02Z", author_kind: "user" },
    ],
    new Set(["srv-1"]),
  );
  assert.equal(retryHit?.id, "srv-2");

  const askNull = markOptimisticSendConfirmed(
    [{ clientId: "q-ask", targetKey: "room-1", body: "check logs", createdAt: "2026-12-12T10:00:02Z", status: "sending" }],
    "q-ask",
    null,
    nowMs - 500,
  );
  assert.equal(reconcileOptimisticSends(askNull, [], { nowMs }).length, 0);

  const toMain = markOptimisticSendConfirmed(
    [{ clientId: "q-main", targetKey: "room-1", body: "follow up", createdAt: "2026-12-12T10:00:02Z", status: "sending" }],
    "q-main",
    "main-msg-1",
    nowMs - 500,
  );
  assert.equal(reconcileOptimisticSends(toMain, [], { refreshStartedAt: nowMs - 1_000, nowMs }).length, 1);
  assert.equal(reconcileOptimisticSends(toMain, [], { refreshStartedAt: nowMs - 100, nowMs }).length, 0);

  const expired = reconcileOptimisticSends(afterFirst, [], { nowMs: nowMs + 20_000 });
  assert.equal(expired.length, 0);

  const afterFail = failOptimisticSend(afterFirst, id2, "Network offline");
  assert.equal(afterFail[0].status, "failed");
  assert.equal(afterFail[0].reason, "Network offline");

  const afterDiscard = removeOptimisticSend(afterFail, id2);
  assert.equal(afterDiscard.length, 0);
});

test("per-runId draft handoff settles only matching persisted runId and preserves unrelated completed runs", () => {
  resetLiveStore();
  applyLiveEvent({
    seq: 0,
    type: "run.live",
    agent_id: "agent-1",
    run_id: "run-a",
    task_id: null,
    payload: { kind: "text", delta: "First reply", block_id: 0, seq: 1, chat: true, chat_surface: "main" },
    created_at: "2026-12-12T10:00:00Z",
  });
  applyLiveEvent({
    seq: 0,
    type: "run.live",
    agent_id: "agent-1",
    run_id: "run-b",
    task_id: null,
    payload: { kind: "text", delta: "Second reply", block_id: 0, seq: 1, chat: true, chat_surface: "main" },
    created_at: "2026-12-12T10:00:01Z",
  });

  markRunCompleted("run-a", 1_000);
  markRunCompleted("run-b", 1_001);
  assert.equal(settleCompletedRun("run-a", { agentId: "agent-1" }), true);
  assert.equal(getLiveRun("run-a"), null);
  assert.ok(getLiveRun("run-b"));

  assert.equal(settleCompletedRunsByIds(["run-unknown", "run-b"], { agentId: "agent-1" }), 1);
  assert.equal(getLiveRun("run-b"), null);
  resetLiveStore();
});

test("appendUniqueDelta preserves array identity on empty or duplicate-only deltas", () => {
  const initial = [{ id: 1 }, { id: 2 }];
  assert.equal(appendUniqueDelta(initial, [], (item) => item.id), initial);
  assert.equal(appendUniqueDelta(initial, [{ id: 1 }, { id: 2 }], (item) => item.id), initial);

  const appended = appendUniqueDelta(initial, [{ id: 2 }, { id: 3 }], (item) => item.id);
  assert.notEqual(appended, initial);
  assert.deepEqual(appended, [{ id: 1 }, { id: 2 }, { id: 3 }]);
});

test("PR 1 60fps guardrails and PR 2 production wiring remain intact across migrated views", () => {
  const providers = readFileSync(new URL("../app/providers.tsx", import.meta.url), "utf8");
  assert.match(providers, /refetchOnWindowFocus:\s*false/);

  const worldQueries = readFileSync(new URL("./world-queries.ts", import.meta.url), "utf8");
  assert.match(worldQueries, /guardedResourceRead\(/);
  assert.match(worldQueries, /invalidateResource\(/);

  const useWorldData = readFileSync(new URL("../components/world/shell/use-world-data.ts", import.meta.url), "utf8");
  assert.match(useWorldData, /worldCacheGuard\.reconcileAgents\(/);
  assert.match(useWorldData, /initWorldScope\(/);

  const agentDialog = readFileSync(new URL("../components/world/shell/agent-dialog.tsx", import.meta.url), "utf8");
  assert.match(agentDialog, /<div ref=\{endRef\} \/>/);
  assert.match(agentDialog, /settleCompletedRunsByIds/);
  assert.doesNotMatch(agentDialog, /\bsettleCompletedRuns\(/);

  const agentComposer = readFileSync(new URL("../components/world/shell/agent-composer.tsx", import.meta.url), "utf8");
  assert.match(agentComposer, /matchRetryConfirmedMessage\(/);

  const chat = readFileSync(new URL("../components/world/chat.tsx", import.meta.url), "utf8");
  assert.match(chat, /matchRetryConfirmedMessage\(/);
  assert.match(chat, /reconcileOptimisticSends\(/);
  assert.match(chat, /failOptimisticSend\(/);
  assert.match(chat, /removeOptimisticSend\(/);

  const questRoom = readFileSync(new URL("../components/world/quest-room.tsx", import.meta.url), "utf8");
  assert.match(questRoom, /seedQuestRoomCache/);
  assert.match(questRoom, /appendUniqueDelta/);
  assert.match(questRoom, /markOptimisticSendConfirmed\(/);
  assert.match(questRoom, /reconcileOptimisticSends\(/);
  assert.match(questRoom, /new AbortController\(\)/);
  assert.doesNotMatch(questRoom, /inFlightEvents/);
});
