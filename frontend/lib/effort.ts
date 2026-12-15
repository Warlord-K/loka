import type { BackendModels } from "./world";

export interface EffortOption {
  value: string;
  label: string;
  short: string;
}

export const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

export const EFFORT_META: Record<string, { label: string; short: string }> = {
  minimal: { label: "Minimal", short: "Min" },
  low: { label: "Low", short: "Low" },
  medium: { label: "Medium", short: "Med" },
  high: { label: "High", short: "High" },
  xhigh: { label: "Extra high", short: "XHigh" },
  max: { label: "Max", short: "Max" },
};

export function effortLabel(level: string | null | undefined): string {
  const key = (level ?? "").trim().toLowerCase();
  if (!key) return "Default";
  return EFFORT_META[key]?.label ?? key;
}

export function effortShortLabel(level: string | null | undefined): string {
  const key = (level ?? "").trim().toLowerCase();
  if (!key) return "Auto";
  return EFFORT_META[key]?.short ?? key;
}

export function normalizeEffortLevels(levels: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of levels) {
    const key = raw.trim().toLowerCase();
    if (key in EFFORT_META) seen.add(key);
  }
  return EFFORT_ORDER.filter((level) => seen.has(level));
}

export function effortOptionsFor(levels: readonly string[]): EffortOption[] {
  return normalizeEffortLevels(levels).map((value) => ({
    value,
    label: EFFORT_META[value].label,
    short: EFFORT_META[value].short,
  }));
}

function ompModelEfforts(model: string): string[] {
  const lower = model.trim().toLowerCase();
  const short = lower.split("/").pop() ?? lower;
  const isVertexOrGemini = lower.includes("google-vertex/") || lower.includes("vertex") || short.startsWith("gemini-");
  if (isVertexOrGemini && (short.startsWith("gemini-3") || short.startsWith("gemini-4"))) {
    if ((short.startsWith("gemini-3") && short.includes("flash")) || short.includes("lite")) {
      return ["minimal", "low", "medium", "high"];
    }
    return ["low", "medium", "high"];
  }
  return ["minimal", "low", "medium", "high", "xhigh"];
}

export function defaultEffortsFor(cli: string, model?: string): string[] {
  switch (cli) {
    case "claude":
      return ["low", "medium", "high", "xhigh", "max"];
    case "codex":
      return ["minimal", "low", "medium", "high", "xhigh"];
    case "omp":
      return ompModelEfforts(model ?? "");
    default:
      return [];
  }
}

export function effortsForModel(
  cli: string,
  model: string | null | undefined,
  backends: Record<string, BackendModels>,
): string[] {
  if (cli === "cursor" || cli === "opencode") return [];
  const trimmed = (model ?? "").trim();
  const reported = backends[cli]?.efforts;
  if (reported && trimmed) {
    if (trimmed in reported) {
      return normalizeEffortLevels(reported[trimmed]);
    }
    const lower = trimmed.toLowerCase();
    const matched = Object.entries(reported).find(([key]) => key.toLowerCase() === lower);
    if (matched) {
      return normalizeEffortLevels(matched[1]);
    }
  }
  return defaultEffortsFor(cli, trimmed);
}
