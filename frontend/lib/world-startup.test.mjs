import assert from "node:assert/strict";
import test from "node:test";
import {
  canCommitAgentRead,
  hasUnmatchedJobPatch,
  mergeLiveAgentSnapshot,
  nextWorldScopeIdentity,
  shouldRefreshAgentsForEvent,
  startWorldSnapshot,
} from "./world-startup.ts";

test("startup data begins only for a verified organization and settles failures", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, options) => {
    calls.push([path, options]);
    if (path.endsWith("/items")) return { ok: false, status: 503 };
    return { ok: true, json: async () => [{ id: "agent" }] };
  };
  try {
    assert.equal(startWorldSnapshot(null), null);
    assert.equal(startWorldSnapshot({ id: "user", org: null }), null);
    assert.equal(startWorldSnapshot({ id: "user", org: { id: "org" }, email_unverified: true }), null);
    assert.equal(calls.length, 0);
    const snapshot = startWorldSnapshot({ id: "user", org: { id: "org" } });
    assert.equal(snapshot?.scope, "user:org");
    assert.deepEqual(await snapshot?.agents, [{ id: "agent" }]);
    assert.equal(await snapshot?.items, null);
    assert.deepEqual(calls, [
      ["/api/world/agents", { cache: "no-store" }],
      ["/api/world/items", { cache: "no-store" }],
    ]);
  } finally {
    globalThis.fetch = original;
  }
});

test("live status and run patches win over an older snapshot only for touched agents", () => {
  const fresh = [
    { id: "one", status: "idle", status_detail: null, jobs: [{ run_id: "run", activity: "old", status: "queued", waiting: null }] },
    { id: "two", status: "thinking", status_detail: "fresh", jobs: [] },
  ];
  const merged = mergeLiveAgentSnapshot(fresh, {
    status: new Map([["one", { status: "thinking", status_detail: "live" }]]),
    jobs: new Map([["one:run", { activity: "live", status: "running", waiting: "disk" }]]),
  });
  assert.deepEqual(merged[0], {
    id: "one",
    status: "thinking",
    status_detail: "live",
    jobs: [{ run_id: "run", activity: "live", status: "running", waiting: "disk" }],
  });
  assert.deepEqual(merged[1], fresh[1]);
  assert.equal(merged[1], fresh[1]);
});

test("a late response is rejected after an A to B to A scope change", () => {
  const initial = { scope: null, generation: 0 };
  const firstA = nextWorldScopeIdentity(initial, "user:a");
  const b = nextWorldScopeIdentity(firstA, "user:b");
  const secondA = nextWorldScopeIdentity(b, "user:a");
  assert.equal(firstA.scope, secondA.scope);
  assert.notEqual(firstA, secondA);
  assert.equal(firstA === secondA, false);
  assert.equal(secondA.generation, 3);
});

test("agent refresh events cover every active quest lifecycle transition", () => {
  for (const type of [
    "task.started",
    "run.started",
    "run.completed",
    "run.failed",
    "run.timed_out",
    "run.cancelled",
    "run.retrying",
    "run.steered",
    "review.started",
    "review.finished",
    "quest.waiting",
    "quest.wait_resumed",
    "quest.wait_cancelled",
    "task.plan_ready",
    "task.plan_approved",
    "task.plan_redirected",
    "task.review_feedback",
    "task.ci_failed",
    "task.finished",
  ]) {
    assert.equal(shouldRefreshAgentsForEvent(type), true, type);
  }
  assert.equal(shouldRefreshAgentsForEvent("message.created"), false);
  assert.equal(shouldRefreshAgentsForEvent("agent.seen"), false);
});

test("older or invalidated snapshot reads never overwrite newer committed agent jobs", () => {
  assert.equal(canCommitAgentRead({ seq: 2, invalidated: false }, 1), true);
  assert.equal(canCommitAgentRead({ seq: 2, invalidated: false }, 2), true);
  assert.equal(canCommitAgentRead({ seq: 1, invalidated: false }, 2), false);
  assert.equal(canCommitAgentRead({ seq: 3, invalidated: true }, 2), false);
});

test("unmatched live run patches trigger a follow-up refresh instead of dropping new runs", () => {
  const patches = {
    status: new Map(),
    jobs: new Map([["a1:run-new", { activity: "Running tests", status: "running" }]]),
  };
  assert.equal(
    hasUnmatchedJobPatch([{ id: "a1", jobs: [{ run_id: "run-old", activity: "Old", status: "running" }] }], patches),
    true,
  );
  assert.equal(
    hasUnmatchedJobPatch([{ id: "a1", jobs: [{ run_id: "run-new", activity: "Old", status: "queued" }] }], patches),
    false,
  );
});
