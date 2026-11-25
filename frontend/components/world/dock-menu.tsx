"use client";

import { useMemo, useRef, type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowsOut, ClipboardText, SquareSplitHorizontal, SquareSplitVertical, X } from "@phosphor-icons/react";
import type { DockRegion } from "@/lib/companion";
import { cn } from "@/lib/utils";
import { isMac } from "./keycap";

export type DockMenuAt = { x: number; y: number; key: string; region: DockRegion; canSplit: boolean; canDock: boolean; main?: string | null };

const AREAS: { region: DockRegion; label: string; arrow: string; icon: ReactNode }[] = [
  { region: "center", label: "Move to the middle", arrow: "↑", icon: <ArrowUp size={14} weight="bold" /> },
  { region: "left", label: "Dock on the left", arrow: "←", icon: <ArrowLeft size={14} weight="bold" /> },
  { region: "right", label: "Dock on the right", arrow: "→", icon: <ArrowRight size={14} weight="bold" /> },
  { region: "bottom", label: "Dock at the bottom", arrow: "↓", icon: <ArrowDown size={14} weight="bold" /> },
];

function chord(rest: string): string {
  return isMac() ? `⌘⌥${rest}` : `Ctrl Alt ${rest}`;
}

const ITEM = "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-w-sm text-w-text outline-none hover:bg-w-sand focus-visible:bg-w-sand disabled:opacity-50";

