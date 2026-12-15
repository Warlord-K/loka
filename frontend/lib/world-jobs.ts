export interface JobLike {
  run_id: string;
  session_id?: string | null;
  task_id: string | null;
  kind: string;
  title: string | null;
  activity: string | null;
  status?: "queued" | "running";
  waiting?: "disk" | null;
  started_at: string;
}

export type DedupedJob<T extends JobLike> = T & {
  queued_runs: number;
};

function jobKey(job: JobLike): string {
  if (job.task_id) return `task:${job.task_id}`;
  if (job.session_id) return `session:${job.session_id}`;
  return `run:${job.run_id}`;
}

function isRunning(job: JobLike): boolean {
  return job.status !== "queued";
}

function kindRank(kind: string): number {
  if (kind === "task") return 0;
  if (kind === "publish") return 1;
  if (kind === "review") return 2;
  if (kind === "followup") return 3;
  return 4;
}

function prefer(a: JobLike, b: JobLike): boolean {
  const aRun = isRunning(a);
  const bRun = isRunning(b);
  if (aRun !== bRun) return aRun;
  const aRank = kindRank(a.kind);
  const bRank = kindRank(b.kind);
  if (aRank !== bRank) return aRank < bRank;
  return Date.parse(a.started_at) <= Date.parse(b.started_at);
}

function earliest(a: string, b: string): string {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta)) return b;
  if (Number.isNaN(tb)) return a;
  return ta <= tb ? a : b;
}

export const INTERNAL_CHECK_JOB_KINDS: Record<string, true> = {
  script: true,
  check: true,
};

export function dedupeAgentJobs<T extends JobLike>(jobs: readonly T[] | null | undefined): DedupedJob<T>[] {
  if (!jobs?.length) return [];
  const byKey = new Map<string, { primary: T; queuedCount: number }>();
  const order: string[] = [];
  for (const job of jobs) {
    if (INTERNAL_CHECK_JOB_KINDS[job.kind]) continue;
    const key = jobKey(job);
    const existing = byKey.get(key);
    const queued = !isRunning(job);
    if (!existing) {
      byKey.set(key, { primary: job, queuedCount: queued ? 1 : 0 });
      order.push(key);
      continue;
    }
    const nextPrimary = prefer(existing.primary, job) ? existing.primary : job;
    const other = nextPrimary === existing.primary ? job : existing.primary;
    existing.primary = {
      ...nextPrimary,
      title: nextPrimary.title ?? other.title,
      activity: nextPrimary.activity ?? other.activity,
      session_id: nextPrimary.session_id ?? other.session_id,
      waiting: isRunning(nextPrimary) ? null : nextPrimary.waiting ?? other.waiting ?? null,
      started_at: earliest(existing.primary.started_at, job.started_at),
    };
    if (queued) existing.queuedCount += 1;
  }
  const deduped = order.map((key) => {
    const entry = byKey.get(key)!;
    const queued_runs = isRunning(entry.primary) ? entry.queuedCount : Math.max(0, entry.queuedCount - 1);
    return { ...entry.primary, queued_runs };
  });
  return deduped.sort((a, b) => {
    const aRun = isRunning(a);
    const bRun = isRunning(b);
    if (aRun !== bRun) return aRun ? -1 : 1;
    return 0;
  });
}
