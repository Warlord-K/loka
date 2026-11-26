"use client";

import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export function browserOnline() {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export function useOnline() {
  return useSyncExternalStore(subscribe, browserOnline, () => true);
}

export function waitForOnline(timeoutMs: number) {
  return new Promise<boolean>((resolve) => {
    if (browserOnline()) return resolve(true);
    const done = (value: boolean) => {
      window.removeEventListener("online", onOnline);
      window.clearTimeout(timer);
      resolve(value);
    };
    const onOnline = () => done(true);
    const timer = window.setTimeout(() => done(false), timeoutMs);
    window.addEventListener("online", onOnline);
  });
}

export const OFFLINE_WAIT_MS = 120_000;
export const SLOW_SEND_MS = 4_000;
