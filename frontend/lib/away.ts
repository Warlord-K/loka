export const AWAY_AFTER_MS = 6 * 60 * 60 * 1000;
export const LAST_SEEN_PREFIX = "world.lastSeen.";

export type AwayQuest = { id: string; title: string; status: string; pr_url: string | null; agent_id: string | null; updated_at: string | null };
export type AwayRoutine = { agent_id: string; name: string; runs: number; heartbeat: boolean };
export type AwayReport = { id: string; title: string; kind: string; author_agent_id: string | null };
export type AwayMessages = { agent_id: string; messages: number };
export type AwaySummary = { since: string | null; quests: AwayQuest[]; routines: AwayRoutine[]; reports: AwayReport[]; messages: AwayMessages[] };
export type SuggestedTodo = { id: string; text: string; action: string };

export function awaySince(lastSeen: number | null, now: number): number | null {
  if (lastSeen === null || !Number.isFinite(lastSeen) || lastSeen > now) return null;
  return now - lastSeen >= AWAY_AFTER_MS ? lastSeen : null;
}

export function awayWorthShowing(summary: AwaySummary | null, todos: SuggestedTodo[]): boolean {
  if (!summary) return todos.length > 0;
  return summary.quests.length + summary.routines.length + summary.reports.length + summary.messages.length + todos.length > 0;
}

export function questLine(status: string): string {
  if (status === "done") return "finished";
  if (status === "failed") return "needs a look";
  if (status === "review") return "is ready for review";
  return status.replace("_", " ");
}

export function routineLine(routine: AwayRoutine, agentName: string): string {
  const times = routine.runs === 1 ? "once" : `${routine.runs} times`;
  return routine.heartbeat ? `${agentName} checked in ${times}` : `${routine.name} ran ${times} (${agentName})`;
}

export function awayFor(ms: number): string {
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return `${hours} hours`;
  const days = Math.round(hours / 24);
  return days === 1 ? "a day" : `${days} days`;
}

export function shortTodoAction(label: string): string {
  const clean = label.trim();
  if (!clean) return "Approve";
  if (clean.length <= 12) return clean;
  const beforePrep = clean.split(/\s+(?:in|to|on|for|with|from|about|the|a|an)\b/i)[0]?.trim();
  if (beforePrep && beforePrep.length >= 2 && beforePrep.length <= 12) return beforePrep;
  const first = clean.split(/\s+/)[0]?.replace(/[,:;.]+$/, "");
  if (first && first.length >= 2 && first.length <= 12) return first;
  return "Approve";
}

export function suggestedTodos(todos: { id: string; text: string; status: string; proposals?: { label: string }[]; decision?: unknown }[], limit = 3): SuggestedTodo[] {
  return todos
    .filter((t) => t.status === "open" && !t.decision && (t.proposals?.length ?? 0) > 0)
    .slice(0, limit)
    .map((t) => ({ id: t.id, text: t.text, action: t.proposals![0].label }));
}
