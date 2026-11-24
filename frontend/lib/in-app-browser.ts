export const DEFAULT_PROFILE = "Personal";
export const BROWSER_HOME = "https://duckduckgo.com";
const MAX_PROFILES = 8;

export function browserLastKey(profile: string): string {
  return `world.browser.last.${encodeURIComponent(profile)}`;
}

export function loadProfiles(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw ?? "null");
    if (Array.isArray(parsed)) {
      const names = parsed.filter((n): n is string => typeof n === "string" && n.trim().length > 0 && n.length <= 40).map((n) => n.trim());
      const unique = [...new Set([DEFAULT_PROFILE, ...names])];
      return unique.slice(0, MAX_PROFILES);
    }
  } catch {}
  return [DEFAULT_PROFILE];
}

export function saveProfiles(profiles: string[]): string {
  return JSON.stringify(loadProfiles(JSON.stringify(profiles)));
}

export function addressFor(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  const looksLikeHost = !/\s/.test(text) && (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(text) || /^localhost(:\d+)?(\/.*)?$/.test(text));
  if (looksLikeHost) return `${text.startsWith("localhost") ? "http" : "https"}://${text}`;
  return `${BROWSER_HOME}/?q=${encodeURIComponent(text)}`;
}

export const MAX_PANES = 4;

export type BrowserPane = ({ slot: number; kind: "web"; profile: string } | { slot: number; kind: "agent"; agent: string }) & { title?: string };

export const PANE_TITLE_MAX = 40;

export function paneTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.replace(/\s+/g, " ").trim().slice(0, PANE_TITLE_MAX);
  return clean || undefined;
}

export function paneLastKey(profile: string, slot: number): string {
  return slot === 0 ? browserLastKey(profile) : `${browserLastKey(profile)}.${slot}`;
}

export function loadPanes(raw: string | null, profiles: string[], fallback: string): BrowserPane[] {
  const first = profiles.includes(fallback) ? fallback : DEFAULT_PROFILE;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw ?? "null");
  } catch {}
  const panes: BrowserPane[] = [];
  const used = new Set<number>();
  for (const item of Array.isArray(parsed) ? parsed : []) {
    if (panes.length >= MAX_PANES || !item || typeof item !== "object") continue;
    const { slot, kind, profile, agent, title } = item as Record<string, unknown>;
    const named = paneTitle(title);
    if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0 || slot >= MAX_PANES || used.has(slot)) continue;
    if (kind === "web" && typeof profile === "string" && profiles.includes(profile)) panes.push({ slot, kind, profile, ...(named ? { title: named } : {}) });
    else if (kind === "agent" && typeof agent === "string" && agent) panes.push({ slot, kind, agent, ...(named ? { title: named } : {}) });
    else continue;
    used.add(slot);
  }
  return panes.length > 0 ? panes : [{ slot: 0, kind: "web", profile: first }];
}

export function addPane(panes: BrowserPane[], profile: string): BrowserPane[] {
  if (panes.length >= MAX_PANES) return panes;
  const used = new Set(panes.map((p) => p.slot));
  const slot = [0, 1, 2, 3].find((n) => !used.has(n)) ?? panes.length;
  return [...panes, { slot, kind: "web", profile }];
}

