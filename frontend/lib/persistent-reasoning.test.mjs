import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { questChanged } from "./quest-status.ts";
import {
  applyOptimisticReasoningPatch,
  classifyAttemptCheckpoints,
  evalVerdictMeta,
  formatEvalMetric,
  formatReasoningCountdown,
  hasEvalGuardMetrics,
  persistentSummaryFromLedger,
  persistentSummaryText,
  rollbackOptimisticReasoning,
} from "./persistent-reasoning.ts";
import { defaultEffortsFor, effortLabel, effortOptionsFor, effortsForModel } from "./effort.ts";

const now = Date.parse("2026-12-12T12:00:00.000Z");
const ledger = {
  persistent_mode: true,
  verify_command: "npm test",
  persistent_config: {},
  state: {
    task_id: "task-1",
    session_id: "session-1",
    revision: 3,
    deadline_at: "2026-12-12T14:03:04.000Z",
    paused_remaining_secs: null,
    best_attempt_id: "attempt-1",
    best_score: 0.8,
    best_git_sha: "abc123",
    hypothesis: "Original",
    pinned_guidance: "Keep it lean",
    open_questions: [],
    dead_ends: ["Old path"],
    constraints_status: [
      { name: "Types", status: "pass" },
      { name: "Tests", status: "pending" },
    ],
    next_plan: "Run tests",
    updated_by_cli: "codex",
    updated_by_model: "gpt-6",
    updated_at: "2026-12-12T11:59:00.000Z",
  },
  attempts: [
    {
      id: "attempt-1",
      task_id: "task-1",
      session_id: "session-1",
      run_id: "run-1",
      attempt_num: 2,
      cli: "codex",
      model: "gpt-6",
      hypothesis: "Original",
      approach: "First pass",
      outcome: "Partial",
      score: 0.8,
      checks_summary: [],
      git_sha: "abc123",
      key_learning: "Keep going",
      cost_usd: 1,
      duration_secs: 120,
      created_at: "2026-12-12T11:58:00.000Z",
    },
  ],
};

test("persistent countdown formats active and paused deadlines", () => {
  assert.equal(formatReasoningCountdown(ledger.state.deadline_at, null, now), "02:03:04 remaining");
  assert.equal(formatReasoningCountdown(null, 90, now), "Paused on wait");
  assert.equal(formatReasoningCountdown("2026-12-12T11:00:00.000Z", null, now), "00:00:00 remaining");
});

test("optimistic reasoning patches update immediately and roll back only their own state", () => {
  const client = new QueryClient();
  const key = ["reasoning", "task-1"];
  client.setQueryData(key, ledger);
  const optimistic = applyOptimisticReasoningPatch(
    ledger,
    { hypothesis: "  Better path  ", dead_ends: ["Old path", "Second path"], extend_minutes: 120 },
    now,
  );
  assert.equal(optimistic.state.hypothesis, "Better path");
  assert.deepEqual(optimistic.state.dead_ends, ["Old path", "Second path"]);
  assert.equal(optimistic.state.deadline_at, "2026-12-12T16:03:04.000Z");
  assert.equal(optimistic.state.revision, 4);
  const cachedOptimistic = client.setQueryData(key, optimistic);
  assert.equal(rollbackOptimisticReasoning(client.getQueryData(key), cachedOptimistic, ledger), ledger);

  const newer = { ...optimistic, state: { ...optimistic.state, revision: 5 } };
  assert.equal(rollbackOptimisticReasoning(newer, optimistic, ledger), newer);
});

test("persistent summaries reflect the current ledger without another fetch", () => {
  const summary = persistentSummaryFromLedger(ledger);
  assert.deepEqual(summary, {
    attempt_num: 2,
    deadline_at: "2026-12-12T14:03:04.000Z",
    paused_remaining_secs: null,
    best_score: 0.8,
    best_git_sha: "abc123",
    checks_passed: 1,
    checks_total: 2,
    active_cli: "codex",
    active_model: "gpt-6",
    best_train_score: null,
    best_test_score: null,
    noise_band: null,
    quality_floor: null,
    eval_verdict: null,
  });
  assert.equal(persistentSummaryText(summary, now), "Attempt 2 · 02:03:04 remaining · 1/2 checks");
  assert.equal(questChanged({ type: "reasoning.updated" }), true);
  assert.equal(questChanged({ type: "deadline.updated" }), true);
});

