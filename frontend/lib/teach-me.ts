import type { UserProgress } from "@/components/world/hud";

export type TeachMeKey = "quest" | "rules" | "schedules" | "pages" | "tools";

export interface TeachMeFlow {
  key: TeachMeKey;
  title: string;
  line: string;
  prompt: string;
}

export const TEACH_ME_FLOWS: readonly TeachMeFlow[] = [
  {
    key: "quest",
    title: "Delegate a coding task",
    line: "Hand off a fix, get a pull request back.",
    prompt: "Help me pick a small task in my repo and run it so I can see how you work.",
  },
  {
    key: "rules",
    title: "Teach your preferences",
    line: "Rules your agents always follow.",
    prompt: "Ask me 3 quick questions about how I like code and replies written, then offer to save them as rules.",
  },
  {
    key: "schedules",
    title: "Set up an automatic check",
    line: "Watch a PR or get a daily summary.",
    prompt: "Suggest one quiet automatic watch or weekday check-in that fits what I am working on.",
  },
  {
    key: "pages",
    title: "Draft a page or workspace",
    line: "Plans, write-ups and shared boards.",
    prompt: "Create a short planning page for what I should focus on this week.",
  },
  {
    key: "tools",
    title: "Run a quick check on your Mac",
    line: "Run a command right from chat.",
    prompt: "Show me a quick read-only command I can run with the Run button to verify my setup.",
  },
];

export function teachMeItems(progress: UserProgress | null | undefined, max = 4): TeachMeFlow[] {
  if (!progress || progress.teach_me_dismissed || !progress.untried.length) {
    return [];
  }
  const untried = new Set(progress.untried);
  return TEACH_ME_FLOWS.filter((item) => untried.has(item.key)).slice(0, max);
}
