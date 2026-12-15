export type PresenceSurface = "web" | "desktop";
export type PresenceScopeKind = "agent" | "channel";

export interface PresencePayload {
  surface: PresenceSurface;
  focused: boolean;
  scope_kind?: PresenceScopeKind;
  scope_id?: string;
}

export type PresenceTimer = unknown;

export interface PresenceEmitterOptions {
  send: (payload: PresencePayload) => void | Promise<unknown>;
  now?: () => number;
  minIntervalMs?: number;
  setTimer?: (fn: () => void, ms: number) => PresenceTimer;
  clearTimer?: (id: PresenceTimer) => void;
}

export interface PresenceEmitter {
  emit: (payload: PresencePayload) => void;
  dispose: () => void;
}

export const PRESENCE_THROTTLE_MS = 15_000;

export function buildPresencePayload(
  surface: PresenceSurface,
  focused: boolean,
  scopeKind?: PresenceScopeKind | null,
  scopeId?: string | null,
): PresencePayload {
  const payload: PresencePayload = { surface, focused };
  if (scopeKind && scopeId) {
    payload.scope_kind = scopeKind;
    payload.scope_id = scopeId;
  }
  return payload;
}

export function createPresenceEmitter(options: PresenceEmitterOptions): PresenceEmitter {
  const {
    send,
    now = () => Date.now(),
    minIntervalMs = PRESENCE_THROTTLE_MS,
    setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimer = (id) => globalThis.clearTimeout(id as number),
  } = options;

  let lastSentAt = -Infinity;
  let pending: PresencePayload | null = null;
  let timer: PresenceTimer | null = null;

  const fire = (payload: PresencePayload) => {
    lastSentAt = now();
    try {
      const result = send(payload);
      if (result && typeof (result as Promise<unknown>).catch === "function") {
        void (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      return;
    }
  };

  const emit = (payload: PresencePayload) => {
    const elapsed = now() - lastSentAt;
    if (elapsed >= minIntervalMs) {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      pending = null;
      fire(payload);
      return;
    }
    pending = payload;
    if (timer === null) {
      const delay = Math.max(0, minIntervalMs - elapsed);
      timer = setTimer(() => {
        timer = null;
        const next = pending;
        pending = null;
        if (next) fire(next);
      }, delay);
    }
  };

  const dispose = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    pending = null;
  };

  return { emit, dispose };
}

let activeSurface: PresenceSurface = "web";
let activeEnabled = false;

const defaultEmitter = createPresenceEmitter({
  send: (payload) => {
    if (typeof fetch !== "function") return;
    return fetch("/api/world/presence", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    })
      .then(() => undefined)
      .catch(() => undefined);
  },
});

export function configureWorldPresence(enabled: boolean, surface: PresenceSurface) {
  activeEnabled = enabled;
  activeSurface = surface;
  if (!enabled) defaultEmitter.dispose();
}

export function emitWorldPresence(
  focused: boolean,
  scopeKind?: PresenceScopeKind | null,
  scopeId?: string | null,
) {
  if (!activeEnabled) return;
  defaultEmitter.emit(buildPresencePayload(activeSurface, focused, scopeKind, scopeId));
}

export function notifyPresenceMessageSent(scopeKind: PresenceScopeKind, scopeId: string) {
  if (!activeEnabled || !scopeId) return;
  const focused = typeof document === "undefined" ? true : document.visibilityState === "visible";
  defaultEmitter.emit(buildPresencePayload(activeSurface, focused, scopeKind, scopeId));
}

export function disposeWorldPresence() {
  defaultEmitter.dispose();
}
