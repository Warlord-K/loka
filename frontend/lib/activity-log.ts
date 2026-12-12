export type ActivityPhase = "Plan" | "Explore" | "Build" | "Verify";

export type ActivityLaneShape = "main" | "fork" | "branch" | "merge" | "fork-merge";

export interface ActivityLaneMeta {
  phase: ActivityPhase;
  showPhase: boolean;
  lane: 0 | 1;
  shape: ActivityLaneShape;
  hasPrev: boolean;
  hasNext: boolean;
  prevHelper: boolean;
  nextHelper: boolean;
}

const VERIFY_CMD = /\b(?:test|pytest|vitest|jest|clippy|check|tsc|build|lint|verify|fmt|audit)\b/i;

export function phaseForActivity(kind: string, preview = ""): ActivityPhase {
  if (kind === "plan") return "Plan";
  if (kind === "read" || kind === "search" || kind === "web") return "Explore";
  if (kind === "command" && VERIFY_CMD.test(preview)) return "Verify";
  return "Build";
}

export function computeActivityLanes<T>(
  items: readonly T[],
  getKind: (item: T) => string,
  getPreview: (item: T) => string,
): { hasHelperLane: boolean; rows: ActivityLaneMeta[] } {
  const kinds = items.map(getKind);
  const phases = items.map((item, idx) => phaseForActivity(kinds[idx], getPreview(item)));
  const hasHelperLane = kinds.some((k) => k === "helper");

  const rows: ActivityLaneMeta[] = items.map((_, idx) => {
    const isHelper = kinds[idx] === "helper";
    const prevHelper = idx > 0 && kinds[idx - 1] === "helper";
    const nextHelper = idx + 1 < items.length && kinds[idx + 1] === "helper";
    let shape: ActivityLaneShape = "main";
    if (isHelper) {
      if (!prevHelper && !nextHelper) shape = "fork-merge";
      else if (!prevHelper) shape = "fork";
      else if (!nextHelper) shape = "merge";
      else shape = "branch";
    }
    return {
      phase: phases[idx],
      showPhase: items.length >= 3 && (idx === 0 || phases[idx] !== phases[idx - 1]),
      lane: isHelper ? 1 : 0,
      shape,
      hasPrev: idx > 0,
      hasNext: idx + 1 < items.length,
      prevHelper,
      nextHelper,
    };
  });

  return { hasHelperLane, rows };
}
