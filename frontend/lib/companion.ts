export const COMPANION_KINDS = ["main", "view", "report", "quest", "browser", "terminal", "patch", "agent", "channel", "thread", "shell", "agentbrowser", "web"] as const;

export const VIEW_IDS = ["chat", "lists", "pages", "workspaces", "quests", "people", "admin", "settings", "quick", "workshop", "academy"] as const;

export type ViewId = (typeof VIEW_IDS)[number];

export type CompanionKind = (typeof COMPANION_KINDS)[number];

export interface CompanionTab {
  key: string;
  kind: CompanionKind;
  id: string | null;
  title: string | null;
  target?: string | null;
}

export const DOCK_REGIONS = ["center", "right", "left", "bottom"] as const;

export type DockRegion = (typeof DOCK_REGIONS)[number];

export type SplitDir = "right" | "down";

export interface CompanionPane {
  tabs: CompanionTab[];
  active: string;
  region: DockRegion;
  column: number;
  w: number;
  h: number;
  name?: string | null;
}

export interface Companion {
  panes: CompanionPane[];
  focus: number;
  open: boolean;
}

export const CHAT_TAB = "chat";

export const MAIN_TAB = "main";

export const MAX_TABS = 24;

export const MAX_PANES = 8;

export const WEB_SLOTS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as const;

const ID = /^[A-Za-z0-9-]{6,64}$/;

const DEVICE = /^[0-9a-f-]{32,36}$/i;

const THREAD_ID = /^(\d{1,20}|[0-9a-f-]{36})$/i;

const THREAD_TARGET = /^(channel|agent):[0-9a-f-]{36}$/i;

const VIEW_LABELS: Record<ViewId, string> = {
  chat: "Chat",
  lists: "Lists",
  pages: "Pages",
  workspaces: "Workspaces",
  quests: "Quests",
  people: "People",
  admin: "Admin",
  settings: "Settings",
  quick: "Quick chat",
  workshop: "Workshop",
  academy: "Academy",
};

const SINGLE: readonly CompanionKind[] = ["main", "browser", "terminal"];

const MAIN: CompanionTab = { key: MAIN_TAB, kind: "main", id: null, title: null };

export function isViewId(value: unknown): value is ViewId {
  return typeof value === "string" && (VIEW_IDS as readonly string[]).includes(value);
}

function pane(region: DockRegion, tabs: CompanionTab[] = [], active: string = CHAT_TAB, column = 0): CompanionPane {
  return { tabs, active, region, column, w: 1, h: 1 };
}

export const EMPTY_COMPANION: Companion = { panes: [pane("right"), pane("center", [MAIN], MAIN_TAB)], focus: 1, open: false };

export function companionKey(userId: string | null): string {
  return `world.companion.${userId ?? "anon"}`;
}

export function tabKey(kind: CompanionKind, id: string | null, target?: string | null): string {
  if (SINGLE.includes(kind)) return kind;
  if (kind === "thread") return `thread:${target ?? ""}:${id ?? ""}`;
  return `${kind}:${id ?? ""}`;
}

function cleanTitle(title: unknown): string | null {
  const clean = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  return clean || null;
}

function validId(kind: CompanionKind, id: string | null): boolean {
  if (!id) return false;
  if (kind === "view") return isViewId(id);
  if (kind === "thread") return THREAD_ID.test(id);
  return ID.test(id);
}

function validTarget(kind: CompanionKind, target: string | null | undefined): boolean {
  if (kind === "shell") return !!target && DEVICE.test(target);
  if (kind === "web") return !!target && (WEB_SLOTS as readonly number[]).includes(Number(target)) && String(Number(target)) === target;
  if (kind === "thread") return !!target && THREAD_TARGET.test(target);
  return true;
}

export function makeTab(kind: CompanionKind, id: string | null, title?: string | null, target?: string | null): CompanionTab | null {
  const single = SINGLE.includes(kind);
  if (!single && !validId(kind, id)) return null;
  if (!validTarget(kind, target)) return null;
  const tab: CompanionTab = { key: tabKey(kind, single ? null : id, target), kind, id: single ? null : id, title: cleanTitle(title) };
  return kind === "shell" || kind === "web" || kind === "thread" ? { ...tab, target } : tab;
}

