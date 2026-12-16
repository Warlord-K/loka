import { isAppVisible, subscribeAppVisibility } from "./app-visibility.ts";

export function pollWhileVisible(load: () => void, everyMs: number): () => void {
  let last = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (delayMs: number) => {
    clearTimer();
    if (stopped || !isAppVisible()) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped || !isAppVisible()) return;
      if (Date.now() - last >= everyMs - 1000) {
        last = Date.now();
        load();
      }
      schedule(everyMs);
    }, Math.max(0, delayMs));
  };

  const onVisibleOrFocus = () => {
    if (stopped) return;
    if (!isAppVisible()) {
      clearTimer();
      return;
    }
    const elapsed = Date.now() - last;
    if (elapsed >= Math.min(everyMs, 10_000)) {
      last = Date.now();
      load();
      schedule(everyMs);
    } else if (timer === null) {
      schedule(everyMs - elapsed);
    }
  };

  if (isAppVisible()) schedule(everyMs);
  const unsubscribe = subscribeAppVisibility(onVisibleOrFocus);
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onVisibleOrFocus);
  }
  return () => {
    stopped = true;
    clearTimer();
    unsubscribe();
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", onVisibleOrFocus);
    }
  };
}
