export const COMPANION_KINDS = ["report", "quest", "browser", "terminal", "patch"] as const;

export type CompanionKind = (typeof COMPANION_KINDS)[number];

export interface CompanionTab {
  key: string;
  kind: CompanionKind;
  id: string | null;
  title: string | null;
}

export interface CompanionPane {
  tabs: CompanionTab[];
  active: string;
}

export interface Companion {
  panes: CompanionPane[];
  focus: number;
  open: boolean;
}

export const CHAT_TAB = "chat";

export const MAX_TABS = 8;

export const MAX_PANES = 3;

export const EMPTY_COMPANION: Companion = { panes: [{ tabs: [], active: CHAT_TAB }], focus: 0, open: false };

const ID = /^[A-Za-z0-9-]{6,64}$/;

const SINGLE: readonly CompanionKind[] = ["browser", "terminal"];

export function companionKey(userId: string | null): string {
  return `world.companion.${userId ?? "anon"}`;
}

export function tabKey(kind: CompanionKind, id: string | null): string {
  return SINGLE.includes(kind) ? kind : `${kind}:${id ?? ""}`;
}

function cleanTitle(title: unknown): string | null {
  const clean = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  return clean || null;
}

export function makeTab(kind: CompanionKind, id: string | null, title?: string | null): CompanionTab | null {
  const single = SINGLE.includes(kind);
  if (!single && !(id && ID.test(id))) return null;
  return { key: tabKey(kind, single ? null : id), kind, id: single ? null : id, title: cleanTitle(title) };
}

export function allTabs(state: Companion): CompanionTab[] {
  return state.panes.flatMap((p) => p.tabs);
}

export function paneOf(state: Companion, key: string): number {
  return state.panes.findIndex((p) => p.tabs.some((t) => t.key === key));
}

function tidy(panes: CompanionPane[], focus: number, open: boolean): Companion {
  const kept = panes.filter((p, i) => i === 0 || p.tabs.length > 0);
  const first = kept[0] ?? { tabs: [], active: CHAT_TAB };
  const fixed = [first, ...kept.slice(1)].map((p, i) => ({
    tabs: p.tabs,
    active: p.tabs.some((t) => t.key === p.active) || (i === 0 && p.active === CHAT_TAB) ? p.active : (p.tabs[0]?.key ?? CHAT_TAB),
  }));
  const any = fixed.some((p) => p.tabs.length > 0);
  return { panes: fixed, focus: Math.min(Math.max(focus, 0), fixed.length - 1), open: open && any };
}

function dropTab(panes: CompanionPane[], key: string): CompanionPane[] {
  return panes.map((p) => {
    const index = p.tabs.findIndex((t) => t.key === key);
    if (index < 0) return p;
    const tabs = p.tabs.filter((t) => t.key !== key);
    const active = p.active === key ? (tabs[index] ?? tabs[index - 1])?.key ?? CHAT_TAB : p.active;
    return { tabs, active };
  });
}

export function openTab(state: Companion, tab: CompanionTab, target?: number): Companion {
  const at = paneOf(state, tab.key);
  if (at >= 0) {
    const panes = state.panes.map((p, i) =>
      i === at ? { tabs: p.tabs.map((t) => (t.key === tab.key ? { ...t, title: tab.title ?? t.title } : t)), active: tab.key } : p,
    );
    return tidy(panes, at, true);
  }
  const into = Math.min(Math.max(target ?? state.focus, 0), state.panes.length - 1);
  let panes = state.panes.map((p, i) => (i === into ? { tabs: [...p.tabs, tab], active: tab.key } : p));
  while (allTabs({ ...state, panes }).length > MAX_TABS) {
    const oldest = allTabs({ ...state, panes }).find((t) => t.key !== tab.key);
    if (!oldest) break;
    panes = dropTab(panes, oldest.key);
  }
  return tidy(panes, into, true);
}

export function closeTab(state: Companion, key: string): Companion {
  const at = paneOf(state, key);
  if (at < 0) return state;
  return tidy(dropTab(state.panes, key), state.focus, state.open);
}

