import { SOLO } from "./edition.ts";

export const FACTORY_RESET_WORD = "RESET";

export const FACTORY_RESET_CONNECTIONS_LABEL =
  "Also wipe API keys and connected accounts (GitHub, Slack, Linear, Google, Notion)";

export const FACTORY_RESET_WIPED: readonly string[] = [
  "Active runs and pending work are stopped immediately.",
  "All agents, chats, channels, teams and tasks.",
  "All pages, workspaces, to-dos, notes and uploaded files.",
  "All rules, command rules, skills, schedules, watches and feeds.",
];

export const FACTORY_RESET_KEPT: readonly string[] = SOLO
  ? [
      "Your profile and app settings.",
      "This Mac and its connection to Loka.",
      "Your API keys and connected accounts unless you check the option below.",
    ]
  : [
      "Your sign-in account, email and password.",
      "Your billing and subscription.",
      "Your paired devices.",
      "Your API keys and connected accounts unless you check the option below.",
    ];

export interface FactoryResetResult {
  reset: true;
  org_id: string;
  agents_removed: number;
  runs_stopped: number;
  wipe_connections_and_keys: boolean;
}

export interface FactoryResetModalState {
  open: boolean;
  typed: string;
  wipeConnectionsAndKeys: boolean;
  busy: boolean;
  error: string | null;
}

export function initialFactoryResetState(): FactoryResetModalState {
  return {
    open: false,
    typed: "",
    wipeConnectionsAndKeys: false,
    busy: false,
    error: null,
  };
}

export function canConfirmFactoryReset(typed: string, busy: boolean): boolean {
  return !busy && typed === FACTORY_RESET_WORD;
}

export function buildFactoryResetPayload(
  typed: string,
  wipeConnectionsAndKeys: boolean,
): { confirm: string; wipe_connections_and_keys: boolean } {
  return {
    confirm: typed,
    wipe_connections_and_keys: Boolean(wipeConnectionsAndKeys),
  };
}

let localResetInFlight = false;

export function markLocalFactoryResetInFlight(active: boolean): void {
  localResetInFlight = active;
}

export function isLocalFactoryResetInFlight(): boolean {
  return localResetInFlight;
}

export interface WorkspaceResetEventLike {
  actor_user_id?: string | null;
  payload?: Record<string, unknown> | null;
}

export function workspaceResetActorId(ev: WorkspaceResetEventLike): string | null {
  if (typeof ev.actor_user_id === "string" && ev.actor_user_id.length > 0) return ev.actor_user_id;
  const fromPayload = ev.payload?.actor_user_id;
  return typeof fromPayload === "string" && fromPayload.length > 0 ? fromPayload : null;
}

export function shouldRunLocalDesktopReset(
  ev: WorkspaceResetEventLike,
  currentUserId: string | null | undefined,
): boolean {
  const actorId = workspaceResetActorId(ev);
  return Boolean(actorId && currentUserId && actorId === currentUserId);
}

export async function factoryResetWorkspace(
  wipeConnectionsAndKeys: boolean,
  fetcher: typeof fetch = fetch,
): Promise<FactoryResetResult> {
  const res = await fetcher("/api/world/factory-reset", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildFactoryResetPayload(FACTORY_RESET_WORD, wipeConnectionsAndKeys)),
  });
  if (res.ok) return (await res.json()) as FactoryResetResult;
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(data.error || `Could not reset this workspace (${res.status}).`);
}

export async function clearClientCachesForReset(queryClient?: { clear(): void }): Promise<void> {
  try {
    queryClient?.clear();
  } catch {}
  try {
    localStorage.clear();
  } catch {}
  try {
    sessionStorage.clear();
  } catch {}
  try {
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch {}
  try {
    if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
      const databases = await indexedDB.databases();
      await Promise.all(
        databases.map((db) => {
          if (!db.name) return Promise.resolve();
          const { promise, resolve } = Promise.withResolvers<void>();
          const req = indexedDB.deleteDatabase(db.name);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
          return promise;
        }),
      );
    }
  } catch {}
}
