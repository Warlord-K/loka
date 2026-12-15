"use client";

import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_DARK_PALETTE, readDarkPalette, setDarkPalette, THEME_CHANGE_EVENT, THEME_KEY, type DarkPalette } from "@/lib/theme";

export type ThemeMode = "system" | "light" | "dark";

function readMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  return () => window.removeEventListener(THEME_CHANGE_EVENT, onChange);
}

export function useThemeMode(): [ThemeMode, (mode: ThemeMode) => void] {
  const mode = useSyncExternalStore<ThemeMode>(subscribe, readMode, () => "system");
  const setMode = useCallback((next: ThemeMode) => {
    try {
      if (next === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {}
    (window as unknown as { __worldTheme?: () => void }).__worldTheme?.();
  }, []);
  return [mode, setMode];
}

export function useDarkPalette(): [DarkPalette, (palette: DarkPalette) => void] {
  return [useSyncExternalStore<DarkPalette>(subscribe, readDarkPalette, () => DEFAULT_DARK_PALETTE), setDarkPalette];
}
