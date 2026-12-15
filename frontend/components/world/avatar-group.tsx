"use client";

import { useId, useState, type ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { FOCUS } from "./styles";

export interface AvatarGroupItem {
  key: string;
  label: string;
  actionLabel?: string;
  onClick?: () => void;
  node: ReactNode;
}

const LIFT_SPRING = { type: "spring" as const, stiffness: 320, damping: 20 };
const TOOLTIP_SPRING = { type: "spring" as const, stiffness: 420, damping: 30 };

export function AvatarGroup({
  items,
  overflow = 0,
  overflowSlot,
  side = "bottom",
  className,
}: {
  items: AvatarGroupItem[];
  overflow?: number;
  overflowSlot?: ReactNode;
  side?: "top" | "bottom";
  className?: string;
}) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const reduced = useReducedMotion();
  const groupId = useId();
  const bottom = side === "bottom";

  return (
    <LayoutGroup id={`avatar-group-${groupId}`}>
      <div
        onMouseLeave={() => setActiveKey(null)}
        className={cn("isolate flex items-center -space-x-2", className)}
      >
        {items.map((item, index) => {
          const active = activeKey === item.key;
          const alignRight = index === items.length - 1 && overflow === 0 && !overflowSlot;
          const zIndex = active ? items.length + 2 : items.length - index;
          const frame = (
            <span className={cn("flex rounded-lg border-2 border-w-paper bg-w-paper shadow-[0_1px_0_rgb(var(--w-ink)/0.16)] transition-shadow duration-150", active && "ring-1 ring-w-ink")}>
              {item.node}
            </span>
          );
          return (
            <div key={item.key} style={{ zIndex }} className="relative flex">
              <AnimatePresence>
                {active && (
                  <motion.div
                    layoutId={`avatar-tip-${groupId}`}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.92, y: bottom ? -3 : 3 }}
                    animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: bottom ? -2 : 2 }}
                    transition={reduced ? { duration: 0.1 } : { layout: TOOLTIP_SPRING, opacity: { duration: 0.12 }, scale: { duration: 0.14 }, y: { duration: 0.14 } }}
                    className={cn(
                      "pointer-events-none absolute z-30",
                      alignRight ? "right-0" : "left-1/2 -translate-x-1/2",
                      bottom ? "top-full mt-2" : "bottom-full mb-2",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "absolute h-2 w-2 rotate-45 border-w-ink bg-w-invert",
                        alignRight ? "right-2.5" : "left-1/2 -translate-x-1/2",
                        bottom ? "-top-1 border-l-2 border-t-2" : "-bottom-1 border-b-2 border-r-2",
                      )}
                    />
                    <span className="relative block max-w-44 truncate whitespace-nowrap rounded-md border-2 border-w-ink bg-w-invert px-2 py-0.5 text-w-2xs font-semibold text-w-oninvert shadow-[0_2px_0_rgb(var(--w-ink))]">
                      {item.label}
                    </span>
                  </motion.div>
                )}
              </AnimatePresence>
              {item.onClick ? (
                <motion.button
                  type="button"
                  onClick={item.onClick}
                  onMouseEnter={() => setActiveKey(item.key)}
                  onFocus={() => setActiveKey(item.key)}
                  onBlur={() => setActiveKey((current) => (current === item.key ? null : current))}
                  aria-label={item.actionLabel ?? item.label}
                  whileHover={reduced ? undefined : { y: -4, scale: 1.08 }}
                  whileTap={reduced ? undefined : { y: -1, scale: 1 }}
                  transition={LIFT_SPRING}
                  className={cn("relative flex rounded-lg", FOCUS, "focus-visible:ring-offset-0")}
                >
                  {frame}
                </motion.button>
              ) : (
                <motion.div
                  onMouseEnter={() => setActiveKey(item.key)}
                  whileHover={reduced ? undefined : { y: -4, scale: 1.08 }}
                  transition={LIFT_SPRING}
                  className="relative flex rounded-lg"
                >
                  {frame}
                </motion.div>
              )}
            </div>
          );
        })}
        {overflow > 0 && (overflowSlot ?? (
          <span className="relative z-0 flex rounded-lg border-2 border-w-paper bg-w-paper shadow-[0_1px_0_rgb(var(--w-ink)/0.16)]">
            <span className="flex h-7 min-w-7 items-center justify-center rounded-md border border-w-line2 bg-w-sand px-1.5 text-w-2xs font-semibold tabular-nums text-w-text2">
              +{overflow}
            </span>
          </span>
        ))}
      </div>
    </LayoutGroup>
  );
}
