import { useSyncExternalStore } from "react";

const FONT_EVENT = "world:terminal-font";

function watchFont(listener: () => void) {
  window.addEventListener(FONT_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(FONT_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useTerminalFont(userId: string | null) {
  const key = `world.terminalFont.${userId ?? "anon"}`;
  const font = useSyncExternalStore(watchFont, () => {
    try {
      return window.localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  }, () => "");
  const setFont = (family: string) => {
    try {
      if (family) window.localStorage.setItem(key, family);
      else window.localStorage.removeItem(key);
    } catch {
      return;
    }
    window.dispatchEvent(new Event(FONT_EVENT));
  };
  return [font, setFont] as const;
}