export function DockMenu({ at, onClose, onDock, onSplit, onCloseTab, onMain }: { at: DockMenuAt | null; onClose: () => void; onDock: (key: string, region: DockRegion) => void; onSplit: (key: string, dir: "right" | "down") => void; onCloseTab: (key: string) => void; onMain?: (key: string, agentId: string) => void }) {
  const point = useRef({ x: 0, y: 0 });
  if (at) point.current = { x: at.x, y: at.y };
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }) } }), []);
  const run = (action: () => void) => {
    action();
    onClose();
  };
  return (
    <PopoverPrimitive.Root open={at !== null} onOpenChange={(open) => !open && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          role="menu"
          aria-label="Tab actions"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)"));
            const now = items.indexOf(document.activeElement as HTMLElement);
            items[(now + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
          }}
          className="z-[90] min-w-[14rem] rounded-xl border-2 border-w-ink bg-w-card p-1 shadow-[0_4px_0_rgb(var(--w-ink))]"
        >
          {at &&
            AREAS.filter((area) => area.region !== at.region).map((area) => (
              <button key={area.region} type="button" role="menuitem" disabled={!at.canDock} onClick={() => run(() => onDock(at.key, area.region))} className={ITEM}>
                {area.icon}
                <span className="flex-1">{area.label}</span>
                <kbd className="text-w-2xs text-w-muted">{chord(area.arrow)}</kbd>
              </button>
            ))}
          {at && at.region === "center" ? (
            <>
              <button type="button" role="menuitem" disabled={!at.canSplit} onClick={() => run(() => onSplit(at.key, "right"))} className={ITEM}>
                <SquareSplitHorizontal size={14} weight="bold" />
                <span className="flex-1">Split right</span>
                <kbd className="text-w-2xs text-w-muted">{chord("\\")}</kbd>
              </button>
              <button type="button" role="menuitem" disabled={!at.canSplit} onClick={() => run(() => onSplit(at.key, "down"))} className={ITEM}>
                <SquareSplitVertical size={14} weight="bold" />
                <span className="flex-1">Split down</span>
                <kbd className="text-w-2xs text-w-muted">{chord("⇧\\")}</kbd>
              </button>
            </>
          ) : (
            at && (
              <button type="button" role="menuitem" disabled={!at.canSplit} onClick={() => run(() => onSplit(at.key, "right"))} className={ITEM}>
                <SquareSplitVertical size={14} weight="bold" />
                <span className="flex-1">Split into its own pane</span>
                <kbd className="text-w-2xs text-w-muted">{chord("\\")}</kbd>
              </button>
            )
          )}
          {at?.main && onMain && (
            <button type="button" role="menuitem" onClick={() => run(() => onMain(at.key, at.main!))} className={ITEM}>
              <ArrowsOut size={14} weight="bold" />
              <span className="flex-1">Open in the main view</span>
            </button>
          )}
          <div className={cn("my-1 h-px bg-w-line")} />
          {at && at.key !== "main" && (
            <button type="button" role="menuitem" onClick={() => run(() => onCloseTab(at.key))} className={ITEM}>
              <X size={14} weight="bold" />
              <span className="flex-1">Close tab</span>
            </button>
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export type NewTabChoice = { key: string; group: string; label: string; icon: ReactNode; detail?: string | null; run: () => void };

export type TabListAt = { x: number; y: number; trigger: HTMLElement | null; entries: { key: string; label: string; region: DockRegion }[] };

export function TabListMenu({ at, onClose, onFocus, onCopy }: { at: TabListAt | null; onClose: () => void; onFocus: (key: string) => void; onCopy: (key: string) => void }) {
  const point = useRef({ x: 0, y: 0 });
  const trigger = useRef<HTMLElement | null>(null);
  const acted = useRef(false);
  const outside = useRef(false);
  if (at) {
    point.current = { x: at.x, y: at.y };
    trigger.current = at.trigger;
  }
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }) } }), []);
  return (
    <PopoverPrimitive.Root open={at !== null} onOpenChange={(open) => !open && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content side="bottom" align="center" sideOffset={4} collisionPadding={8} role="menu" aria-label="Open tabs" onOpenAutoFocus={(e) => { e.preventDefault(); acted.current = false; outside.current = false; (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true }); }} onInteractOutside={() => { outside.current = true; }} onCloseAutoFocus={(e) => { e.preventDefault(); if (!acted.current && !outside.current && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }); }} onKeyDown={(e) => { if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; e.preventDefault(); const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")); const now = items.indexOf(document.activeElement as HTMLElement); items[(now + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus(); }} className="z-[90] max-h-[min(32rem,70vh)] w-[22rem] overflow-y-auto rounded-xl border-2 border-w-ink bg-w-card p-1 shadow-[0_4px_0_rgb(var(--w-ink))]">
          <p className="px-2.5 pb-1 pt-1 text-w-xs font-semibold text-w-strong">Open tabs</p>
          {at?.entries.length === 0 && <p className="px-2.5 py-2 text-w-sm text-w-muted">No tabs are open.</p>}
          {at?.entries.map((entry) => (
            <div key={entry.key} className="flex items-center gap-1 rounded-md hover:bg-w-sand focus-within:bg-w-sand">
              <button type="button" role="menuitem" onClick={() => { acted.current = true; onFocus(entry.key); onClose(); }} className="min-w-0 flex-1 px-2.5 py-1.5 text-left outline-none">
                <span className="flex items-center gap-2 text-w-sm font-medium text-w-text"><span className="min-w-0 flex-1 truncate">{entry.label}</span><span className="shrink-0 text-w-2xs text-w-muted">{entry.region}</span></span>
                <code className="mt-0.5 block select-all truncate text-w-2xs text-w-muted">{entry.key}</code>
              </button>
              <button type="button" role="menuitem" onClick={() => onCopy(entry.key)} aria-label={`Copy tab key for ${entry.label}`} title="Copy tab key" className="mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-md text-w-muted outline-none hover:bg-w-card hover:text-w-text focus-visible:bg-w-card focus-visible:text-w-text"><ClipboardText size={14} weight="bold" /></button>
            </div>
          ))}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export type NewTabAt = { x: number; y: number; pane: number };

export type SourceMenuAt = { x: number; y: number; pane: number; trigger: HTMLElement; canHere: boolean; canCenter: boolean };

export function SourceMenu({ at, onClose, onHere, onCenter }: { at: SourceMenuAt | null; onClose: () => void; onHere: (pane: number) => boolean; onCenter: () => boolean }) {
  const point = useRef({ x: 0, y: 0 });
  const trigger = useRef<HTMLElement | null>(null);
  const acted = useRef(false);
  const outside = useRef(false);
  if (at) {
    point.current = { x: at.x, y: at.y };
    trigger.current = at.trigger;
  }
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }) } }), []);
  const run = (action: () => boolean) => {
    acted.current = action();
    onClose();
  };
  return (
    <PopoverPrimitive.Root open={at !== null} onOpenChange={(open) => !open && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          role="menu"
          aria-label="Open in a tab"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            acted.current = false;
            outside.current = false;
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
          }}
          onInteractOutside={() => {
            outside.current = true;
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!acted.current && !outside.current && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)"));
            const now = items.indexOf(document.activeElement as HTMLElement);
            items[(now + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
          }}
          className="z-[90] min-w-[14rem] rounded-xl border-2 border-w-ink bg-w-card p-1 shadow-[0_4px_0_rgb(var(--w-ink))]"
        >
          {at && (
            <button type="button" role="menuitem" disabled={!at.canHere} onClick={() => run(() => onHere(at.pane))} className={ITEM}>
              <SquareSplitHorizontal size={14} weight="bold" />
              <span className="flex-1">Open here</span>
            </button>
          )}
          <button type="button" role="menuitem" disabled={!at?.canCenter} onClick={() => run(onCenter)} className={ITEM}>
            <ArrowsOut size={14} weight="bold" />
            <span className="flex-1">Open in new tab</span>
          </button>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function NewTabMenu({ at, onClose, choices }: { at: NewTabAt | null; onClose: () => void; choices: NewTabChoice[] }) {
  const point = useRef({ x: 0, y: 0 });
  if (at) point.current = { x: at.x, y: at.y };
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }) } }), []);
  const groups = choices.reduce<{ group: string; items: NewTabChoice[] }[]>((acc, choice) => {
    const last = acc[acc.length - 1];
    if (last && last.group === choice.group) last.items.push(choice);
    else acc.push({ group: choice.group, items: [choice] });
    return acc;
  }, []);
  return (
    <PopoverPrimitive.Root open={at !== null} onOpenChange={(open) => !open && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          role="menu"
          aria-label="Open a new tab"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]"));
            const now = items.indexOf(document.activeElement as HTMLElement);
            items[(now + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
          }}
          className="z-[90] max-h-[min(32rem,70vh)] w-[17rem] overflow-y-auto rounded-xl border-2 border-w-ink bg-w-card p-1 shadow-[0_4px_0_rgb(var(--w-ink))]"
        >
          {groups.length === 0 && <p className="px-2.5 py-2 text-w-sm text-w-muted">Nothing to open yet.</p>}
          {groups.map(({ group, items }, i) => (
            <div key={group} className={cn(i > 0 && "mt-1 border-t border-w-line pt-1")}>
              <p className="px-2.5 pb-0.5 pt-1 text-w-2xs font-semibold uppercase tracking-wide text-w-muted">{group}</p>
              {items.map((choice) => (
                <button
                  key={choice.key}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    choice.run();
                    onClose();
                  }}
                  className={ITEM}
                >
                  <span className="grid w-4 shrink-0 place-items-center">{choice.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                  {choice.detail && <span className="shrink-0 text-w-2xs text-w-muted">{choice.detail}</span>}
                </button>
              ))}
            </div>
          ))}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
