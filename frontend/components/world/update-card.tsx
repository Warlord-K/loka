"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { ArrowsClockwise, Check, WarningCircle } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { desktopApi, isDesktopApp, UPDATE_EVENT, type UpdateParts, type UpdateView } from "@/lib/desktop";
import { NOTICE_MOTION, SWAP_MOTION } from "./motion";
import { Switch } from "./settings-shell";
import { BTN_PRIMARY_SM, BTN_SECONDARY_SM } from "./styles";
import { Shimmer } from "./shimmer";
import { ProgressCircle } from "./context-control";
import { TOAST_CARD, TOAST_INNER, TOAST_TILE, TOAST_WIDTH, ToastDismissButton, ToastTimedBar, useToastHold } from "./toast-kit";

const LATER_KEY = "world.update.later";
const VERSION_KEY = "world.update.version";
const PARTS_LATER_KEY = "world.update.parts.later";
const PARTS_SEEN_KEY = "world.update.parts.seen";
const RELOADED_KEY = "world.update.parts.reloaded";

function stored(storage: "local" | "session", key: string): string | null {
  try {
    return (storage === "local" ? window.localStorage : window.sessionStorage).getItem(key);
  } catch {
    return null;
  }
}

function store(storage: "local" | "session", key: string, value: string) {
  try {
    (storage === "local" ? window.localStorage : window.sessionStorage).setItem(key, value);
  } catch {}
}

function partsWorthShowing(parts: UpdateParts | null | undefined): boolean {
  if (!parts) return false;
  if (parts.state === "available") return stored("session", PARTS_LATER_KEY) !== parts.version;
  if (parts.state === "applied") return stored("local", PARTS_SEEN_KEY) !== parts.version;
  if (parts.state === "failed") return stored("session", PARTS_LATER_KEY) !== `failed ${parts.version}` || reloadPending(parts);
  return true;
}

function partNames(parts: UpdateParts): string {
  const names = parts.names.map((name) => (name === "api" ? "server" : "app"));
  return names.length > 1 ? "server and app" : names[0] ?? "app";
}

function reloadPending(parts: UpdateParts | null | undefined): boolean {
  return !!parts && parts.reload && (parts.state === "applied" || parts.state === "failed") && stored("session", RELOADED_KEY) !== parts.version;
}

function reloadForUpdate(parts: UpdateParts) {
  store("session", RELOADED_KEY, parts.version ?? "");
  window.location.reload();
}

function laterFor(version: string | null): boolean {
  try {
    return !!version && window.sessionStorage.getItem(LATER_KEY) === version;
  } catch {
    return false;
  }
}

function seenVersion(current: string): string | null {
  try {
    const seen = window.localStorage.getItem(VERSION_KEY);
    window.localStorage.setItem(VERSION_KEY, current);
    return seen;
  } catch {
    return null;
  }
}

function working(busy: number): string {
  return busy === 1 ? "1 agent is working" : `${busy} agents are working`;
}

