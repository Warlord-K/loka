import assert from "node:assert/strict";
import test from "node:test";
import { mergeLiveAgentSnapshot, nextWorldScopeIdentity, startWorldSnapshot } from "./world-startup.ts";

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