export function makeThreadTab(scope: "channel" | "agent", scopeId: string, rootId: string, title?: string | null): CompanionTab | null {
  return makeTab("thread", rootId, title ?? "Thread", `${scope}:${scopeId}`);
}

export function makeViewTab(view: ViewId, title?: string | null): CompanionTab {
  return makeTab("view", view, title ?? VIEW_LABELS[view])!;
}

function randomId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newShellTab(device: string, title?: string | null): CompanionTab | null {
  return makeTab("shell", randomId(), title ?? "Terminal", device);
}

export function webSlot(tab: CompanionTab): number | null {
  return tab.kind === "web" && tab.target ? Number(tab.target) : null;
}

export function newWebTab(state: Companion, title?: string | null): CompanionTab | null {
  const used = new Set(allTabs(state).flatMap((tab) => (tab.kind === "web" && tab.target ? [Number(tab.target)] : [])));
  const slot = WEB_SLOTS.find((n) => !used.has(n));
  return slot === undefined ? null : makeTab("web", randomId(), title ?? "New tab", String(slot));
}

export function shellIds(state: Companion): string[] {
  return allTabs(state).flatMap((tab) => (tab.kind === "shell" && tab.id ? [tab.id] : []));
}

export function allTabs(state: Companion): CompanionTab[] {
  return state.panes.flatMap((p) => p.tabs);
}

export function paneOf(state: Companion, key: string): number {
  return state.panes.findIndex((p) => p.tabs.some((t) => t.key === key));
}

export function stageCompanionTab(state: Companion, tab: CompanionTab): Companion | null {
  if (tab.kind === "main") return null;
  if (paneOf(state, tab.key) >= 0) return state;
  if (allTabs(state).length >= MAX_TABS) return null;
  const right = state.panes[0];
  if (!right) return null;
  return { ...state, panes: [{ ...right, tabs: [...right.tabs, tab] }, ...state.panes.slice(1)] };
}

export function stageChatTab(state: Companion, tab: CompanionTab): Companion | null {
  return tab.kind === "agent" || tab.kind === "channel" ? stageCompanionTab(state, tab) : null;
}

function weight(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(value, 0.15), 8) : 1;
}

function tidy(panes: CompanionPane[], focus: number, open: boolean): Companion {
  const focused = panes[focus];
  let kept = panes.filter((p, i) => i === 0 || p.tabs.length > 0);
  const right = kept[0] ?? pane("right");
  kept = [{ ...right, region: "right" as const }, ...kept.slice(1)];
  if (!kept.some((p) => p.tabs.some((t) => t.key === MAIN_TAB))) {
    const center = kept.findIndex((p, i) => i > 0 && p.region === "center");
    if (center > 0) kept = kept.map((p, i) => (i === center ? { ...p, tabs: [MAIN, ...p.tabs] } : p));
    else kept = [...kept, pane("center", [MAIN], MAIN_TAB)];
  }
  const columns = [...new Set(kept.filter((p) => p.region === "center").map((p) => p.column))].sort((a, b) => a - b);
  const fixed = kept.map((p, i) => ({
    tabs: p.tabs,
    active: p.tabs.some((t) => t.key === p.active) || (i === 0 && p.active === CHAT_TAB) ? p.active : (p.tabs[0]?.key ?? CHAT_TAB),
    region: p.region,
    column: p.region === "center" ? columns.indexOf(p.column) : 0,
    w: weight(p.w),
    h: weight(p.h),
    ...(p.name ? { name: p.name } : {}),
  }));
  const at = focused ? fixed.findIndex((p) => p.tabs.length > 0 && focused.tabs.length > 0 && p.tabs[0].key === focused.tabs[0].key) : -1;
  const sideTabs = fixed.some((p) => p.region !== "center" && p.tabs.length > 0);
  return { panes: fixed, focus: at >= 0 ? at : Math.min(Math.max(focus, 0), fixed.length - 1), open: open && sideTabs };
}

