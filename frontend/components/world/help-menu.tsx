"use client";

import { useCallback, useEffect, useState } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ArrowRight, ArrowSquareOut, ArrowsClockwise, BookOpenText, ChatCircleDots, Compass, Keyboard, Question, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { CHANGELOG, OPEN_CHANGELOG, changelogDate, changelogSeen, markChangelogSeen, openChangelog, unseenChangelog } from "@/lib/changelog";
import { desktopApi, isDesktopApp } from "@/lib/desktop";
import { SOLO } from "@/lib/edition";
import { openWelcome } from "@/lib/welcome";
import { AppleMark } from "../brand-marks";
import Glide from "./glide";
import { Keycap } from "./keycap";
import { FOCUS, MENU, PILL_WARN } from "./styles";

const LATEST = 3;

const ITEM = cn(
  "relative z-1 flex w-full cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-w-sm font-medium text-w-text2 outline-hidden transition-colors duration-100 hover:text-w-strong focus-visible:bg-w-sand focus-visible:text-w-strong",
);

function plain(text: string): string {
  return text.replace(/\*\*/g, "");
}

function shortDate(date: string): string {
  return changelogDate(date).replace(/, \d{4}$/, "");
}

function useUnseen(): [number, () => void] {
  const [count, setCount] = useState(0);
  const sync = useCallback(() => setCount(unseenChangelog().length), []);
  useEffect(() => {
    sync();
    const later = () => window.setTimeout(sync, 0);
    window.addEventListener(OPEN_CHANGELOG, later);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener(OPEN_CHANGELOG, later);
      window.removeEventListener("focus", sync);
    };
  }, [sync]);
  return [count, sync];
}

function MenuItem({ icon: Glyph, label, trail, onClick }: { icon: Icon | typeof AppleMark; label: string; trail?: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" data-glide-item onClick={onClick} className={ITEM}>
      <Glyph size={16} weight="bold" className="shrink-0 text-w-muted" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trail}
    </button>
  );
}

export function HelpMenuBody({ agentName, onAsk, onShortcuts, onDone, fresh }: { agentName: string | null; onAsk: (() => void) | null; onShortcuts: () => void; onDone: () => void; fresh: string | null }) {
  const desktop = isDesktopApp();
  const pick = (run: () => void) => () => {
    onDone();
    run();
  };
  return (
    <div className="relative">
      <Glide hover="button[data-glide-item]" className="rounded-lg bg-w-sand" />
      <MenuItem icon={Compass} label="Welcome to Loka" onClick={pick(() => void openWelcome())} />
      {!SOLO && (
        <MenuItem
          icon={BookOpenText}
          label="Read the docs"
          trail={<ArrowSquareOut size={13} weight="bold" className="shrink-0 text-w-faint" />}
          onClick={pick(() => window.open("/docs", "_blank", "noopener,noreferrer"))}
        />
      )}
      <MenuItem icon={Keyboard} label="Keyboard shortcuts" trail={<Keycap size="sm">?</Keycap>} onClick={pick(onShortcuts)} />
      {onAsk && agentName && <MenuItem icon={ChatCircleDots} label={`Ask ${agentName}`} onClick={pick(onAsk)} />}
      <div aria-hidden className="mx-1 my-1 h-px bg-w-line" />
      <div className="flex h-7 items-center justify-between gap-2 px-2.5">
        <span className="text-w-xs font-semibold text-w-muted">What&apos;s new</span>
        <button
          type="button"
          onClick={pick(openChangelog)}
          className={cn("relative z-1 -mr-1 inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-w-xs font-semibold text-w-text2 transition-colors duration-100 hover:bg-w-sand hover:text-w-strong", FOCUS, "focus-visible:ring-offset-0")}
        >
          See all
          <ArrowRight size={11} weight="bold" />
        </button>
      </div>
      <ul>
        {CHANGELOG.slice(0, LATEST).map((entry) => (
          <li key={`${entry.date}:${entry.title}`}>
            <button type="button" data-glide-item onClick={pick(openChangelog)} className={cn(ITEM, "items-start gap-2 py-1.5")}>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-w-xs font-medium leading-snug text-w-text">{plain(entry.title)}</span>
                <span className="mt-0.5 flex items-center gap-1.5 text-w-2xs font-medium text-w-muted">
                  <time dateTime={entry.date}>{shortDate(entry.date)}</time>
                  {fresh !== null && entry.date > fresh && <span className={PILL_WARN}>New</span>}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {desktop && (
        <>
          <div aria-hidden className="mx-1 my-1 h-px bg-w-line" />
          <MenuItem icon={ArrowsClockwise} label="Check for updates" onClick={pick(() => void desktopApi.checkForUpdates().catch(() => {}))} />
        </>
      )}
    </div>
  );
}

export function HelpMenu({ agentName, onAsk, onShortcuts, side = "right", align = "end" }: { agentName: string | null; onAsk: (() => void) | null; onShortcuts: () => void; side?: "right" | "bottom" | "top"; align?: "start" | "end" }) {
  const [open, setOpen] = useState(false);
  const [unseen, sync] = useUnseen();
  const [fresh, setFresh] = useState<string | null>(null);
  const change = (next: boolean) => {
    if (next) {
      setFresh(changelogSeen());
      markChangelogSeen();
    }
    setOpen(next);
    sync();
  };
  const label = unseen > 0 ? `Help and what's new, ${unseen} new` : "Help and what's new";
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={change}>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" aria-label={label} title="Help" className={cn("group flex w-full shrink-0 flex-col items-center gap-1 rounded-xl py-0.5 outline-hidden", FOCUS, "focus-visible:ring-offset-0")}>
            <span
              className={cn(
                "relative grid h-8 w-8 place-items-center rounded-lg text-w-text2 opacity-85 transition-[background-color,color,opacity,scale] duration-150 ease-w-press group-hover:bg-w-paper/70 group-hover:text-w-strong group-hover:opacity-100 group-active:scale-[0.94] motion-reduce:scale-none",
                open && "bg-w-paper/70 text-w-strong opacity-100",
              )}
            >
              <Question size={18} weight="duotone" className="shrink-0" />
              {unseen > 0 && (
                <span className="absolute -right-1.5 -top-1 grid h-4.25 min-w-4.25 place-items-center rounded-md border-2 border-w-ink bg-w-gold px-0.5 text-w-3xs font-bold leading-none tabular-nums text-w-ink">
                  <span className="-translate-y-px">{unseen > 9 ? "9+" : unseen}</span>
                </span>
              )}
            </span>
            <span className="w-full truncate text-center text-w-3xs font-semibold leading-none text-w-text2 transition-colors duration-150 group-hover:text-w-strong">Help</span>
          </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side={side}
          align={align}
          sideOffset={10}
          collisionPadding={12}
          tabIndex={-1}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          className={cn(MENU, "w-72 max-w-[calc(100vw-1.5rem)] p-1.5 outline-hidden")}
        >
          <HelpMenuBody agentName={agentName} onAsk={onAsk} onShortcuts={onShortcuts} onDone={() => change(false)} fresh={fresh} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
