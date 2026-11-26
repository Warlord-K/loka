"use client";

import { useMemo, useRef, type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowsOut, ClipboardText, DotsThree, PencilSimple, SquareSplitHorizontal, SquareSplitVertical, X } from "@phosphor-icons/react";
import type { DockRegion } from "@/lib/companion";
import { cn } from "@/lib/utils";
import { isMac } from "./keycap";
import { MENU } from "./styles";
import Glide from "./glide";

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

const ITEM = "relative z-[1] flex w-full cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-w-sm font-medium text-w-text2 outline-none transition-colors duration-100 hover:text-w-strong focus-visible:bg-w-sand focus-visible:text-w-strong disabled:pointer-events-none disabled:opacity-50";
const GROUP = "relative z-[1] px-2.5 pb-1 pt-1.5 text-w-2xs font-semibold tracking-[0.02em] text-w-text2";

export function DockMenu({ at, onClose, onDock, onSplit, onCloseTab, onMain }: { at: DockMenuAt | null; onClose: () => void; onDock: (key: string, region: DockRegion) => void; onSplit: (key: string, dir: "right" | "down") => void; onCloseTab: (key: string) => void; onMain?: (key: string, agentId: string) => void }) {
  const point = useRef({ x: 0, y: 0 });
  const last = useRef<DockMenuAt | null>(null);
  if (at) {
    point.current = { x: at.x, y: at.y };
    last.current = at;
  }
  const cur = at ?? last.current;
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
          className={cn(MENU, "relative z-[90] min-w-[14.5rem] p-1.5")}
        >
          <Glide hover="[role=menuitem]:not(:disabled)" className="rounded-lg bg-w-sand" />
          {cur &&
            AREAS.filter((area) => area.region !== cur.region).map((area) => (
              <button key={area.region} type="button" role="menuitem" disabled={!cur.canDock} onClick={() => run(() => onDock(cur.key, area.region))} className={ITEM}>
                {area.icon}
                <span className="flex-1">{area.label}</span>
                <kbd className="rounded border border-w-line2 bg-w-field px-1.5 py-px font-mono text-w-2xs text-w-muted">{chord(area.arrow)}</kbd>
              </button>
            ))}
          {cur && cur.region === "center" ? (
            <>
              <button type="button" role="menuitem" disabled={!cur.canSplit} onClick={() => run(() => onSplit(cur.key, "right"))} className={ITEM}>
                <SquareSplitHorizontal size={14} weight="bold" />
                <span className="flex-1">Split right</span>
                <kbd className="rounded border border-w-line2 bg-w-field px-1.5 py-px font-mono text-w-2xs text-w-muted">{chord("\\")}</kbd>
              </button>
              <button type="button" role="menuitem" disabled={!cur.canSplit} onClick={() => run(() => onSplit(cur.key, "down"))} className={ITEM}>
                <SquareSplitVertical size={14} weight="bold" />
                <span className="flex-1">Split down</span>
                <kbd className="rounded border border-w-line2 bg-w-field px-1.5 py-px font-mono text-w-2xs text-w-muted">{chord("⇧\\")}</kbd>
              </button>
            </>
          ) : (
            cur && (
              <button type="button" role="menuitem" disabled={!cur.canSplit} onClick={() => run(() => onSplit(cur.key, "right"))} className={ITEM}>
                <SquareSplitVertical size={14} weight="bold" />
                <span className="flex-1">Split into its own pane</span>
                <kbd className="rounded border border-w-line2 bg-w-field px-1.5 py-px font-mono text-w-2xs text-w-muted">{chord("\\")}</kbd>
              </button>
            )
          )}
          {cur?.main && onMain && (
            <button type="button" role="menuitem" onClick={() => run(() => onMain(cur.key, cur.main!))} className={ITEM}>
              <ArrowsOut size={14} weight="bold" />
              <span className="flex-1">Open in the main view</span>
            </button>
          )}
          {cur && cur.key !== "main" && (
            <>
              <div className="mx-1.5 my-1.5 border-t border-dashed border-w-line2" />
              <button type="button" role="menuitem" onClick={() => run(() => onCloseTab(cur.key))} className={ITEM}>
                <X size={14} weight="bold" />
                <span className="flex-1">Close tab</span>
              </button>
            </>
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
  const last = useRef<TabListAt | null>(null);
  const acted = useRef(false);
  const outside = useRef(false);
  if (at) {
    point.current = { x: at.x, y: at.y };
    trigger.current = at.trigger;
    last.current = at;
  }
  const cur = at ?? last.current;
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }) } }), []);
  return (
    <PopoverPrimitive.Root open={at !== null} onOpenChange={(open) => !open && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content side="bottom" align="center" sideOffset={4} collisionPadding={8} role="menu" aria-label="Open tabs" onOpenAutoFocus={(e) => { e.preventDefault(); acted.current = false; outside.current = false; (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true }); }} onInteractOutside={() => { outside.current = true; }} onCloseAutoFocus={(e) => { e.preventDefault(); if (!acted.current && !outside.current && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }); }} onKeyDown={(e) => { if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; e.preventDefault(); const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")); const now = items.indexOf(document.activeElement as HTMLElement); items[(now + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus(); }} className={cn(MENU, "relative z-[90] w-[min(22rem,calc(100vw-1rem))] p-0")}>
          <div className="relative max-h-[min(30rem,calc(var(--radix-popover-content-available-height,70vh)-0.75rem))] overflow-y-auto overflow-x-hidden p-1.5">
            <Glide hover="[data-row]" className="rounded-lg bg-w-sand" />
            <p className="relative z-[1] px-2.5 pb-1 pt-1 text-w-xs font-semibold text-w-strong">Open tabs</p>
            {cur?.entries.length === 0 && <p className="relative z-[1] px-2.5 py-2 text-w-sm text-w-muted">No tabs are open.</p>}
            {cur?.entries.map((entry) => (
              <div key={entry.key} data-row className="relative z-[1] flex items-center gap-1 rounded-lg focus-within:bg-w-sand">
                <button type="button" role="menuitem" onClick={() => { acted.current = true; onFocus(entry.key); onClose(); }} className="min-w-0 flex-1 px-2.5 py-1.5 text-left outline-none">
                  <span className="flex items-center gap-2 text-w-sm font-medium text-w-text"><span className="min-w-0 flex-1 truncate">{entry.label}</span><span className="shrink-0 rounded-md bg-w-card/85 px-1.5 py-0.5 text-w-2xs font-medium text-w-muted">{entry.region}</span></span>
                  <code className="mt-0.5 block select-all truncate text-w-2xs text-w-muted">{entry.key}</code>
                </button>
                <button type="button" role="menuitem" onClick={() => onCopy(entry.key)} aria-label={`Copy tab key for ${entry.label}`} title="Copy tab key" className="mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-md text-w-muted outline-none transition-colors hover:bg-w-card hover:text-w-text focus-visible:bg-w-card focus-visible:text-w-text"><ClipboardText size={14} weight="bold" /></button>
              </div>
            ))}
          </div>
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
  const last = useRef<SourceMenuAt | null>(null);
  const acted = useRef(false);
  const outside = useRef(false);
  if (at) {
    point.current = { x: at.x, y: at.y };
    trigger.current = at.trigger;
    last.current = at;
  }
  const cur = at ?? last.current;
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
          className={cn(MENU, "relative z-[90] min-w-[14rem] p-1.5")}
        >
          <Glide hover="[role=menuitem]:not(:disabled)" className="rounded-lg bg-w-sand" />
          {cur && (
            <button type="button" role="menuitem" disabled={!cur.canHere} onClick={() => run(() => onHere(cur.pane))} className={ITEM}>
              <SquareSplitHorizontal size={14} weight="bold" />
              <span className="flex-1">Open here</span>
            </button>
          )}
          <button type="button" role="menuitem" disabled={!cur?.canCenter} onClick={() => run(onCenter)} className={ITEM}>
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
  const lastChoices = useRef<NewTabChoice[]>(choices);
  if (at) point.current = { x: at.x, y: at.y };
  if (at !== null) lastChoices.current = choices;
  const shown = at !== null ? choices : lastChoices.current;
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }) } }), []);
  const groups = shown.reduce<{ group: string; items: NewTabChoice[] }[]>((acc, choice) => {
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
          className={cn(MENU, "relative z-[90] w-[min(17.5rem,calc(100vw-1rem))] p-0")}
        >
          <div className="relative max-h-[min(30rem,calc(var(--radix-popover-content-available-height,70vh)-0.75rem))] overflow-y-auto overflow-x-hidden p-1.5">
            <Glide hover="[role=menuitem]:not(:disabled)" className="rounded-lg bg-w-sand" />
            {groups.length === 0 && <p className="relative z-[1] px-2.5 py-2.5 text-w-sm text-w-muted">Nothing to open yet.</p>}
            {groups.map(({ group, items }, i) => (
              <div key={group} className={cn(i > 0 && "mt-1.5 border-t border-dashed border-w-line2 pt-1")}>
                <p className={GROUP}>{group}</p>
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
                    <span className="grid size-5 shrink-0 place-items-center">{choice.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                    {choice.detail && <span className="shrink-0 rounded-md bg-w-card/85 px-1.5 py-0.5 text-w-2xs font-medium text-w-muted">{choice.detail}</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function GroupMenu({ named, canClose, canSplit, splitDirs, onSplit, onCombine, onDock, onRename, onClose }: { named: boolean; canClose: boolean; canSplit?: boolean; splitDirs?: ("right" | "down")[]; onSplit?: (dir: "right" | "down") => void; onCombine?: () => void; onDock?: (trigger: HTMLElement) => void; onRename: () => void; onClose: () => void }) {
  const dirs = splitDirs ?? ["right", "down"];
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" aria-label="Group options" title="Group options" className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-w-text2 transition-colors hover:bg-w-card data-[state=open]:bg-w-card">
          <DotsThree size={16} weight="bold" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content side="bottom" align="end" sideOffset={4} collisionPadding={8} role="menu" aria-label="Group options" className={cn(MENU, "relative z-[90] w-52 p-1.5")}>
          <Glide hover="[role=menuitem]:not(:disabled)" className="rounded-lg bg-w-sand" />
          {((onSplit && dirs.length > 0) || onCombine || onDock) && (
            <>
              {onSplit && dirs.includes("right") && (
                <PopoverPrimitive.Close asChild>
                  <button type="button" role="menuitem" disabled={!canSplit} onClick={() => onSplit("right")} className={ITEM}>
                    <SquareSplitHorizontal size={14} weight="bold" />
                    <span className="flex-1">Split right</span>
                  </button>
                </PopoverPrimitive.Close>
              )}
              {onSplit && dirs.includes("down") && (
                <PopoverPrimitive.Close asChild>
                  <button type="button" role="menuitem" disabled={!canSplit} onClick={() => onSplit("down")} className={ITEM}>
                    <SquareSplitVertical size={14} weight="bold" />
                    <span className="flex-1">Split down</span>
                  </button>
                </PopoverPrimitive.Close>
              )}
              {onCombine && (
                <PopoverPrimitive.Close asChild>
                  <button type="button" role="menuitem" onClick={onCombine} className={ITEM}>
                    <ArrowsOut size={14} weight="bold" />
                    <span className="flex-1">Expand to full view</span>
                  </button>
                </PopoverPrimitive.Close>
              )}
              {onDock && (
                <PopoverPrimitive.Close asChild>
                  <button type="button" role="menuitem" onClick={(e) => onDock(e.currentTarget)} className={ITEM}>
                    <ArrowsOut size={14} weight="bold" />
                    <span className="flex-1">Dock or move</span>
                  </button>
                </PopoverPrimitive.Close>
              )}
              <div className="mx-1.5 my-1.5 border-t border-dashed border-w-line2" />
            </>
          )}
          <PopoverPrimitive.Close asChild>
            <button type="button" role="menuitem" onClick={onRename} className={ITEM}>
              <PencilSimple size={14} weight="bold" />
              <span className="flex-1">{named ? "Rename group" : "Name this group"}</span>
            </button>
          </PopoverPrimitive.Close>
          <PopoverPrimitive.Close asChild>
            <button type="button" role="menuitem" disabled={!canClose} onClick={onClose} className={cn(ITEM, "text-w-danger hover:text-w-danger")}>
              <X size={14} weight="bold" />
              <span className="flex-1">Close group</span>
            </button>
          </PopoverPrimitive.Close>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