export function normalize(state: Companion): Companion {
  return tidy(state.panes, state.focus, state.open);
}

function dropTab(panes: CompanionPane[], key: string): CompanionPane[] {
  return panes.map((p) => {
    const index = p.tabs.findIndex((t) => t.key === key);
    if (index < 0) return p;
    const tabs = p.tabs.filter((t) => t.key !== key);
    const active = p.active === key ? (tabs[index] ?? tabs[index - 1])?.key ?? CHAT_TAB : p.active;
    return { ...p, tabs, active };
  });
}

export function openTab(state: Companion, tab: CompanionTab, target?: number): Companion {
  const at = paneOf(state, tab.key);
  if (at >= 0) {
    const panes = state.panes.map((p, i) => (i === at ? { ...p, tabs: p.tabs.map((t) => (t.key === tab.key ? { ...t, title: tab.title ?? t.title } : t)), active: tab.key } : p));
    return tidy(panes, at, state.open || state.panes[at].region !== "center");
  }
  const into = Math.min(Math.max(target ?? state.focus, 0), state.panes.length - 1);
  let panes = state.panes.map((p, i) => (i === into ? { ...p, tabs: [...p.tabs, tab], active: tab.key } : p));
  while (allTabs({ ...state, panes }).length > MAX_TABS) {
    const oldest = allTabs({ ...state, panes }).find((t) => t.key !== tab.key && t.key !== MAIN_TAB);
    if (!oldest) break;
    panes = dropTab(panes, oldest.key);
  }
  const intoRegion = state.panes[into]?.region;
  return tidy(panes, into, state.open || intoRegion !== "center");
}

export function closeTab(state: Companion, key: string): Companion {
  if (key === MAIN_TAB) return state;
  const at = paneOf(state, key);
  if (at < 0) return state;
  return tidy(dropTab(state.panes, key), state.focus, state.open);
}

export function showTab(state: Companion, index: number, key: string): Companion {
  const target = state.panes[index];
  if (!target || !(target.tabs.some((t) => t.key === key) || (index === 0 && key === CHAT_TAB))) return state;
  if (target.active === key && state.focus === index) return state;
  return { ...state, panes: state.panes.map((p, i) => (i === index ? { ...p, active: key } : p)), focus: index };
}

export function showMain(state: Companion): Companion {
  const at = paneOf(state, MAIN_TAB);
  return at < 0 ? state : showTab(state, at, MAIN_TAB);
}

export function rehomeHiddenMain(state: Companion): Companion {
  const at = paneOf(state, MAIN_TAB);
  if (at < 0) return state;
  const holder = state.panes[at];
  if (holder.tabs.length !== 1) return state;
  const other = state.panes.findIndex((p, i) => i !== at && p.region === "center" && p.tabs.length > 0);
  if (other < 0) return state;
  const targetActive = state.panes[other].active;
  const panes = state.panes.map((p, i) =>
    i === at ? { ...p, tabs: [] } : i === other ? { ...p, tabs: [MAIN, ...p.tabs], active: targetActive } : p,
  );
  const nextFocus = state.focus === at ? other : state.focus;
  return tidy(panes, nextFocus, state.open);
}

export function centerTabsCount(state: Companion, includeMain = false): number {
  return state.panes.reduce((n, p) => n + (p.region === "center" ? p.tabs.filter((t) => includeMain || t.key !== MAIN_TAB).length : 0), 0);
}

