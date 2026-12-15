"use client";

import { Fragment } from "react";
import { MapTrifold, Microphone, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { portraitRendering } from "./channel-ui";
import type { Slot } from "./hud";
import { BAR_ICON, FOCUS } from "./styles";

export const SHELL_TOP = "3.25rem";
export const SHELL_LEFT = "5rem";
export const STAGE_LEFT = "var(--shell-left, 5rem)";
export const STAGE_TOP = "var(--shell-top, 3.25rem)";
export const STAGE_BOTTOM = "var(--shell-bottom, 0rem)";
export const PHONE_HIDE = "max-md:hidden";

const SHELL_FLOAT = "border-w-line bg-w-paper bg-[linear-gradient(rgb(var(--w-sand)/0.5),rgb(var(--w-sand)/0.5))] shadow-[0_18px_40px_-18px_rgb(0_0_0/0.55)]";

export type ShellBoot = "out" | "in" | "done";

function bootClass(boot: ShellBoot, hidden: boolean, out: string, delay: string): string | false {
  if (hidden || boot === "done") return false;
  return boot === "out" ? cn("opacity-0", out) : cn("duration-650 ease-w-out", delay);
}

const RAIL_TONE: Record<string, string> = {
  home: "text-w-warn",
  C: "text-w-link",
  K: "text-w-link",
  Q: "text-w-orange",
  G: "text-w-danger",
  L: "text-w-sky",
  B: "text-w-violet",
  R: "text-w-indigo",
  O: "text-w-chart-4",
  I: "text-w-sky",
  T: "text-w-ok",
  U: "text-w-chart-5",
};

function RailItem({ slot, active, onClick, boot, index }: { slot: Pick<Slot, "label" | "key" | "icon" | "image" | "badge" | "badgeLabel">; active: boolean; onClick: () => void; boot?: ShellBoot; index?: number }) {
  const Glyph = slot.icon;
  const tone = RAIL_TONE[slot.key] ?? "text-w-text2";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={`${slot.label}${slot.badge ? `, ${slot.badge} ${slot.badgeLabel ?? "new"}` : ""}`}
      aria-keyshortcuts={slot.key.length === 1 ? slot.key : undefined}
      style={boot === "in" && index !== undefined ? { animationDelay: `${160 + index * 35}ms` } : undefined}
      className={cn("group flex w-full shrink-0 flex-col items-center gap-1 rounded-xl py-0.5 outline-hidden", boot === "in" && "motion-safe:animate-pop-in", FOCUS, "focus-visible:ring-offset-0")}
    >
      <span
        className={cn("relative grid h-8 w-8 place-items-center rounded-lg opacity-85 transition-[background-color,color,opacity,transform,translate,scale,rotate] duration-150 ease-w-press group-hover:bg-w-paper/70 group-hover:opacity-100 group-active:scale-[0.94] motion-reduce:transform-none", tone)}
      >
        <span className="relative">
          {slot.image ? (
            slot.image.url ? <img src={slot.image.url} alt="" className={cn("h-5 w-auto", portraitRendering(slot.image))} /> : <span className="inline-block h-5 w-4" />
          ) : (
            <Glyph size={18} weight="duotone" className="shrink-0" />
          )}
        </span>
        {slot.badge ? (
          <span className="absolute -right-1.5 -top-1 grid h-4.25 min-w-4.25 place-items-center rounded-md border-2 border-w-ink bg-w-alert px-0.5 text-w-3xs font-bold leading-none tabular-nums text-w-onalert">
            {slot.badge > 99 ? "99+" : slot.badge}
          </span>
        ) : null}
      </span>
      <span className="w-full truncate text-center text-w-3xs font-semibold leading-none text-w-text2 transition-colors duration-150 group-hover:text-w-strong">{slot.label}</span>
    </button>
  );
}

