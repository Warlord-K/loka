export type ToolTimingEvent = {
  kind: string;
  tool: string | null;
  body: string;
};

export type ToolTimingSpan = {
  id: string;
  name: string;
  startedAtMs: number;
  durationMs: number;
};

export type ToolTimingAxis = {
  startMs: number;
  endMs: number;
  sharesRun: boolean;
};

function spanId(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return null;
}

export function toolTimingSpans(events: ToolTimingEvent[] | undefined): ToolTimingSpan[] {
  const spans = new Map<string, ToolTimingSpan>();
  for (const event of events ?? []) {
    if (event.kind !== "tool_timing" || typeof event.tool !== "string" || !event.tool.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(event.body);
    } catch {
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const body = value as Record<string, unknown>;
    const id = spanId(body.id);
    const startedAtMs = body.startedAtMs;
    const durationMs = body.durationMs;
    if (!id || spans.has(id) || !Number.isSafeInteger(startedAtMs) || !Number.isSafeInteger(durationMs)) continue;
    if ((startedAtMs as number) < 0 || (durationMs as number) < 0 || (startedAtMs as number) > Number.MAX_SAFE_INTEGER - (durationMs as number)) continue;
    spans.set(id, { id, name: event.tool.trim(), startedAtMs: startedAtMs as number, durationMs: durationMs as number });
  }
  return [...spans.values()].sort((a, b) => a.startedAtMs - b.startedAtMs);
}

export function toolTimingAxis(spans: ToolTimingSpan[], run?: { createdMs: number; startedMs: number; finishedMs: number } | null): ToolTimingAxis | null {
  if (spans.length === 0) return null;
  const first = Math.min(...spans.map((span) => span.startedAtMs));
  const last = Math.max(...spans.map((span) => span.startedAtMs + span.durationMs));
  if (run && first >= run.startedMs && last <= run.finishedMs) return { startMs: run.createdMs, endMs: run.finishedMs, sharesRun: true };
  return { startMs: first, endMs: Math.max(first + 1, last), sharesRun: false };
}