export function moveTab(state: Companion, key: string, index: number, position?: number, region?: DockRegion, column?: number): Companion {
  const from = paneOf(state, key);
  if (from < 0) return state;
  const source = state.panes[from];
  const tab = source.tabs.find((t) => t.key === key)!;
  const opening = index >= state.panes.length;
  const intoRegion = opening ? (region ?? source.region) : state.panes[index].region;
  if (key === MAIN_TAB && intoRegion !== "center") return state;
  const emptiesSource = from > 0 && source.tabs.length === 1;
  const oldPos = from === index ? source.tabs.findIndex((t) => t.key === key) : -1;
  const targetPos = position !== undefined && oldPos >= 0 && oldPos < position ? position - 1 : position;
  const sameSpot = intoRegion === source.region && (intoRegion !== "center" || (column ?? source.column) === source.column);
  if (opening && emptiesSource && sameSpot && intoRegion !== "center") return state;
  if (opening && state.panes.length >= MAX_PANES && !emptiesSource) return state;
  let panes = dropTab(state.panes, key);
  let into = index;
  if (opening) {
    const fresh = pane(intoRegion, [], CHAT_TAB, intoRegion === "center" ? (column ?? source.column + 0.5) : 0);
    if (intoRegion === "center" && column === undefined) {
      panes = [...panes.slice(0, from + 1), fresh, ...panes.slice(from + 1)];
      into = from + 1;
    } else {
      panes = [...panes, fresh];
      into = panes.length - 1;
    }
  }
  panes = panes.map((p, i) => {
    if (i !== into) return p;
    const tabs = [...p.tabs];
    tabs.splice(Math.min(Math.max(targetPos ?? tabs.length, 0), tabs.length), 0, tab);
    return { ...p, tabs, active: key };
  });
  const landedRegion = panes[into].region;
  const result = tidy(panes, into, state.open || landedRegion !== "center");
  const landed = paneOf(result, key);
  return { ...result, focus: landed < 0 ? result.focus : landed };
}

export function splitTab(state: Companion, key: string, dir: SplitDir = "right"): Companion {
  const from = paneOf(state, key);
  if (from < 0) return state;
  const source = state.panes[from];
  if (source.region !== "center") return moveTab(state, key, state.panes.length);
  if (source.tabs.length === 1) return state;
  return moveTab(state, key, state.panes.length, undefined, "center", dir === "right" ? source.column + 0.5 : source.column);
}

export function regionPanes(state: Companion, region: DockRegion): number[] {
  return state.panes.flatMap((p, i) => (p.region === region ? [i] : []));
}

export function centerColumns(state: Companion): number[][] {
  const columns: number[][] = [];
  state.panes.forEach((p, i) => {
    if (p.region !== "center") return;
    (columns[p.column] ??= []).push(i);
  });
  return columns.filter(Boolean);
}

export function dockTab(state: Companion, key: string, region: DockRegion): Companion {
  const from = paneOf(state, key);
  if (from < 0 || state.panes[from].region === region) return state;
  if (key === MAIN_TAB && region !== "center") return state;
  const there = regionPanes(state, region);
  const focused = state.panes[state.focus]?.region === region ? state.focus : -1;
  const target = focused >= 0 ? focused : there.length > 0 ? there[there.length - 1] : state.panes.length;
  return moveTab(state, key, target, undefined, region);
}

export function resizePanes(state: Companion, sizes: { index: number; w?: number; h?: number }[]): Companion {
  const byIndex = new Map(sizes.map((s) => [s.index, s]));
  return { ...state, panes: state.panes.map((p, i) => { const s = byIndex.get(i); return s ? { ...p, w: s.w === undefined ? p.w : weight(s.w), h: s.h === undefined ? p.h : weight(s.h) } : p; }) };
}

export function collapsePanes(state: Companion, fromIndices: number[], intoIndex: number): Companion {
  const target = state.panes[intoIndex];
  if (!target) return state;
  const sources = new Set(fromIndices.filter((i) => i !== intoIndex && i > 0 && state.panes[i]));
  if (sources.size === 0) return state;
  const movedTabs = [...sources].sort((a, b) => a - b).flatMap((i) => state.panes[i].tabs);
  const existing = new Set(target.tabs.map((t) => t.key));
  const added = movedTabs.filter((t) => !existing.has(t.key));
  const panes = state.panes.map((p, i) => {
    if (sources.has(i)) return { ...p, tabs: [] };
    if (i === intoIndex) return { ...p, tabs: [...p.tabs, ...added] };
    return p;
  });
  return tidy(panes, intoIndex, state.open);
}

