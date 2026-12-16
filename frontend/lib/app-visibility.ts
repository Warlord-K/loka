import { useSyncExternalStore } from "react";

export const WINDOW_OCCLUSION_EVENT = "loka:window-occlusion";

type OcclusionWindow = Window & {
  __lokaWindowOccluded?: boolean;
};

const listeners = new Set<() => void>();
let lastVisible: boolean | null = null;

export function isWindowOccluded(): boolean {
  return typeof window !== "undefined" && (window as OcclusionWindow).__lokaWindowOccluded === true;
}

export function isAppVisible(): boolean {
  if (typeof document !== "undefined" && document.hidden) return false;
  return !isWindowOccluded();
}

const serverVisible = () => true;

function emitIfChanged(): void {
  const next = isAppVisible();
  if (next === lastVisible) return;
  lastVisible = next;
  for (const listener of Array.from(listeners)) listener();
}

function onWindowOcclusion(event: Event): void {
  const detail = (event as CustomEvent<{ occluded?: unknown }>).detail;
  if (typeof window !== "undefined" && typeof detail?.occluded === "boolean") {
    (window as OcclusionWindow).__lokaWindowOccluded = detail.occluded;
  }
  emitIfChanged();
}

export function subscribeAppVisibility(listener: () => void): () => void {
  if (typeof document === "undefined" && typeof window === "undefined") {
    return () => {};
  }
  if (listeners.size === 0) {
    lastVisible = isAppVisible();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", emitIfChanged);
    }
    if (typeof window !== "undefined") {
      window.addEventListener(WINDOW_OCCLUSION_EVENT, onWindowOcclusion);
    }
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      lastVisible = null;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", emitIfChanged);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener(WINDOW_OCCLUSION_EVENT, onWindowOcclusion);
      }
    }
  };
}

export function useAppVisible(): boolean {
  return useSyncExternalStore(subscribeAppVisibility, isAppVisible, serverVisible);
}
