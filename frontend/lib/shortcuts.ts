export const SHORTCUT_ACTIONS = [
  { id: "newTab", label: "New tab, then type to open anything", combo: "Mod+KeyN" },
  { id: "browserTab", label: "New browser tab", combo: "Mod+KeyB" },
  { id: "terminalTab", label: "New terminal tab", combo: "Mod+Alt+KeyN" },
  { id: "closeTab", label: "Close the tab in front", combo: "Mod+Alt+KeyW" },
  { id: "reopenTab", label: "Reopen the last closed tab", combo: "Mod+Shift+KeyT" },
  { id: "prevNeedsYou", label: "Previous question waiting for you", combo: "Alt+Shift+ArrowUp" },
  { id: "nextNeedsYou", label: "Next question waiting for you", combo: "Alt+Shift+ArrowDown" },
] as const;

export type ShortcutId = (typeof SHORTCUT_ACTIONS)[number]["id"];

export type TabShortcutId = Exclude<ShortcutId, "prevNeedsYou" | "nextNeedsYou">;

export function isTabShortcut(id: ShortcutId | null): id is TabShortcutId {
  return id !== null && id !== "prevNeedsYou" && id !== "nextNeedsYou";
}

export type ShortcutBindings = Record<ShortcutId, string>;

export const SHORTCUTS_KEY = "world.shortcuts";

export const SHORTCUTS_EVENT = "world:shortcuts";

const COMBO = /^(Mod\+)?(Alt\+)?(Shift\+)?(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Backslash|BracketLeft|BracketRight|Comma|Period|Slash|Semicolon|Quote|Minus|Equal|Backquote|Enter|Space|Arrow(Up|Down|Left|Right))$/;

const RESERVED = new Set([
  "Mod+KeyK",
  "Mod+KeyF",
  "Mod+KeyC",
  "Mod+KeyV",
  "Mod+KeyX",
  "Mod+KeyA",
  "Mod+KeyZ",
  "Mod+Shift+KeyZ",
  "Mod+KeyQ",
  "Mod+KeyW",
  "Mod+KeyR",
  "Mod+KeyL",
  "Mod+KeyP",
  "Mod+Equal",
  "Mod+Minus",
  "Mod+Digit0",
  "Mod+Backslash",
  "Mod+Enter",
  ...Array.from({ length: 9 }, (_, i) => `Mod+Digit${i + 1}`),
]);

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "AltGraph", "CapsLock", "Fn"]);

const CODE_LABELS: Record<string, string> = {
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

export const DEFAULT_BINDINGS: ShortcutBindings = Object.fromEntries(SHORTCUT_ACTIONS.map((action) => [action.id, action.combo])) as ShortcutBindings;

export type KeyLike = { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean };

export function comboFromEvent(event: KeyLike, mac: boolean): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const mod = mac ? event.metaKey : event.ctrlKey;
  if (mac && event.ctrlKey && !event.metaKey) return null;
  if (!mod && !event.altKey) return null;
  const combo = [mod ? "Mod" : null, event.altKey ? "Alt" : null, event.shiftKey ? "Shift" : null, event.code].filter(Boolean).join("+");
  return COMBO.test(combo) ? combo : null;
}

export function comboKeys(combo: string, mac: boolean): string[] {
  return combo.split("+").map((part) => {
    if (part === "Mod") return mac ? "⌘" : "Ctrl";
    if (part === "Alt") return mac ? "⌥" : "Alt";
    if (part === "Shift") return mac ? "⇧" : "Shift";
    if (part.startsWith("Key")) return part.slice(3);
    if (part.startsWith("Digit")) return part.slice(5);
    return CODE_LABELS[part] ?? part;
  });
}

export function readBindings(raw: string | null): ShortcutBindings {
  const bindings: ShortcutBindings = { ...DEFAULT_BINDINGS };
  if (!raw) return bindings;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return bindings;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bindings;
  const taken = new Set<string>();
  for (const action of SHORTCUT_ACTIONS) {
    const value = (parsed as Record<string, unknown>)[action.id];
    if (typeof value === "string" && COMBO.test(value) && !RESERVED.has(value) && !taken.has(value)) bindings[action.id] = value;
    taken.add(bindings[action.id]);
  }
  const seen = new Set<string>();
  for (const action of SHORTCUT_ACTIONS) {
    if (seen.has(bindings[action.id])) bindings[action.id] = DEFAULT_BINDINGS[action.id];
    seen.add(bindings[action.id]);
  }
  return bindings;
}

export function bindingConflict(bindings: ShortcutBindings, id: ShortcutId, combo: string): string | null {
  if (RESERVED.has(combo)) return "That one is already used by Loka or your browser.";
  const other = SHORTCUT_ACTIONS.find((action) => action.id !== id && bindings[action.id] === combo);
  return other ? `That is already set for ${other.label.toLowerCase()}.` : null;
}

let cached: ShortcutBindings | null = null;

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function currentBindings(): ShortcutBindings {
  if (cached) return cached;
  let raw: string | null = null;
  try {
    raw = store()?.getItem(SHORTCUTS_KEY) ?? null;
  } catch {
    raw = null;
  }
  cached = readBindings(raw);
  return cached;
}

export function saveBindings(next: ShortcutBindings): void {
  cached = { ...next };
  const custom = Object.fromEntries(SHORTCUT_ACTIONS.filter((action) => next[action.id] !== action.combo).map((action) => [action.id, next[action.id]]));
  try {
    if (Object.keys(custom).length) store()?.setItem(SHORTCUTS_KEY, JSON.stringify(custom));
    else store()?.removeItem(SHORTCUTS_KEY);
  } catch {
    cached = { ...next };
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SHORTCUTS_EVENT));
}

export function forgetBindings(): void {
  cached = null;
}

export function matchShortcut(event: KeyLike, mac: boolean): ShortcutId | null {
  const combo = comboFromEvent(event, mac);
  if (!combo) return null;
  const bindings = currentBindings();
  return SHORTCUT_ACTIONS.find((action) => bindings[action.id] === combo)?.id ?? null;
}