export function promoteToCenter(state: Companion, showMainTab = false): Companion {
  if (centerTabsCount(state, showMainTab) > 0) return state;
  const sideIndices = state.panes
    .map((p, i) => ({ p, i }))
    .filter(({ p, i }) => i > 0 && p.region !== "center" && p.tabs.length > 0);
  if (sideIndices.length > 0) {
    const preferred = sideIndices.find(({ i }) => i === state.focus)?.i ?? sideIndices[0].i;
    let nextCol = 0;
    const panes = state.panes.map((p, i) =>
      i > 0 && p.region !== "center" && p.tabs.length > 0
        ? { ...p, region: "center" as DockRegion, column: nextCol++ }
        : p
    );
    const tidied = tidy(panes, preferred, state.open);
    return showMainTab ? tidied : rehomeHiddenMain(tidied);
  }
  const right = state.panes[0];
  if (state.open && right && right.tabs.length > 0) {
    const moved = right.tabs.slice();
    const active = moved.some((t) => t.key === right.active) ? right.active : moved[0].key;
    const center = state.panes.findIndex((p, i) => i > 0 && p.region === "center");
    const panes =
      center > 0
        ? state.panes.map((p, i) =>
            i === 0
              ? { ...p, tabs: [], active: CHAT_TAB }
              : i === center
                ? { ...p, tabs: [...p.tabs, ...moved], active }
                : p
          )
        : [{ ...right, tabs: [], active: CHAT_TAB }, pane("center", moved, active, 0), ...state.panes.slice(1)];
    const target = center > 0 ? center : 1;
    const tidied = tidy(panes, target, false);
    return showMainTab ? tidied : rehomeHiddenMain(tidied);
  }
  return state;
}

export function activeKey(state: Companion): string | null {
  const focused = state.panes[state.focus];
  return focused && focused.active !== CHAT_TAB && focused.tabs.some((t) => t.key === focused.active) ? focused.active : null;
}

export function cycleTab(state: Companion, delta: number): Companion {
  const focused = state.panes[state.focus];
  if (!focused) return state;
  const keys = [...(state.focus === 0 ? [CHAT_TAB] : []), ...focused.tabs.map((t) => t.key)];
  if (keys.length < 2) return state;
  const at = Math.max(keys.indexOf(focused.active), 0);
  const next = keys[(at + delta + keys.length) % keys.length];
  return { ...state, open: state.open || focused.region !== "center", panes: state.panes.map((p, i) => (i === state.focus ? { ...p, active: next } : p)) };
}

export function focusPane(state: Companion, index: number): Companion {
  if (index < 0 || index >= state.panes.length || index === state.focus) return state;
  return { ...state, focus: index };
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
  const at = paneOf(state, key);
  if (at < 0) return false;
  const holder = state.panes[at];
  return holder.active === key && (holder.region === "center" || state.open);
}

export function tabLabel(tab: CompanionTab): string {
  if (tab.title) return tab.title;
  if (tab.kind === "view" && isViewId(tab.id)) return VIEW_LABELS[tab.id];
  const labels: Record<CompanionKind, string> = { main: "Main", view: "View", report: "Page", quest: "Quest", browser: "Browser", terminal: "Terminal", patch: "Patch", agent: "Agent", channel: "Channel", thread: "Thread", shell: "Terminal", agentbrowser: "Agent browser", web: "New tab" };
  return labels[tab.kind];
}

function readTabs(raw: unknown, seen: Set<string>): CompanionTab[] {
  const tabs: CompanionTab[] = [];
  const slots = new Set<string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== "object") continue;
    const { kind, id, title, target } = item as { kind?: unknown; id?: unknown; title?: unknown; target?: unknown };
    if (typeof kind !== "string" || !(COMPANION_KINDS as readonly string[]).includes(kind)) continue;
    if (kind === "patch") continue;
    const tab = makeTab(kind as CompanionKind, typeof id === "string" ? id : null, typeof title === "string" ? title : null, typeof target === "string" ? target : null);
    if (!tab || seen.has(tab.key) || seen.size >= MAX_TABS) continue;
    if (tab.kind === "web" && tab.target) {
      if (slots.has(tab.target)) continue;
      slots.add(tab.target);
    }
    seen.add(tab.key);
    tabs.push(tab.kind === "main" ? MAIN : tab);
  }
  return tabs;
}

