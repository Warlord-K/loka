"use client";

import { useEffect, useRef, useState } from "react";
import { animate, motion, useMotionValue } from "motion/react";
import { X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { FOCUS } from "./styles";

export const TOAST_TOP = "top-[max(0.75rem,env(safe-area-inset-top))]";

export const TOAST_WIDTH = "w-full max-w-[min(25rem,calc(100vw-1.5rem))] sm:w-100";

export const TOAST_SLEEK = "w-fit min-w-[min(13rem,calc(100vw-1.5rem))] max-w-[min(22rem,calc(100vw-1.5rem))]";

export const TOAST_CARD =
  "group/toast pointer-events-auto relative w-full rounded-2xl border-2 border-w-ink bg-w-paper text-w-text shadow-[0_3px_0_rgb(var(--w-ink)),0_16px_32px_-12px_rgb(0_0_0/0.24)]";

export const TOAST_SLEEK_CARD =
  "group/toast pointer-events-auto relative rounded-xl border-2 border-w-ink bg-w-paper text-w-text shadow-[0_2px_0_rgb(var(--w-ink)),0_10px_24px_-10px_rgb(0_0_0/0.22)]";

export const TOAST_INNER = "overflow-hidden rounded-[calc(1rem-2px)]";

export const TOAST_SLEEK_INNER = "overflow-hidden rounded-[calc(0.75rem-2px)]";

export const TOAST_TILE =
  "grid size-8 shrink-0 place-items-center rounded-xl border-2 border-w-ink shadow-[0_2px_0_rgb(var(--w-ink))]";

export function ToastDismissButton({
  onClick,
  behind = false,
  label = "Dismiss",
}: {
  onClick: () => void;
  behind?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      tabIndex={behind ? -1 : 0}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "absolute -left-2.5 -top-2.5 z-10 grid size-6 place-items-center rounded-full border-2 border-w-ink bg-w-paper text-w-strong shadow-[0_2px_0_rgb(var(--w-ink))] transition-[opacity,transform,translate,scale,rotate,background-color] duration-200 ease-w-out hover:bg-w-sand active:scale-90 motion-reduce:scale-none",
        behind
          ? "pointer-events-none scale-75 opacity-0"
          : "pointer-events-none scale-75 opacity-0 group-hover/toast:pointer-events-auto group-hover/toast:scale-100 group-hover/toast:opacity-100 group-focus-within/toast:pointer-events-auto group-focus-within/toast:scale-100 group-focus-within/toast:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100",
        FOCUS,
      )}
    >
      <X size={12} weight="bold" />
    </button>
  );
}

export function useToastHold(disabled = false) {
  const [held, setHeld] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  return {
    paused: held || hidden || disabled,
    bind: {
      onPointerEnter: () => setHeld(true),
      onPointerLeave: () => setHeld(false),
      onFocus: () => setHeld(true),
      onBlur: (event: React.FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeld(false);
      },
    },
  };
}

export function ToastTimedBar({
  durationMs,
  paused,
  resetKey,
  onExpire,
  hidden = false,
}: {
  durationMs: number;
  paused: boolean;
  resetKey: string | number;
  onExpire: () => void;
  hidden?: boolean;
}) {
  const left = useRef(durationMs);
  const lastReset = useRef<string | number>(resetKey);
  const lastDuration = useRef(durationMs);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  const scaleX = useMotionValue(1);

  if (lastReset.current !== resetKey || lastDuration.current !== durationMs) {
    lastReset.current = resetKey;
    lastDuration.current = durationMs;
    left.current = durationMs;
    scaleX.set(1);
  }

  useEffect(() => {
    if (paused) return;
    const remaining = Math.max(left.current, 0);
    const started = performance.now();
    const controls = animate(scaleX, 0, { duration: remaining / 1000, ease: "linear" });
    const timer = window.setTimeout(() => onExpireRef.current(), remaining);
    return () => {
      controls.stop();
      window.clearTimeout(timer);
      left.current = Math.max(0, left.current - (performance.now() - started));
    };
  }, [paused, durationMs, resetKey, scaleX]);

  return (
    <div aria-hidden className={cn("h-[2px] w-full bg-w-line/40 transition-opacity duration-150", hidden && "opacity-0")}>
      <motion.div style={{ scaleX }} className="h-full w-full origin-left bg-w-teal/80 motion-reduce:hidden" />
    </div>
  );
}
