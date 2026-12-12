export type ScheduleKind = "routine" | "heartbeat" | "action" | "script" | "http" | "tool";
export type ScheduleSignalState = "ok" | "triggered" | "error";
export type ScheduleNotifyMode = "on_transition" | "every_match";
export type ScheduleCompareOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";
export type ScheduleJsonOp =
  | "eq"
  | "ne"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "not_contains"
  | "exists"
  | "empty"
  | "non_empty"
  | "matches"
  | "starts_with";

export type ScheduleCondition =
  | { type: "on_change" }
  | { type: "non_empty" }
  | { type: "starts_with"; value: string; case_insensitive?: boolean; trim?: boolean }
  | { type: "contains"; value: string; case_insensitive?: boolean }
  | { type: "regex"; pattern: string; case_insensitive?: boolean }
  | { type: "json"; path: string; op: ScheduleJsonOp; value?: unknown }
  | { type: "status_code"; op?: ScheduleCompareOp; value?: number; min?: number; max?: number }
  | { type: "non_zero_exit" }
  | { type: "exit_code"; value?: number }
  | { type: "all"; conditions: ScheduleCondition[] }
  | { type: "any"; conditions: ScheduleCondition[] }
  | { type: "not"; condition: ScheduleCondition };

export type ScheduleCheckConfig =
  | { source: "http"; url: string; method?: string; headers?: Record<string, string>; body?: string | null; timeout_secs?: number; label?: string }
  | { source: "tool"; tool_name: string; tool_args?: Record<string, unknown>; mcp_server?: string | null; timeout_secs?: number; label?: string };

export function summarizeCondition(cond: ScheduleCondition | null | undefined, kind?: ScheduleKind): string {
  if (!cond) {
    if (kind === "http") return "HTTP status >= 400 or output changes";
    if (kind === "tool") return "output changes";
    if (kind === "script") return "exit code != 0 or output changes";
    return "";
  }
  switch (cond.type) {
    case "on_change":
      return "output changes";
    case "non_empty":
      return "output is non-empty";
    case "starts_with":
      return `starts with "${cond.value}"`;
    case "contains":
      return `contains "${cond.value}"`;
    case "regex":
      return `matches /${cond.pattern}/`;
    case "json": {
      const val = cond.value !== undefined ? ` ${JSON.stringify(cond.value)}` : "";
      return `${cond.path} ${cond.op}${val}`;
    }
    case "status_code":
      return cond.value !== undefined
        ? `HTTP status ${cond.op ?? "eq"} ${cond.value}`
        : `HTTP status ${cond.min ?? 100}..${cond.max ?? 599}`;
    case "non_zero_exit":
      return "exit code != 0";
    case "exit_code":
      return `exit code == ${cond.value ?? 0}`;
    case "all":
      return cond.conditions.map((c) => summarizeCondition(c)).join(" AND ");
    case "any":
      return cond.conditions.map((c) => summarizeCondition(c)).join(" OR ");
    case "not":
      return `NOT (${summarizeCondition(cond.condition)})`;
  }
}

export function scheduleKindLabel(kind?: ScheduleKind): string {
  switch (kind) {
    case "heartbeat":
      return "Heartbeat";
    case "script":
      return "Script";
    case "http":
      return "HTTP";
    case "tool":
      return "Tool / MCP";
    case "action":
      return "PR action";
    default:
      return "Schedule";
  }
}

export function scheduleTargetText(s: {
  kind?: ScheduleKind;
  script?: { command: string } | null;
  check_config?: ScheduleCheckConfig | null;
}): string | null {
  if (s.kind === "script" && s.script?.command) return s.script.command;
  if (s.kind === "http" && s.check_config?.source === "http") {
    return `${s.check_config.method ?? "GET"} ${s.check_config.url}`;
  }
  if (s.kind === "tool" && s.check_config?.source === "tool") {
    return s.check_config.mcp_server ? `${s.check_config.mcp_server}/${s.check_config.tool_name}` : s.check_config.tool_name;
  }
  return null;
}

export function wakeGateLine(g: {
  condition?: ScheduleCondition | null;
  notify_mode?: ScheduleNotifyMode;
  cooldown_minutes?: number | null;
  events_received?: number;
  wakes_triggered?: number;
}): string {
  const parts = [g.condition ? `Wakes when ${summarizeCondition(g.condition)}` : "Wakes on every event"];
  if (g.condition && g.notify_mode === "on_transition") parts.push("only when it starts matching");
  if (g.condition && g.cooldown_minutes) parts.push(`at most once every ${g.cooldown_minutes} min`);
  const events = g.events_received ?? 0;
  const wakes = g.wakes_triggered ?? 0;
  if (events > 0) parts.push(`${events} ${events === 1 ? "event" : "events"}, ${wakes} ${wakes === 1 ? "wake" : "wakes"}`);
  return parts.join(" · ");
}