export function companionForStorage(state: Companion): Companion {
  const panes = state.panes.map((p) => {
    const tabs = p.tabs.filter((tab) => tab.kind !== "patch");
    return { ...p, tabs, active: tabs.some((tab) => tab.key === p.active) ? p.active : CHAT_TAB };
  });
  return tidy(panes, state.focus, state.open);
}

function isRegion(value: unknown): value is DockRegion {
  return typeof value === "string" && (DOCK_REGIONS as readonly string[]).includes(value);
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
    const item = p && typeof p === "object" ? (p as { tabs?: unknown; active?: unknown; region?: unknown; column?: unknown; w?: unknown; h?: unknown; name?: unknown }) : {};
    const region = isRegion(item.region) ? item.region : ("right" as const);
    const tabs = readTabs(item.tabs, seen).filter((tab) => tab.kind !== "main" || region === "center");
    return {
      tabs,
      active: typeof item.active === "string" ? item.active : CHAT_TAB,
      region,
      column: typeof item.column === "number" && Number.isFinite(item.column) ? item.column : 0,
      w: weight(item.w),
      h: weight(item.h),
      ...(cleanTitle(item.name) ? { name: cleanTitle(item.name) } : {}),
    };
  });
  return tidy(panes, typeof fields.focus === "number" ? fields.focus : 0, fields.open === true);
}

export function renamePane(state: Companion, index: number, name: string | null): Companion {
  const target = state.panes[index];
  if (!target) return state;
  const clean = cleanTitle(name);
  if ((target.name ?? null) === clean) return state;
  return { ...state, panes: state.panes.map((p, i) => (i === index ? { ...p, name: clean } : p)) };
}

export function sideIndex(state: Companion): number {
  const focused = state.panes[state.focus];
  return focused && focused.region !== "center" ? state.focus : 0;
}

export function centerIndex(state: Companion): number {
  const focused = state.panes[state.focus];
  return focused && focused.region === "center" ? state.focus : Math.max(paneOf(state, MAIN_TAB), 0);
}

export const FULL_VIEW_LABEL = "Open in the main view";

const OWN_VIEWS = ["report", "quest", "agent", "channel"] as const;

export type OwnView = { kind: (typeof OWN_VIEWS)[number]; id: string };

export type FullView = OwnView | { kind: "center"; key: string };

export type FullViewEffects = {
  closeTab: (key: string) => void;
  moveToCenter: (key: string) => void;
  hideSideChat: () => void;
  open: (view: OwnView) => void;
};

function ownView(kind: string, id: string | null): OwnView | null {
  const own = OWN_VIEWS.find((k) => k === kind);
  return own && id ? { kind: own, id } : null;
}

export function fullViewOf(tab: CompanionTab | null | undefined): FullView | null {
  if (!tab || tab.key === MAIN_TAB || tab.kind === "main") return null;
  return ownView(tab.kind, tab.id) ?? { kind: "center", key: tab.key };
}

export function sideChatView(agentId: string | null | undefined, channelId: string | null | undefined): OwnView | null {
  if (channelId) return { kind: "channel", id: channelId };
  return agentId ? { kind: "agent", id: agentId } : null;
}

export function openFullView(tab: CompanionTab | null | undefined, effects: FullViewEffects): boolean {
  const view = fullViewOf(tab);
  if (!tab || !view) return false;
  if (view.kind === "center") effects.moveToCenter(view.key);
  else {
    effects.closeTab(tab.key);
    effects.open(view);
  }
  return true;
}

export function openSideChatFullView(view: OwnView | null, effects: FullViewEffects): boolean {
  if (!view) return false;
  effects.hideSideChat();
  effects.open(view);
  return true;
}