export function crewChannelName(names: string[]): string {
  const words = [...new Set(names.map((n) => n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")).filter(Boolean))].sort();
  return `browse-${words.join("-") || "crew"}`.slice(0, 60).replace(/-+$/g, "");
}

export type BrowserShow = { id: number; panes: { agent: string; title?: string }[]; logins: string | null; by: string | null };

export function browserShowFrom(seq: number, payload: Record<string, unknown>): BrowserShow | null {
  const raw = Array.isArray(payload.panes) ? payload.panes : [];
  const panes = raw
    .flatMap((p) => {
      if (!p || typeof p !== "object") return [];
      const { agent, title } = p as Record<string, unknown>;
      if (typeof agent !== "string" || !agent) return [];
      const named = paneTitle(title);
      return [named ? { agent, title: named } : { agent }];
    })
    .slice(0, MAX_PANES);
  if (panes.length === 0) return null;
  const logins = typeof payload.logins === "string" && payload.logins.trim() ? payload.logins.trim().slice(0, 40) : null;
  const by = typeof payload.by === "string" && payload.by.trim() ? payload.by.trim().slice(0, 60) : null;
  return { id: seq, panes, logins, by };
}

export function shownPanes(show: BrowserShow): BrowserPane[] {
  return show.panes.map((p, slot) => (p.title ? { slot, kind: "agent", agent: p.agent, title: p.title } : { slot, kind: "agent", agent: p.agent }));
}

export function pageQuote(page: { url: string; title: string; selection: string; text: string }): { text: string; label: string; context: string } {
  let host = page.url;
  try {
    host = new URL(page.url).host;
  } catch {}
  const label = (page.title || host).slice(0, 120);
  const body = page.text.trim();
  const text = (page.selection.trim() || body.slice(0, 600) || label).slice(0, 2000);
  const context = `Page: ${page.url}\n${page.title}\n\n${body}`.slice(0, 4000);
  return { text, label, context };
}

export function handOffMessage(task: string, url: string, profile: string, shared: boolean): string {
  const what = task.trim() || "Carry on from where I am.";
  const logins = shared ? `You have my ${profile} logins for this.` : "You browse with your own logins, so sign in or ask me if a page needs it.";
  return `Take over from my browser: open ${url} in your browser and do this: ${what}\n${logins} I am watching your browser in Loka.`;
}

export type PaneHistory = { stack: string[]; at: number; pending: "back" | "forward" | "reload" | null; known: boolean };

export function freshHistory(url: string | null, known: boolean): PaneHistory {
  return { stack: url ? [url] : [], at: url ? 0 : -1, pending: null, known };
}

export function stepHistory(history: PaneHistory, step: "back" | "forward" | "reload"): PaneHistory {
  return { ...history, pending: step };
}

export function landHistory(history: PaneHistory, url: string): PaneHistory {
  const { stack, at, pending } = history;
  if (stack[at] === url) return { ...history, pending: null };
  if (pending === "back" && at > 0) return { ...history, at: at - 1, stack: stack[at - 1] === url ? stack : [...stack.slice(0, at - 1), url, ...stack.slice(at)], pending: null };
  if (pending === "forward" && at < stack.length - 1) return { ...history, at: at + 1, stack: stack[at + 1] === url ? stack : [...stack.slice(0, at + 1), url, ...stack.slice(at + 2)], pending: null };
  if (pending === "back") return { stack: [url, ...stack.slice(at)], at: 0, pending: null, known: false };
  const next = [...stack.slice(0, at + 1), url].slice(-100);
  return { ...history, stack: next, at: next.length - 1, pending: null };
}

export function canGoBack(history: PaneHistory): boolean {
  return history.at > 0 || !history.known;
}

export function canGoForward(history: PaneHistory): boolean {
  return history.at < history.stack.length - 1;
}

export type AddressParts = { secure: boolean; host: string; rest: string };

export function addressParts(raw: string): AddressParts | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.replace(/^www\./, "");
    const rest = `${url.pathname === "/" ? "" : url.pathname}${url.search}`;
    return { secure: url.protocol === "https:", host, rest };
  } catch {
    return null;
  }
}

export const RECENT_MAX = 8;

export function loadRecent(raw: string | null): string[] {
  try {
    const list = JSON.parse(raw ?? "[]");
    return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string" && addressParts(u) !== null).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberRecent(list: string[], url: string): string[] {
  const parts = addressParts(url);
  if (!parts) return list;
  const host = (u: string) => addressParts(u)?.host;
  return [url, ...list.filter((u) => host(u) !== parts.host)].slice(0, RECENT_MAX);
}
