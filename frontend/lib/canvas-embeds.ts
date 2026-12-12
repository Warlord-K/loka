export type EmbedKind = "terminal" | "quest" | "browser" | "web";

export type CanvasEmbed = { kind: EmbedKind; target: string };

export type EmbedSpec = { label: string; pick: string; size: { w: number; h: number }; placeable: boolean; keeps: boolean };

export const EMBEDS: Record<EmbedKind, EmbedSpec> = {
  terminal: { label: "Terminal", pick: "A live shell on one of your devices", size: { w: 560, h: 340 }, placeable: true, keeps: true },
  quest: { label: "Task", pick: "A task's checklist and progress, live", size: { w: 380, h: 300 }, placeable: true, keeps: false },
  browser: { label: "Agent browser", pick: "What an agent's browser shows, live", size: { w: 640, h: 420 }, placeable: true, keeps: true },
  web: { label: "Web browser", pick: "A live web page right on the workspace", size: { w: 640, h: 460 }, placeable: true, keeps: true },
};
export const EMBED_KINDS = Object.keys(EMBEDS) as EmbedKind[];

export const PLACEABLE_EMBEDS = EMBED_KINDS.filter((kind) => EMBEDS[kind].placeable);

export const EMBED_DRAG = "application/x-loka-embed";

export function readEmbed(raw: unknown): CanvasEmbed | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, target } = raw as { kind?: unknown; target?: unknown };
  if (typeof kind !== "string" || typeof target !== "string" || !target.trim()) return null;
  return EMBED_KINDS.includes(kind as EmbedKind) ? { kind: kind as EmbedKind, target: target.trim() } : null;
}

export function terminalTarget(device: string, shell: string | null = null): string {
  return shell ? `${device}/${shell}` : device;
}

export function parseTerminalTarget(target: string): { device: string; shell: string | null } | null {
  const [device, shell, extra] = target.split("/");
  if (extra !== undefined || !/^[0-9a-f-]{32,36}$/i.test(device ?? "")) return null;
  if (shell !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(shell)) return null;
  return { device, shell: shell ?? null };
}

export function browserTarget(agent: string, quest: string | null = null): string {
  return quest ? `${agent}/${quest}` : agent;
}

export function parseBrowserTarget(target: string): { agent: string; quest: string | null } | null {
  const [agent, quest, extra] = target.split("/");
  if (extra !== undefined || !/^[0-9a-f-]{32,36}$/i.test(agent ?? "")) return null;
  if (quest !== undefined && !/^[0-9a-f-]{8,36}$/i.test(quest)) return null;
  return { agent, quest: quest ?? null };
}

export const MAX_WEB_URL = 2048;

export function parseWebTarget(target: string): { url: string; host: string; path: string; secure: boolean } | null {
  const raw = target.trim();
  if (!raw || raw.length > MAX_WEB_URL) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  const url = parsed.toString();
  if (url.length > MAX_WEB_URL) return null;
  const host = parsed.host.replace(/^www\./, "");
  const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  return { url, host, path: path === "/" ? "" : path, secure: parsed.protocol === "https:" };
}

export function normalizeWebInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_WEB_URL || /\s/.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) return parseWebTarget(trimmed)?.url ?? null;
  const lower = trimmed.toLowerCase();
  const local = lower === "localhost" || lower.startsWith("localhost:") || lower.startsWith("localhost/") || lower.startsWith("127.0.0.1") || lower.startsWith("[::1]");
  if (!local && /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[a-z0-9.-]+:\d+(?:\/|$)/i.test(trimmed)) return null;
  const candidate = `${local ? "http://" : "https://"}${trimmed}`;
  const parsed = parseWebTarget(candidate);
  if (!parsed) return null;
  if (!local && !parsed.host.includes(".")) return null;
  return parsed.url;
}

export type TileProblemKind = "no_device" | "offline" | "no_browser" | "busy" | "gone" | "failed";

export type TileProblem = { kind: TileProblemKind; title: string; line: string; retry: boolean };

const TILE_PROBLEMS: Record<string, { kind: TileProblemKind; title: string; retry: boolean }> = {
  no_device: { kind: "no_device", title: "No device", retry: true },
  device_offline: { kind: "offline", title: "Device offline", retry: true },
  no_browser_view: { kind: "no_browser", title: "No browser", retry: true },
  device_busy: { kind: "busy", title: "Device busy", retry: true },
  not_found: { kind: "gone", title: "Not available", retry: false },
  not_owner: { kind: "gone", title: "Not yours to watch", retry: false },
};