test("classifyAttemptCheckpoints marks best, head, handoffs, and faded superseded attempts", () => {
  const attempts = [
    { ...ledger.attempts[0], id: "a1", attempt_num: 1, cli: "claude", model: "sonnet", score: 0.4, checks_summary: [{ name: "Tests", status: "fail" }], git_sha: "111" },
    { ...ledger.attempts[0], id: "a2", attempt_num: 2, cli: "claude", model: "sonnet", score: 0.9, checks_summary: [{ name: "Tests", status: "pass" }], git_sha: "222" },
    { ...ledger.attempts[0], id: "a3", attempt_num: 3, cli: "codex", model: "gpt-6", score: 0.85, checks_summary: [{ name: "Tests", status: "pass" }], git_sha: "333" },
  ];
  const nodes = classifyAttemptCheckpoints(attempts, "a2", "222", 0.9);
  assert.equal(nodes.length, 3);
  assert.equal(nodes[0].faded, true);
  assert.equal(nodes[0].hasFailure, true);
  assert.equal(nodes[0].hasPrev, false);
  assert.equal(nodes[1].isBest, true);
  assert.equal(nodes[1].faded, false);
  assert.equal(nodes[2].isHead, true);
  assert.equal(nodes[2].handoff, true);
  assert.equal(nodes[2].hasNext, false);
});

test("effortsForModel uses runner-reported model levels and falls back cleanly", () => {
  const backends = {
    claude: {
      models: ["opus", "haiku", "sonnet"],
      default_model: "sonnet",
      efforts: { opus: ["low", "medium", "high"], haiku: [] },
    },
    codex: {
      models: ["gpt-5.4"],
      default_model: "gpt-5.4",
      efforts: { "gpt-5.4": ["low", "xhigh"] },
    },
    omp: {
      models: ["google-vertex/gemini-4-neon", "fal/plain"],
      default_model: "google-vertex/gemini-4-neon",
      efforts: { "fal/plain": [] },
    },
  };
  assert.deepEqual(effortsForModel("claude", "opus", backends), ["low", "medium", "high"]);
  assert.deepEqual(effortsForModel("claude", "haiku", backends), []);
  assert.deepEqual(effortsForModel("claude", "sonnet", backends), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(effortsForModel("codex", "gpt-5.4", backends), ["low", "xhigh"]);
  assert.deepEqual(effortsForModel("omp", "fal/plain", backends), []);
  assert.deepEqual(effortsForModel("omp", "google-vertex/gemini-4-neon", backends), ["low", "medium", "high"]);
  assert.deepEqual(effortsForModel("omp", "google-vertex/gemini-3-flash", backends), ["minimal", "low", "medium", "high"]);
  assert.deepEqual(effortsForModel("cursor", "auto", backends), []);
  assert.deepEqual(effortsForModel("opencode", "x/y", backends), []);
  assert.deepEqual(defaultEffortsFor("cursor", "auto"), []);
  assert.equal(effortLabel("xhigh"), "Extra high");
  assert.equal(effortLabel(null), "Default");
  assert.deepEqual(effortOptionsFor(["max", "low", "bogus"]).map((o) => o.value), ["low", "max"]);
});

test("eval guard helpers format metrics, classify verdicts, and fade reverted rounds", () => {
  assert.equal(formatEvalMetric(0.86), "0.86");
  assert.equal(formatEvalMetric(0.8654), "0.865");
  assert.equal(formatEvalMetric(420), "420");
  assert.equal(formatEvalMetric(null), null);
  assert.deepEqual(evalVerdictMeta("improved"), { label: "Improved", tone: "ok" });
  assert.deepEqual(evalVerdictMeta("within_noise"), { label: "Within noise", tone: "muted" });
  assert.deepEqual(evalVerdictMeta("overfit"), { label: "Overfit", tone: "warn" });
  assert.deepEqual(evalVerdictMeta("below_floor"), { label: "Below floor", tone: "danger" });
  assert.equal(evalVerdictMeta(null), null);
  assert.equal(hasEvalGuardMetrics(ledger.state), false);
  assert.equal(hasEvalGuardMetrics({ ...ledger.state, best_test_score: 0.86 }), true);

  const evalAttempts = [
    { ...ledger.attempts[0], id: "e1", attempt_num: 1, score: 0.8, train_score: 0.82, test_score: 0.8, eval_verdict: "improved", git_sha: "aaa" },
    { ...ledger.attempts[0], id: "e2", attempt_num: 2, score: 0.8, train_score: 0.92, test_score: 0.8, eval_verdict: "overfit", git_sha: "bbb" },
    { ...ledger.attempts[0], id: "e3", attempt_num: 3, score: 0.85, train_score: 0.87, test_score: 0.85, eval_verdict: "improved", git_sha: "ccc" },
  ];
  const nodes = classifyAttemptCheckpoints(evalAttempts, "e3", "ccc", 0.85);
  assert.equal(nodes[1].faded, true);
  assert.equal(nodes[2].isBest, true);
  assert.equal(nodes[2].faded, false);
});
