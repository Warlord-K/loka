import type { PersistentSummary, ReasoningAttempt, ReasoningLedgerResponse, ReasoningPatch } from "./world";

const MAX_DEADLINE_SECS = 24 * 60 * 60;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function reasoningRemainingSeconds(
  deadlineAt: string | null,
  pausedRemainingSecs: number | null,
  nowMs = Date.now(),
): number {
  if (pausedRemainingSecs !== null) return Math.max(0, pausedRemainingSecs);
  if (!deadlineAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(deadlineAt) - nowMs) / 1000));
}

export function formatReasoningCountdown(
  deadlineAt: string | null,
  pausedRemainingSecs: number | null,
  nowMs = Date.now(),
): string {
  if (pausedRemainingSecs !== null) return "Paused on wait";
  const remaining = reasoningRemainingSeconds(deadlineAt, pausedRemainingSecs, nowMs);
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const seconds = remaining % 60;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)} remaining`;
}

export function persistentSummaryText(summary: PersistentSummary, nowMs = Date.now()): string {
  return `Attempt ${summary.attempt_num} · ${formatReasoningCountdown(summary.deadline_at, summary.paused_remaining_secs, nowMs)} · ${summary.checks_passed}/${summary.checks_total} checks`;
}

export function applyOptimisticReasoningPatch(
  ledger: ReasoningLedgerResponse,
  patch: ReasoningPatch,
  nowMs = Date.now(),
): ReasoningLedgerResponse {
  const next = {
    ...ledger,
    persistent_mode: patch.extend_minutes ? true : ledger.persistent_mode,
    state: {
      ...ledger.state,
      ...(patch.hypothesis !== undefined ? { hypothesis: patch.hypothesis?.trim() ?? "" } : {}),
      ...(patch.pinned_guidance !== undefined ? { pinned_guidance: patch.pinned_guidance?.trim() ?? "" } : {}),
      ...(patch.dead_ends !== undefined ? { dead_ends: patch.dead_ends ?? [] } : {}),
      ...(patch.open_questions !== undefined ? { open_questions: patch.open_questions ?? [] } : {}),
      ...(patch.constraints_status !== undefined ? { constraints_status: patch.constraints_status ?? [] } : {}),
      ...(patch.next_plan !== undefined ? { next_plan: patch.next_plan?.trim() ?? "" } : {}),
      revision: ledger.state.revision + 1,
    },
  };
  if (!patch.extend_minutes) return next;
  const added = patch.extend_minutes * 60;
  if (ledger.state.paused_remaining_secs !== null) {
    return {
      ...next,
      state: {
        ...next.state,
        deadline_at: null,
        paused_remaining_secs: Math.min(MAX_DEADLINE_SECS, ledger.state.paused_remaining_secs + added),
      },
    };
  }
  const currentDeadline = ledger.state.deadline_at ? Date.parse(ledger.state.deadline_at) : nowMs;
  const base = Math.max(nowMs, currentDeadline);
  return {
    ...next,
    state: {
      ...next.state,
      deadline_at: new Date(Math.min(nowMs + MAX_DEADLINE_SECS * 1000, base + added * 1000)).toISOString(),
      paused_remaining_secs: null,
    },
  };
}

export function rollbackOptimisticReasoning(
  current: ReasoningLedgerResponse | undefined,
  optimistic: ReasoningLedgerResponse | undefined,
  previous: ReasoningLedgerResponse | undefined,
): ReasoningLedgerResponse | undefined {
  return current === optimistic ? previous : current;
}

export function persistentSummaryFromLedger(
  ledger: ReasoningLedgerResponse,
  previous?: PersistentSummary | null,
): PersistentSummary {
  const constraints = ledger.state.constraints_status;
  const latest = ledger.attempts.at(-1);
  return {
    attempt_num: latest?.attempt_num ?? previous?.attempt_num ?? 0,
    deadline_at: ledger.state.deadline_at,
    paused_remaining_secs: ledger.state.paused_remaining_secs,
    best_score: ledger.state.best_score,
    best_git_sha: ledger.state.best_git_sha,
    checks_passed: constraints.filter((check) => check.status === "pass").length,
    checks_total: constraints.length,
    active_cli: ledger.state.updated_by_cli ?? latest?.cli ?? previous?.active_cli ?? null,
    active_model: ledger.state.updated_by_model ?? latest?.model ?? previous?.active_model ?? null,
    best_train_score: ledger.state.best_train_score ?? previous?.best_train_score ?? null,
    best_test_score: ledger.state.best_test_score ?? previous?.best_test_score ?? null,
    noise_band: ledger.state.noise_band ?? previous?.noise_band ?? null,
    quality_floor: ledger.state.quality_floor ?? previous?.quality_floor ?? null,
    eval_verdict: ledger.state.latest_eval_verdict ?? previous?.eval_verdict ?? null,
  };
}

export type EvalVerdictTone = "ok" | "muted" | "warn" | "danger";

export function formatEvalMetric(value: number | null | undefined): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Number.isInteger(value) ? String(value) : Number(value.toFixed(3)).toString();
}

export function evalVerdictMeta(verdict: string | null | undefined): { label: string; tone: EvalVerdictTone } | null {
  switch (verdict) {
    case "improved":
      return { label: "Improved", tone: "ok" };
    case "within_noise":
      return { label: "Within noise", tone: "muted" };
    case "overfit":
      return { label: "Overfit", tone: "warn" };
    case "below_floor":
      return { label: "Below floor", tone: "danger" };
    default:
      return null;
  }
}

export function hasEvalGuardMetrics(
  source:
    | {
        best_train_score?: number | null;
        best_test_score?: number | null;
        noise_band?: number | null;
        quality_floor?: number | null;
        latest_eval_verdict?: string | null;
        eval_verdict?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!source) return false;
  const verdict = source.latest_eval_verdict ?? source.eval_verdict;
  return (
    source.best_test_score != null ||
    source.best_train_score != null ||
    source.noise_band != null ||
    source.quality_floor != null ||
    Boolean(verdict)
  );
}

export interface AttemptCheckpointNode {
  attempt: ReasoningAttempt;
  isBest: boolean;
  isHead: boolean;
  hasFailure: boolean;
  faded: boolean;
  handoff: boolean;
  passedChecks: number;
  totalChecks: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export function classifyAttemptCheckpoints(
  attempts: readonly ReasoningAttempt[],
  bestAttemptId: string | null,
  bestGitSha: string | null,
  bestScore: number | null,
): AttemptCheckpointNode[] {
  const bestIdx = attempts.findIndex((a) => bestAttemptId !== null && a.id === bestAttemptId);
  const fallbackBestIdx =
    bestIdx >= 0 || !bestGitSha
      ? bestIdx
      : attempts.map((a) => a.git_sha).lastIndexOf(bestGitSha);

  return attempts.map((attempt, idx) => {
    const checks = attempt.checks_summary ?? [];
    const passedChecks = checks.filter((c) => c.status === "pass").length;
    const hasFailure = checks.some((c) => c.status !== "pass");
    const isBest = idx === fallbackBestIdx;
    const isHead = idx === attempts.length - 1;
    const prev = idx > 0 ? attempts[idx - 1] : null;
    const handoff = Boolean(prev && (prev.cli !== attempt.cli || prev.model !== attempt.model));
    const lowerThanBest = bestScore !== null && attempt.score !== null && attempt.score < bestScore;
    const evalReverted = attempt.eval_verdict === "within_noise" || attempt.eval_verdict === "overfit" || attempt.eval_verdict === "below_floor";
    const faded = !isBest && !isHead && (hasFailure || lowerThanBest || evalReverted);
    return {
      attempt,
      isBest,
      isHead,
      hasFailure,
      faded,
      handoff,
      passedChecks,
      totalChecks: checks.length,
      hasPrev: idx > 0,
      hasNext: idx + 1 < attempts.length,
    };
  });
}