export function tileProblem(code: string | null | undefined, message: string | null | undefined): TileProblem {
  const known = (code && TILE_PROBLEMS[code]) || { kind: "failed" as const, title: "Could not connect", retry: true };
  const line = message?.replace(/\s+/g, " ").trim() || "Could not open this browser view.";
  return { ...known, line };
}

export const BROWSER_ENDED = "Browser closed";

export const BROWSER_REST_MS = 90_000;

export function collapseKey(reportId: string): string {
  return `world.canvas.collapsed.${reportId}`;
}

export const MAX_COLLAPSED = 200;

export function readCollapsed(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const list = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 80).slice(-MAX_COLLAPSED) : []);
  } catch {
    return new Set();
  }
}

export function toggleCollapsed(collapsed: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(collapsed);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function writeCollapsed(collapsed: ReadonlySet<string>): string {
  return JSON.stringify([...collapsed].slice(-MAX_COLLAPSED));
}

export function shownHeight(h: number, collapsed: boolean, bar: number): number {
  return collapsed ? Math.min(h, Math.max(bar, 1)) : h;
}

export function barHeight(rootFontPx: number): number {
  const root = Number.isFinite(rootFontPx) && rootFontPx > 0 ? rootFontPx : 16;
  return Math.ceil(root * 2 + 4);
}

type PinTarget = { id: string; pin: (drop: EmbedDrop) => void; accepts: (kind: EmbedKind) => boolean };

const pinTargets: PinTarget[] = [];
const pinListeners = new Set<() => void>();

export function offerPinTarget(id: string, pin: (drop: EmbedDrop) => void, accepts: (kind: EmbedKind) => boolean = () => true): () => void {
  const entry = { id, pin, accepts };
  const at = pinTargets.findIndex((t) => t.id === id);
  if (at >= 0) pinTargets.splice(at, 1);
  pinTargets.push(entry);
  pinListeners.forEach((fn) => fn());
  return () => {
    const i = pinTargets.indexOf(entry);
    if (i < 0) return;
    pinTargets.splice(i, 1);
    pinListeners.forEach((fn) => fn());
  };
}

export function pinTargetId(kind?: EmbedKind): string | null {
  for (let i = pinTargets.length - 1; i >= 0; i--) {
    if (!kind || pinTargets[i].accepts(kind)) return pinTargets[i].id;
  }
  return null;
}

export function pinToWorkspace(drop: EmbedDrop, id?: string): boolean {
  if (!EMBEDS[drop.embed.kind].placeable) return false;
  if (drop.embed.kind === "web" && !parseWebTarget(drop.embed.target)) return false;
  for (let i = pinTargets.length - 1; i >= 0; i--) {
    const target = pinTargets[i];
    if (id && target.id !== id) continue;
    if (!target.accepts(drop.embed.kind)) continue;
    target.pin(drop);
    return true;
  }
  return false;
}
export function watchPinTargets(fn: () => void): () => void {
  pinListeners.add(fn);
  return () => pinListeners.delete(fn);
}

export type EmbedSight = { mounted: boolean; onScreen: boolean; pageVisible: boolean };

export function embedLive(sight: EmbedSight): boolean {
  return sight.mounted && sight.onScreen && sight.pageVisible;
}

export type BodyMode = "kept" | "shown" | "paused";

export function bodyMode(kind: EmbedKind, live: boolean): BodyMode {
  if (EMBEDS[kind].keeps) return "kept";
  return live ? "shown" : "paused";
}

export type StageEntry = { key: string; kind: EmbedKind };

export function stagePlan(started: ReadonlySet<string>, present: readonly StageEntry[]): { keep: string[]; gone: string[] } {
  const kept = new Set(present.filter((e) => EMBEDS[e.kind].keeps).map((e) => e.key));
  return { keep: [...started].filter((key) => kept.has(key)), gone: [...started].filter((key) => !kept.has(key)) };
}

export function startsShellBySelf(by: string | undefined): boolean {
  return by === "person";
}

export function orphanKeys(stored: readonly string[], prefix: string, present: ReadonlySet<string>): string[] {
  return stored.filter((key) => key.startsWith(prefix) && !present.has(key.slice(prefix.length)));
}

export const MIN_SCREEN_SCALE = 0.25;
export const MAX_SCREEN_SCALE = 4;

export function screenScale(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return Math.min(MAX_SCREEN_SCALE, Math.max(MIN_SCREEN_SCALE, zoom));
}

export type EmbedRun = { live: boolean; round: number };

export function nextRun(prev: EmbedRun, live: boolean): EmbedRun {
  if (live === prev.live) return prev;
  return { live, round: live ? prev.round + 1 : prev.round };
}

export type Box = { x: number; y: number; w: number; h: number };

export function embedBox(kind: EmbedKind, center: { x: number; y: number }, index = 0): Box {
  const { w, h } = EMBEDS[kind].size;
  return { x: Math.round(center.x - w / 2 + index * (w + 32)), y: Math.round(center.y - h / 2), w, h };
}

export type EmbedDrop = { embed: CanvasEmbed; caption?: string };

export function embedDragData(embed: CanvasEmbed, caption?: string): string {
  return JSON.stringify(caption ? { embed, caption: caption.slice(0, 400) } : { embed });
}

export function readEmbedDrag(data: string | null | undefined): EmbedDrop | null {
  if (!data) return null;
  try {
    const parsed = JSON.parse(data) as { embed?: unknown; caption?: unknown };
    const embed = readEmbed(parsed.embed);
    if (!embed || !EMBEDS[embed.kind].placeable) return null;
    if (embed.kind === "web") {
      const safe = parseWebTarget(embed.target);
      if (!safe) return null;
      embed.target = safe.url;
    }
    return typeof parsed.caption === "string" && parsed.caption.trim() ? { embed, caption: parsed.caption.trim().slice(0, 400) } : { embed };
  } catch {
    return null;
  }
}

export function embedItem(drop: EmbedDrop, center: { x: number; y: number }, index = 0) {
  return { kind: "embed" as const, embed: drop.embed, ...(drop.caption ? { caption: drop.caption } : {}), ...embedBox(drop.embed.kind, center, index) };
}

export type StepLike = { title: string; status: string; position?: number };

export function currentStep<T extends StepLike>(steps: readonly T[]): T | null {
  const ordered = [...steps].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  return ordered.find((s) => s.status === "active") ?? ordered.find((s) => s.status === "pending") ?? null;
}

export type ProgressEvent = { type: string; run_id?: string | null; payload?: Record<string, unknown> | null };

export function runProgress(event: ProgressEvent, runId: string | null): string | null {
  if (event.type !== "agent.progress" || !runId) return null;
  const run = event.run_id ?? (typeof event.payload?.run_id === "string" ? event.payload.run_id : null);
  const text = event.payload?.text;
  return run === runId && typeof text === "string" && text.trim() ? text : null;
}

export const LOG_TAIL = 4;

export function pushTail(tail: readonly string[], line: string, max = LOG_TAIL): string[] {
  const clean = line.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!clean || tail[tail.length - 1] === clean) return tail as string[];
  return [...tail, clean].slice(-max);
}

export interface EmbedNodeLike {
  parentElement: unknown;
  remove(): void;
}

export interface EmbedPlace<N> {
  appendChild(node: N): unknown;
}

export interface EmbedSlots<N> {
  node(key: string): N;
  attach(key: string, here: EmbedPlace<N>): () => void;
  drop(key: string): void;
  clear(): void;
}

export function embedSlots<N extends EmbedNodeLike>(make: () => N, park: (node: N) => void): EmbedSlots<N> {
  const nodes = new Map<string, N>();
  const node = (key: string) => {
    const known = nodes.get(key);
    if (known) return known;
    const made = make();
    park(made);
    nodes.set(key, made);
    return made;
  };
  return {
    node,
    attach(key, here) {
      const made = node(key);
      if (made.parentElement !== here) here.appendChild(made);
      return () => {
        if (made.parentElement === here) park(made);
      };
    },
    drop(key) {
      nodes.get(key)?.remove();
      nodes.delete(key);
    },
    clear() {
      nodes.forEach((made) => made.remove());
      nodes.clear();
    },
  };
}
