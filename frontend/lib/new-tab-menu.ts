export interface NewTabChoiceEntry {
  key: string;
  group: string;
  label: string;
  detail?: string | null;
}

export const NEW_TAB_GROUP_CAP = 6;

export const SUGGESTED_TAB_VIEWS = new Set(["view:chat", "view:pages", "view:workspaces", "view:workshop"]);

export function matchNewTabScore(label: string, group: string, detail: string | null | undefined, query: string): number {
  const text = label.toLowerCase();
  if (text.startsWith(query)) return 0;
  if (text.split(/[\s@#'-]+/).some((word) => word.startsWith(query))) return 1;
  if (text.includes(query)) return 2;
  if (detail && detail.toLowerCase().includes(query)) return 3;
  if (group.toLowerCase().includes(query)) return 4;
  return -1;
}

export function filterNewTabChoices<T extends NewTabChoiceEntry>(choices: T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    const counts = new Map<string, number>();
    return choices.filter((choice) => {
      const n = (counts.get(choice.group) ?? 0) + 1;
      counts.set(choice.group, n);
      return choice.group === "Suggested" || n <= NEW_TAB_GROUP_CAP;
    });
  }
  const seen = new Set<string>();
  return choices
    .map((choice, index) => ({ choice, index, score: matchNewTabScore(choice.label, choice.group, choice.detail, needle) }))
    .filter(({ choice, score }) => {
      if (score < 0) return false;
      const id = choice.key.replace(/^top:/, "");
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map(({ choice }) => ({ ...choice, group: "Matches" }));
}
