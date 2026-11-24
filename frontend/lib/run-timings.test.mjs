import { test } from "node:test";
import assert from "node:assert/strict";
import { toolTimingAxis, toolTimingSpans } from "./run-timings.ts";

const event = (id, tool, startedAtMs, durationMs) => ({
  kind: "tool_timing",
  tool,
  body: JSON.stringify({ id, startedAtMs, durationMs }),
});

test("tool timings parse, sort and deduplicate outbox retries", () => {
  const spans = toolTimingSpans([
    event("b", "Search", 1400, 200),
    event("a", "Read", 1100, 500),
    event("a", "Read", 1100, 500),
  ]);
  assert.deepEqual(spans.map((span) => [span.id, span.name, span.startedAtMs, span.durationMs]), [
    ["a", "Read", 1100, 500],
    ["b", "Search", 1400, 200],
  ]);
});

test("malformed and impossible historical timings are ignored", () => {
  assert.deepEqual(toolTimingSpans([
    { kind: "tool_timing", tool: "Read", body: "{" },
    event("negative", "Read", 1000, -1),
    event("fraction", "Read", 1000.5, 20),
    event("", "Read", 1000, 20),
    event("nameless", "", 1000, 20),
    { kind: "tool", tool: "Read", body: JSON.stringify({ id: "legacy", startedAtMs: 1000, durationMs: 20 }) },
  ]), []);
});

test("tool bars share a valid run axis and fall back when clocks disagree", () => {
  const run = { createdMs: 800, startedMs: 1000, finishedMs: 2000 };
  const overlapping = toolTimingSpans([event("read", "Read", 1100, 500), event("search", "Search", 1400, 200)]);
  assert.deepEqual(toolTimingAxis(overlapping, run), { startMs: 800, endMs: 2000, sharesRun: true });
  assert.deepEqual(toolTimingAxis([event("skew", "Read", 2400, 100)].flatMap((item) => toolTimingSpans([item])), run), { startMs: 2400, endMs: 2500, sharesRun: false });
  assert.deepEqual(toolTimingAxis(overlapping), { startMs: 1100, endMs: 1600, sharesRun: false });
});