export function AppRail({ slots, active, home, onHome, homeLabel = "Loka", homeIcon = MapTrifold, hidden = false, floating = false, boot = "done", utility, footer, help }: { slots: Slot[]; active: string | null; home: boolean; onHome: () => void; homeLabel?: string; homeIcon?: Icon; hidden?: boolean; floating?: boolean; boot?: ShellBoot; utility?: React.ReactNode; footer?: React.ReactNode; help?: React.ReactNode }) {
  return (
    <nav aria-label="Loka" inert={hidden} style={{ top: floating ? `max(0px, calc(${STAGE_TOP} - 2px))` : STAGE_TOP, width: SHELL_LEFT }} className={cn("absolute bottom-0 left-0 flex flex-col max-md:hidden transition-[transform,translate,scale,rotate,box-shadow,opacity] duration-300 ease-w-drawer motion-reduce:transition-none", floating && SHELL_FLOAT, floating && "z-2 border-r-2 pt-0.5", hidden && "-translate-x-[calc(100%+1.5rem)] shadow-none", bootClass(boot, hidden, "-translate-x-4", "delay-260"))}>
      {floating && (
        <span aria-hidden className="pointer-events-none absolute left-[calc(100%-2px)] top-0 h-4 w-4 overflow-hidden">
          <span className="block h-8 w-8 rounded-tl-2xl border-l-2 border-t-2 border-w-line shadow-[0_0_0_2rem_rgb(var(--w-sand)/0.5),0_0_0_2rem_rgb(var(--w-paper))]" />
        </span>
      )}
      {utility && (
        <div className="flex shrink-0 flex-col items-center gap-1.5 border-b-2 border-w-line px-1 pb-2.5 pt-[max(0.75rem,env(safe-area-inset-top))] lg:hidden">{utility}</div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1 pb-3 pt-1.5 scrollbar-none">
        <RailItem slot={{ key: "home", label: homeLabel, icon: homeIcon }} active={home} onClick={onHome} boot={boot} index={0} />
        {slots.map((s, i) => (
          <Fragment key={s.key}>
            {(i === 0 || s.group !== slots[i - 1].group) && <span aria-hidden className="mx-4 my-0.5 h-0.5 shrink-0 rounded-full bg-w-line2" />}
            <RailItem slot={s} active={active === s.key} onClick={() => s.onClick?.()} boot={boot} index={i + 1} />
          </Fragment>
        ))}
      </div>
      {(help || footer) && (
        <div className={cn("flex shrink-0 flex-col items-center gap-1.5 border-t-2 border-w-line px-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2", !help && "lg:hidden")}>
          {help && <div className={cn("w-full", boot === "in" && "motion-safe:animate-pop-in")} style={boot === "in" ? { animationDelay: `${160 + (slots.length + 1) * 35}ms` } : undefined}>{help}</div>}
          {footer && <div className="flex flex-col items-center gap-1.5 lg:hidden">{footer}</div>}
        </div>
      )}
    </nav>
  );
}

export function AppHeader({ org, search, children, hidden = false, floating = false, boot = "done", collapse = true }: { org: React.ReactNode; search: React.ReactNode; children: React.ReactNode; hidden?: boolean; floating?: boolean; boot?: ShellBoot; collapse?: boolean }) {
  return (
    <header inert={hidden} style={{ height: SHELL_TOP }} className={cn("absolute inset-x-0 top-0 flex items-center gap-2 px-3 max-md:gap-1.5 max-md:pl-[max(0.75rem,env(safe-area-inset-left))] max-md:pr-[max(0.75rem,env(safe-area-inset-right))] transition-[transform,translate,scale,rotate,box-shadow,opacity] duration-300 ease-w-drawer motion-reduce:transition-none lg:gap-3", collapse && "max-lg:hidden", floating && SHELL_FLOAT, floating && "z-1 border-b-2", hidden && "-translate-y-[calc(100%+1.5rem)] shadow-none", bootClass(boot, hidden, "-translate-y-3", "delay-180"))}>
      <div className="flex min-w-0 flex-1 basis-0 items-center">
        <div className="w-[clamp(9rem,22vw,13.5rem)] min-w-0 max-md:w-auto max-md:max-w-full">{org}</div>
      </div>
      <div className="flex min-w-9 shrink grow-0 basis-[clamp(14rem,30vw,21rem)] justify-center max-md:order-2 max-md:basis-9">{search}</div>
      <div className="flex items-center justify-end gap-1.5 max-md:order-3 md:flex-1 md:basis-0">{children}</div>
    </header>
  );
}

export function TalkButton({ slot }: { slot: Slot }) {
  const live = slot.tone === "live";
  return (
    <button
      type="button"
      onClick={(e) => {
        if (!slot.onPress || e.detail === 0) slot.onClick?.();
      }}
      onPointerDown={
        slot.onPress
          ? (e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              slot.onPress?.();
            }
          : undefined
      }
      onPointerUp={slot.onRelease}
      onPointerCancel={slot.onCancel ?? slot.onRelease}
      aria-label={slot.label}
      aria-keyshortcuts={slot.key}
      title={`${slot.hint ?? slot.label} (${slot.key})`}
      className={cn(BAR_ICON, live && "bg-w-coral text-w-ink hover:bg-w-coral")}
    >
      <Microphone size={17} weight={live ? "fill" : "bold"} />
    </button>
  );
}