function firstLine(notes: string | null): string | null {
  const line = notes?.split("\n").map((l) => l.replace(/^[-*#\s]+/, "").trim()).find(Boolean);
  return line ? (line.length > 140 ? `${line.slice(0, 137)}...` : line) : null;
}

export function UpdateCard() {
  const [view, setView] = useState<UpdateView | null>(null);
  const [updated, setUpdated] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isDesktopApp()) return;
    let live = true;
    void desktopApi
      .status()
      .then((status) => (status.features?.includes("updates") ? desktopApi.updateStatus() : null))
      .then((current) => {
        if (!live || !current) return;
        const seen = seenVersion(current.current);
        if (seen && seen !== current.current) setUpdated(current.current);
        if ((current.state === "ready" && !laterFor(current.version)) || current.state === "waiting" || partsWorthShowing(current.parts)) setView(current);
      })
      .catch(() => {});
    const onUpdate = (event: Event) => {
      const next = (event as CustomEvent<UpdateView>).detail;
      if (!next || (next.state === "ready" && laterFor(next.version) && !partsWorthShowing(next.parts))) return;
      setError(null);
      setHidden(false);
      setUpdated(null);
      setView(next);
    };
    window.addEventListener(UPDATE_EVENT, onUpdate);
    return () => {
      live = false;
      window.removeEventListener(UPDATE_EVENT, onUpdate);
    };
  }, []);

  const parts = view?.parts && partsWorthShowing(view.parts) && !["ready", "waiting", "installing"].includes(view.state) ? view.parts : null;
  const timedMs = parts ? 0 : updated && !view ? 8000 : view?.state === "current" ? 4000 : 0;
  const { paused, bind } = useToastHold(timedMs === 0);

  useEffect(() => {
    const pending = view?.parts;
    if (!pending || !reloadPending(pending)) return;
    const away = () => document.hidden || !document.hasFocus();
    if (away()) {
      reloadForUpdate(pending);
      return;
    }
    const onAway = () => {
      if (away()) reloadForUpdate(pending);
    };
    document.addEventListener("visibilitychange", onAway);
    window.addEventListener("blur", onAway);
    return () => {
      document.removeEventListener("visibilitychange", onAway);
      window.removeEventListener("blur", onAway);
    };
  }, [view?.parts]);

  useEffect(() => {
    if (parts?.state !== "applied" || reloadPending(parts)) return;
    const id = window.setTimeout(() => {
      store("local", PARTS_SEEN_KEY, parts.version ?? "");
      setHidden(true);
    }, 8000);
    return () => window.clearTimeout(id);
  }, [parts]);

  const live = !hidden && (view?.state === "ready" || view?.state === "waiting");
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => {
      void desktopApi
        .updateStatus()
        .then((next) => setView((v) => (v && (next.state === "ready" || next.state === "waiting") ? { ...v, busy: next.busy, state: next.state } : v)))
        .catch(() => {});
    }, 5000);
    return () => window.clearInterval(id);
  }, [live]);

  const later = () => {
    try {
      if (view?.version) window.sessionStorage.setItem(LATER_KEY, view.version);
    } catch {}
    setHidden(true);
  };

  const act = async (run: () => Promise<void>, optimistic?: UpdateView["state"]) => {
    setError(null);
    const before = view?.state;
    if (optimistic) setView((v) => (v ? { ...v, state: optimistic } : v));
    try {
      await run();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      if (before) setView((v) => (v ? { ...v, state: before } : v));
    }
  };

  const closeParts = () => {
    if (parts?.state === "available") store("session", PARTS_LATER_KEY, parts.version ?? "");
    if (parts?.state === "applied") store("local", PARTS_SEEN_KEY, parts.version ?? "");
    if (parts?.state === "failed") store("session", PARTS_LATER_KEY, `failed ${parts.version}`);
    setHidden(true);
  };

  const applyParts = async () => {
    setError(null);
    setView((v) => (v?.parts ? { ...v, parts: { ...v.parts, state: "applying", step: "Downloading the update" } } : v));
    try {
      await desktopApi.applyUpdateParts();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const setAutoParts = async (enabled: boolean) => {
    setError(null);
    setView((v) => (v ? { ...v, auto_parts: enabled } : v));
    try {
      const next = await desktopApi.setAutoUpdateParts(enabled);
      setView((v) => (v ? { ...v, auto_parts: next.auto_parts, parts: next.parts ?? v.parts } : v));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setView((v) => (v ? { ...v, auto_parts: !enabled } : v));
    }
  };

  const restart = () => act(() => desktopApi.installUpdate(), "installing");
  const whenIdle = () => act(() => desktopApi.updateWhenIdle(), "waiting");
  const stopWaiting = () => act(() => desktopApi.stopWaitingForUpdate(), "ready");

  const busy = view?.busy ?? 0;
  const show = (!!view && !hidden && (view.state !== "idle" || !!parts)) || !!updated;
  const version = view?.version ? `Loka ${view.version}` : "Loka";
  const note = firstLine(view?.notes ?? null);
  const stateKey = parts ? `parts:${parts.state}` : updated && !view ? `updated:${updated}` : view?.state ?? "idle";
  const hasActions = parts ? parts.state !== "applying" : view?.state === "ready" || view?.state === "waiting";
  const dismiss = parts ? closeParts : updated && !view ? () => setUpdated(null) : view?.state === "ready" ? later : () => setHidden(true);
  const tileTone =
    parts?.state === "applied" || (!parts && ((updated && !view) || view?.state === "current"))
      ? "bg-w-mint text-w-ok"
      : parts?.state === "failed" || (!parts && view?.state === "failed")
        ? "bg-w-rose text-w-danger"
        : parts?.state === "available" || (!parts && (view?.state === "ready" || view?.state === "waiting"))
          ? "bg-w-lemon text-w-warn"
          : "bg-w-aqua text-w-link";

  return (
    <MotionConfig reducedMotion="user">
      <div className="pointer-events-none fixed inset-x-0 top-[max(4.5rem,calc(env(safe-area-inset-top)+4rem))] z-[60] flex justify-center px-3 sm:px-4">
        <AnimatePresence>
          {show && (
            <motion.div
              key="update"
              role="status"
              aria-live="polite"
              {...NOTICE_MOTION}
              {...bind}
              className={cn(TOAST_CARD, TOAST_WIDTH)}
            >
              {view?.state !== "installing" && parts?.state !== "applying" && <ToastDismissButton onClick={dismiss} label="Close" />}
              <div className={TOAST_INNER}>
                <div className={cn("flex gap-2.5 p-2 text-left", hasActions ? "items-start" : "items-center")}>
                  <span className={cn(TOAST_TILE, "transition-colors duration-200", tileTone)}>
                    {!parts && view?.state === "downloading" ? (
                      <ProgressCircle
                        value={view.progress}
                        size={18}
                        title={view.progress != null ? `${Math.round(view.progress * 100)}% downloaded` : "Downloading update"}
                      />
                    ) : parts ? (
                      parts.state === "applied" ? <Check size={16} weight="bold" aria-hidden /> : parts.state === "failed" ? <WarningCircle size={16} weight="duotone" aria-hidden /> : <ArrowsClockwise size={16} weight="duotone" aria-hidden />
                    ) : (updated && !view) || view?.state === "current" ? (
                      <Check size={16} weight="bold" aria-hidden />
                    ) : view?.state === "failed" ? (
                      <WarningCircle size={16} weight="duotone" aria-hidden />
                    ) : (
                      <ArrowsClockwise size={16} weight="duotone" aria-hidden />
                    )}
                  </span>
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div key={stateKey} {...SWAP_MOTION} className="min-w-0 flex-1 py-0.5 leading-tight">
                      {parts && <PartsBody parts={parts} auto={!!view?.auto_parts} error={error} onApply={applyParts} onLater={closeParts} onAuto={setAutoParts} />}
                      {!parts && updated && !view && (
                        <>
                          <p className="truncate text-w-sm font-semibold leading-snug text-w-strong">{`Updated to Loka ${updated}`}</p>
                          <p className="truncate text-w-xs leading-snug text-w-muted">Agents pick up automatically</p>
                        </>
                      )}
                      {!parts && view?.state === "checking" && (
                        <Shimmer className="block truncate text-w-sm font-semibold leading-snug">Checking for updates</Shimmer>
                      )}
                      {!parts && view?.state === "downloading" && (
                        <>
                          <p className="flex min-w-0 items-baseline gap-1.5">
                            <span className="truncate text-w-sm font-semibold leading-snug text-w-strong">{version}</span>
                            <Shimmer className="shrink-0 text-w-xs font-medium">Downloading</Shimmer>
                          </p>
                          <p className="truncate text-w-xs leading-snug text-w-muted">
                            {view.progress != null ? `${Math.round(view.progress * 100)}% downloaded` : "Fetching update"}
                          </p>
                        </>
                      )}
                      {!parts && view?.state === "installing" && (
                        <>
                          <p className="flex min-w-0 items-baseline gap-1.5">
                            <span className="truncate text-w-sm font-semibold leading-snug text-w-strong">{version}</span>
                            <Shimmer className="shrink-0 text-w-xs font-medium">Installing</Shimmer>
                          </p>
                          <p className="truncate text-w-xs leading-snug text-w-muted">{busy > 0 ? "Pausing agents briefly before restart" : "Restarting Loka"}</p>
                        </>
                      )}
                      {!parts && view?.state === "current" && (
                        <p className="truncate text-w-sm font-medium leading-snug text-w-strong">{`Up to date (${view.current})`}</p>
                      )}
                      {!parts && view?.state === "failed" && (
                        <>
                          <p className="truncate text-w-sm font-semibold leading-snug text-w-strong">Update check failed</p>
                          {view.error && <p className="truncate text-w-xs leading-snug text-w-muted">{view.error}</p>}
                        </>
                      )}
                      {!parts && view?.state === "waiting" && (
                        <>
                          <p className="flex min-w-0 items-baseline gap-1.5">
                            <span className="truncate text-w-sm font-semibold leading-snug text-w-strong">{`Restarting for ${version}`}</span>
                            <Shimmer className="shrink-0 text-w-xs font-medium">Waiting</Shimmer>
                          </p>
                          <p className="truncate text-w-xs leading-snug text-w-muted">{busy > 0 ? working(busy) : "Almost there"}</p>
                          {error && <p role="alert" className="mt-1 text-w-xs text-w-danger">{error}</p>}
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <button type="button" onClick={() => void restart()} className={BTN_PRIMARY_SM}>
                              Restart now
                            </button>
                            <button type="button" onClick={() => void stopWaiting()} className={BTN_SECONDARY_SM}>
                              Not yet
                            </button>
                          </div>
                        </>
                      )}
                      {!parts && view?.state === "ready" && (
                        <>
                          <p className="truncate text-w-sm font-semibold leading-snug text-w-strong">{`${version} is ready`}</p>
                          <p className="mt-0.5 text-w-xs leading-snug text-w-muted">
                            {busy > 0
                              ? `${working(busy)}. Restarting pauses them briefly and they pick up where they left off.`
                              : note ?? "Restart to finish updating. It takes a few seconds."}
                          </p>
                          {error && <p role="alert" className="mt-1 text-w-xs text-w-danger">{error}</p>}
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <button type="button" onClick={() => void restart()} className={BTN_PRIMARY_SM}>
                              Restart now
                            </button>
                            {busy > 0 ? (
                              <button type="button" onClick={() => void whenIdle()} className={BTN_SECONDARY_SM}>
                                When they finish
                              </button>
                            ) : (
                              <button type="button" onClick={later} className={BTN_SECONDARY_SM}>
                                Later
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
                {timedMs > 0 && (
                  <ToastTimedBar
                    durationMs={timedMs}
                    paused={paused}
                    resetKey={stateKey}
                    onExpire={dismiss}
                  />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

function PartsBody({
  parts,
  auto,
  error,
  onApply,
  onLater,
  onAuto,
}: {
  parts: UpdateParts;
  auto: boolean;
  error: string | null;
  onApply: () => void;
  onLater: () => void;
  onAuto: (enabled: boolean) => void;
}) {
  const what = partNames(parts);
  const autoRow = (
    <label className="mt-3 flex items-center justify-between gap-3 text-w-xs text-w-text2">
      <span>Update the server and app on their own</span>
      <Switch checked={auto} onChange={onAuto} label="Update the server and app on their own" />
    </label>
  );
  if (parts.state === "applying") {
    return (
      <>
        <Shimmer className="text-w-sm font-semibold">{parts.step ?? `Updating the ${what}`}</Shimmer>
        <p className="mt-1 text-w-xs text-w-text2">Your agents keep working while it updates.</p>
      </>
    );
  }
  if (parts.state === "applied") {
    return (
      <>
        <p className="text-w-sm font-semibold text-w-strong">{`Updated the ${what} in place`}</p>
        <p className="mt-1 text-w-xs text-w-text2">
          {reloadPending(parts) ? "Your agents kept working. Loka reloads this window when you switch away." : "Your agents kept working."}
        </p>
        {reloadPending(parts) && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => reloadForUpdate(parts)} className={BTN_PRIMARY_SM}>
              Reload now
            </button>
          </div>
        )}
      </>
    );
  }
  if (parts.state === "failed") {
    return (
      <>
        <p className="text-w-sm font-semibold text-w-strong">{`Could not update the ${what} in place`}</p>
        {(parts.error || error) && <p role="alert" className="mt-1 line-clamp-4 text-w-xs text-w-muted">{parts.error ?? error}</p>}
        {reloadPending(parts) && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => reloadForUpdate(parts)} className={BTN_PRIMARY_SM}>
              Reload now
            </button>
          </div>
        )}
      </>
    );
  }
  const note = firstLine(parts.notes);
  return (
    <>
      <p className="text-w-sm font-semibold text-w-strong">{parts.version ? `Loka ${parts.version} is ready` : "A Loka update is ready"}</p>
      <p className="mt-1 text-w-xs text-w-text2">{`It updates the ${what} without stopping your agents.`}</p>
      {note && <p className="mt-1 text-w-xs text-w-muted">{note}</p>}
      {error && <p role="alert" className="mt-1 text-w-xs text-w-danger">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onApply} className={BTN_PRIMARY_SM}>
          Update now
        </button>
        <button type="button" onClick={onLater} className={BTN_SECONDARY_SM}>
          Later
        </button>
      </div>
      {autoRow}
    </>
  );
}
