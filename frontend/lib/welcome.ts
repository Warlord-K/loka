import { SOLO } from "./edition";
import { openReport, reportsApi, type ReportBrief } from "./reports";
import { worldApi } from "./world";

export const WELCOME_TAG = "welcome";
export const WELCOME_TITLE = "Welcome to Loka";
export const WELCOME_FALLBACK = "/docs/quickstart";
export const WELCOME_READ_EVENT = "world:welcome-read";

const READ_KEY = "world.welcome.read";

export function isWelcomePage(report: Pick<ReportBrief, "tags">): boolean {
  return report.tags.includes(WELCOME_TAG);
}

export function welcomeRead(): boolean {
  try {
    return window.localStorage.getItem(READ_KEY) === "1";
  } catch {
    return false;
  }
}

export function markWelcomeRead() {
  try {
    window.localStorage.setItem(READ_KEY, "1");
  } catch {}
  window.dispatchEvent(new Event(WELCOME_READ_EVENT));
}

export async function findWelcomePage(): Promise<ReportBrief | null> {
  try {
    const list = await reportsApi.list({ tag: WELCOME_TAG, kind: "doc", limit: 5 });
    return list.find(isWelcomePage) ?? null;
  } catch {
    return null;
  }
}

export async function openWelcome(known?: ReportBrief | null): Promise<void> {
  const page = known ?? (await findWelcomePage());
  markWelcomeRead();
  if (page) {
    openReport(page.id, null, true);
    return;
  }
  const made = await worldApi.ensureWelcome().catch(() => null);
  if (made?.id) {
    openReport(made.id, null, true);
    return;
  }
  if (SOLO) return;
  window.open(WELCOME_FALLBACK, "_blank", "noopener,noreferrer");
}
