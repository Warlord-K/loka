export const HERE_TTL_MS = 45_000;
export const HERE_BEAT_MS = 20_000;
export const AGENT_HERE_MS = 30_000;
export const SEED_TAB = "seed:";
const PRESENCE = "presence.canvas";
const TAB = /^[A-Za-z0-9-]{1,40}$/;

export interface HerePerson {
  userId: string;
  name: string;
  image: string | null;
  tabs: ReadonlyMap<string, number>;
}

export type Roster = ReadonlyMap<string, HerePerson>;

export interface HereSignal {
  userId: string;
  tab: string;
  name: string | null;
  image: string | null;
  leaving: boolean;
}

export interface HereShown {
  userId: string;
  name: string;
  image: string | null;
  tabs: number;
}

interface SignalLike {
  type: string;
  payload: Record<string, unknown>;
  replayed?: boolean;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function newTabId(random: (bytes: Uint8Array) => void = (bytes) => void crypto.getRandomValues(bytes)): string {
  const bytes = new Uint8Array(12);
  random(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function presenceSignal(event: SignalLike, reportId: string, meId: string | null): HereSignal | null {
  if (event.replayed || event.type !== PRESENCE || event.payload.report_id !== reportId) return null;
  const userId = text(event.payload.user_id);
  if (!userId || userId === meId) return null;
  const tab = typeof event.payload.tab === "string" && TAB.test(event.payload.tab) ? event.payload.tab : "default";
  return { userId, tab, name: text(event.payload.name), image: text(event.payload.image), leaving: event.payload.leaving === true };
}

function seedTabs(raw: unknown, at: number): Map<string, number> {
  const tabs = new Map<string, number>();
  if (Array.isArray(raw)) raw.filter((t): t is string => typeof t === "string" && TAB.test(t)).forEach((t) => tabs.set(t, at));
  const count = typeof raw === "number" && Number.isFinite(raw) ? Math.min(Math.max(1, Math.floor(raw)), 8) : 1;
  if (!tabs.size) for (let i = 0; i < count; i += 1) tabs.set(`${SEED_TAB}${i}`, at);
  return tabs;
}

export function seedRoster(roster: Roster, rows: unknown, meId: string | null, now: number): Roster {
  if (!Array.isArray(rows)) return roster;
  const next = new Map(roster);
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const userId = text(r.user_id);
    if (!userId || userId === meId) continue;
    const seen = typeof r.last_seen === "string" ? Date.parse(r.last_seen) : NaN;
    const age = Number.isFinite(seen) ? Math.min(Math.max(0, now - seen), HERE_TTL_MS) : 0;
    const at = now - age;
    const prev = next.get(userId);
    const tabs = new Map(prev?.tabs ?? []);
    seedTabs(r.tabs, at).forEach((t, id) => tabs.set(id, Math.max(t, tabs.get(id) ?? 0)));
    next.set(userId, { userId, name: text(r.name) ?? prev?.name ?? "Someone", image: text(r.image) ?? prev?.image ?? null, tabs });
  }
  return next;
}

export function hearPresence(roster: Roster, signal: HereSignal, now: number): Roster {
  const prev = roster.get(signal.userId);
  const tabs = new Map([...(prev?.tabs ?? [])].filter(([id]) => !id.startsWith(SEED_TAB)));
  if (signal.leaving) tabs.delete(signal.tab);
  else tabs.set(signal.tab, now);
  const next = new Map(roster);
  if (!tabs.size) {
    if (!prev) return roster;
    next.delete(signal.userId);
    return next;
  }
  next.set(signal.userId, { userId: signal.userId, name: signal.name ?? prev?.name ?? "Someone", image: signal.image ?? prev?.image ?? null, tabs });
  return next;
}

export function forgetPerson(roster: Roster, userId: string): Roster {
  if (!roster.has(userId)) return roster;
  const next = new Map(roster);
  next.delete(userId);
  return next;
}

export function pruneRoster(roster: Roster, now: number): Roster {
  let changed = false;
  const next = new Map<string, HerePerson>();
  roster.forEach((person, id) => {
    const tabs = new Map([...person.tabs].filter(([, at]) => now - at < HERE_TTL_MS));
    if (tabs.size !== person.tabs.size) changed = true;
    if (tabs.size) next.set(id, tabs.size === person.tabs.size ? person : { ...person, tabs });
  });
  return changed ? next : roster;
}

export function rosterList(roster: Roster): HereShown[] {
  return [...roster.values()]
    .map((p) => ({ userId: p.userId, name: p.name, image: p.image, tabs: p.tabs.size }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}

export function nextExpiry(roster: Roster, now: number): number | null {
  let soonest: number | null = null;
  roster.forEach((p) => p.tabs.forEach((at) => {
    const left = Math.max(0, HERE_TTL_MS - (now - at));
    soonest = soonest === null ? left : Math.min(soonest, left);
  }));
  return soonest;
}

export function activeAgents(seen: ReadonlyMap<string, number>, now: number): string[] {
  return [...seen].filter(([, at]) => now - at < AGENT_HERE_MS).sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

export function hereLabel(people: { name: string }[]): string {
  if (!people.length) return "Nobody else is here";
  const names = people.map((p) => p.name);
  if (names.length <= 3) return `Here now: ${names.join(", ")}`;
  return `Here now: ${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}