export function showTab(state: Companion, pane: number, key: string): Companion {
  const target = state.panes[pane];
  if (!target || !(target.tabs.some((t) => t.key === key) || (pane === 0 && key === CHAT_TAB))) return state;
  if (target.active === key && state.focus === pane) return state;
  return { ...state, panes: state.panes.map((p, i) => (i === pane ? { ...p, active: key } : p)), focus: pane };
}

export function moveTab(state: Companion, key: string, pane: number, index?: number): Companion {
  const from = paneOf(state, key);
  if (from < 0) return state;
  const tab = state.panes[from].tabs.find((t) => t.key === key)!;
  const opening = pane >= state.panes.length;
  if (opening && state.panes.length >= MAX_PANES) return state;
  if (opening && from > 0 && state.panes[from].tabs.length === 1) return state;
  let panes = dropTab(state.panes, key);
  if (opening) panes = [...panes, { tabs: [], active: CHAT_TAB }];
  const into = opening ? panes.length - 1 : pane;
  panes = panes.map((p, i) => {
    if (i !== into) return p;
    const tabs = [...p.tabs];
    tabs.splice(Math.min(Math.max(index ?? tabs.length, 0), tabs.length), 0, tab);
    return { tabs, active: key };
  });
  const result = tidy(panes, into, true);
  const landed = paneOf(result, key);
  return { ...result, focus: landed < 0 ? result.focus : landed };
}

export function splitTab(state: Companion, key: string): Companion {
  return moveTab(state, key, state.panes.length);
}

export function titleTab(state: Companion, key: string, title: string | null | undefined): Companion {
  const clean = cleanTitle(title);
  const at = paneOf(state, key);
  if (!clean || at < 0) return state;
  const tab = state.panes[at].tabs.find((t) => t.key === key)!;
  if (tab.title === clean) return state;
  return { ...state, panes: state.panes.map((p, i) => (i === at ? { ...p, tabs: p.tabs.map((t) => (t.key === key ? { ...t, title: clean } : t)) } : p)) };
}

export function hasTab(state: Companion, key: string): boolean {
  return paneOf(state, key) >= 0;
}

export function tabShown(state: Companion, key: string): boolean {
  return state.open && state.panes.some((p) => p.active === key);
}

export function tabLabel(tab: CompanionTab): string {
  if (tab.title) return tab.title;
  return tab.kind === "report" ? "Report" : tab.kind === "quest" ? "Quest" : tab.kind === "browser" ? "Browser" : tab.kind === "patch" ? "Patch" : "Terminal";
}

function readTabs(raw: unknown, seen: Set<string>): CompanionTab[] {
  const tabs: CompanionTab[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== "object") continue;
    const { kind, id, title } = item as { kind?: unknown; id?: unknown; title?: unknown };
    if (typeof kind !== "string" || !(COMPANION_KINDS as readonly string[]).includes(kind)) continue;
    if (kind === "patch") continue;
    const tab = makeTab(kind as CompanionKind, typeof id === "string" ? id : null, typeof title === "string" ? title : null);
    if (tab && !seen.has(tab.key) && seen.size < MAX_TABS) {
      seen.add(tab.key);
      tabs.push(tab);
    }
  }
  return tabs;
}

export function companionForStorage(state: Companion): Companion {
  const panes = state.panes.map((pane) => {
    const tabs = pane.tabs.filter((tab) => tab.kind !== "patch");
    return { tabs, active: tabs.some((tab) => tab.key === pane.active) ? pane.active : CHAT_TAB };
  });
  return tidy(panes, state.focus, state.open);
}

export function readCompanion(raw: string | null): Companion {
  if (!raw) return EMPTY_COMPANION;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_COMPANION;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY_COMPANION;
  const fields = parsed as { panes?: unknown; tabs?: unknown; active?: unknown; focus?: unknown; open?: unknown };
  const seen = new Set<string>();
  const rawPanes = Array.isArray(fields.panes) ? fields.panes.slice(0, MAX_PANES) : [{ tabs: fields.tabs, active: fields.active }];
  const panes = rawPanes.map((p) => {
    const pane = p && typeof p === "object" ? (p as { tabs?: unknown; active?: unknown }) : {};
    return { tabs: readTabs(pane.tabs, seen), active: typeof pane.active === "string" ? pane.active : CHAT_TAB };
  });
  return tidy(panes, typeof fields.focus === "number" ? fields.focus : 0, fields.open === true);
}
