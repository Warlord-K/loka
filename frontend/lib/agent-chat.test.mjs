import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgentMessageCache, createAgentProgressStore, createRetainedCache, latestMessageCreatedAt, mergeMessageDelta } from "./agent-chat.ts";

const message = (id, created_at, body = id) => ({ id, created_at, body });

test("agent progress only wakes subscribers for that agent", () => {
  const store = createAgentProgressStore();
  let alpha = 0;
  let beta = 0;
  const stopAlpha = store.subscribe("alpha", () => alpha++);
  store.subscribe("beta", () => beta++);

  store.set("alpha", "Reading");
  store.set("alpha", "Reading");
  store.set("beta", "Writing");
  store.clear("alpha");
  stopAlpha();
  store.set("alpha", "Done");

  assert.equal(alpha, 2);
  assert.equal(beta, 1);
  assert.equal(store.get("alpha"), "Done");
  assert.equal(store.get("beta"), "Writing");
});

test("agent progress records bounded step trails with completion timestamps", () => {
  const store = createAgentProgressStore();
  assert.deepEqual(store.getSteps("alpha"), []);

  store.set("alpha", "Reading live-thinking.tsx", 1000);
  store.set("alpha", "Reading live-thinking.tsx", 1500);
  store.set("alpha", "Running tests", 3200);
  store.set("alpha", "Drafting reply", 5400);

  const steps = store.getSteps("alpha");
  assert.equal(steps.length, 3);
  assert.equal(steps[0].text, "Reading live-thinking.tsx");
  assert.equal(steps[0].startedAt, 1000);
  assert.equal(steps[0].finishedAt, 3200);
  assert.equal(steps[1].text, "Running tests");
  assert.equal(steps[1].finishedAt, 5400);
  assert.equal(steps[2].text, "Drafting reply");
  assert.equal(steps[2].finishedAt, null);

  for (let i = 0; i < 30; i += 1) {
    store.set("alpha", `Step ${i}`, 6000 + i * 100);
  }
  assert.equal(store.getSteps("alpha").length, 24);
  assert.equal(store.getSteps("alpha").at(-1).text, "Step 29");

  store.clear("alpha");
  assert.equal(store.get("alpha"), null);
  assert.deepEqual(store.getSteps("alpha"), []);
});

test("message deltas retain history, replace edits, and sort ties", () => {
  const first = message("a", "2026-01-01T00:00:00.000Z", "old");
  const second = message("b", "2026-01-01T00:01:00.000Z");
  const current = [first, second];
  const next = mergeMessageDelta(current, [message("c", second.created_at), message("a", first.created_at, "edited")]);

  assert.deepEqual(next.map(({ id, body }) => ({ id, body })), [
    { id: "a", body: "edited" },
    { id: "b", body: "b" },
    { id: "c", body: "c" },
  ]);
  assert.equal(next[1], second);
  assert.equal(mergeMessageDelta(next, []), next);
  assert.equal(latestMessageCreatedAt(next), second.created_at);
});

test("message cache keeps the latest rows and evicts the least recently used agent", () => {
  const cache = createAgentMessageCache({ maxAgents: 2, maxBytes: 100_000, maxMessages: 2 });
  cache.set("alpha", [message("a1", "1"), message("a2", "2"), message("a3", "3")]);
  cache.set("beta", [message("b1", "1")]);

  assert.deepEqual(cache.get("alpha").map(({ id }) => id), ["a2", "a3"]);
  cache.set("gamma", [message("g1", "1")]);

  assert.equal(cache.get("beta"), undefined);
  assert.equal(cache.get("alpha")[1].id, "a3");
  assert.equal(cache.get("gamma")[0].id, "g1");
});

test("message cache evicts agents to stay within its retained byte budget", () => {
  const cache = createAgentMessageCache({ maxAgents: 8, maxBytes: 1_500 });
  cache.set("alpha", [message("a", "1", "a".repeat(400))]);
  cache.set("beta", [message("b", "1", "b".repeat(400))]);

  assert.equal(cache.get("alpha"), undefined);
  assert.equal(cache.get("beta")[0].id, "b");
});

test("message cache drops an oversized replacement instead of retaining stale rows", () => {
  const cache = createAgentMessageCache({ maxAgents: 8, maxBytes: 2_000 });
  cache.set("alpha", [message("small", "1")]);
  cache.set("alpha", [message("large", "2", "x".repeat(2_000))]);

  assert.equal(cache.get("alpha"), undefined);
});

test("retained cache keeps full values within its limits and releases deleted entries", () => {
  const cache = createRetainedCache(2, 2_000);
  const full = { messages: [message("old", "1"), message("new", "2")] };
  cache.set("alpha", full);
  cache.set("beta", { messages: [message("beta", "1")] });

  assert.equal(cache.get("alpha"), full);
  cache.set("gamma", { messages: [message("gamma", "1")] });
  assert.equal(cache.get("beta"), undefined);
  cache.delete("alpha");
  assert.equal(cache.get("alpha"), undefined);
});

test("retained cache drops an oversized replacement", () => {
  const cache = createRetainedCache(8, 1_000);
  cache.set("alpha", { body: "small" });
  cache.set("alpha", { body: "x".repeat(1_000) });

  assert.equal(cache.get("alpha"), undefined);
});
