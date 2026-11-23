"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { isDesktopApp } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { ConnectionMark } from "./connection-mark";
import { NOTICE_MOTION, SWAP_MOTION } from "./motion";
import { Shimmer } from "./shimmer";

const SHOW_AFTER_MS = 8_000;
const BACK_FOR_MS = 1_800;

type Phase = "hidden" | "down" | "back";

const CHIP =
  "pointer-events-auto flex min-h-12 max-w-full items-center gap-2.5 overflow-hidden rounded-xl border-2 border-w-ink bg-w-paper py-1.5 pl-1.5 pr-4 text-left shadow-[0_3px_0_rgb(var(--w-ink)),0_16px_32px_-16px_rgb(0_0_0/0.45)]";

export function OfflineBanner({ controlPlane }: { controlPlane: "connecting" | "online" | "offline" }) {
  const [phase, setPhase] = useState<Phase>("hidden");
  const shownRef = useRef(false);
  const down = controlPlane !== "online";

  useEffect(() => {
    if (down) {
      const timer = window.setTimeout(() => {
        shownRef.current = true;
        setPhase("down");
      }, SHOW_AFTER_MS);
      return () => window.clearTimeout(timer);
    }
    if (!shownRef.current) return;
    shownRef.current = false;
    setPhase("back");
    const timer = window.setTimeout(() => setPhase("hidden"), BACK_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [down]);

  const back = phase === "back";
  const who = isDesktopApp() ? "Agents on this Mac keep working" : "Agents keep working";
  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {phase !== "hidden" && (
          <motion.div key="offline" {...NOTICE_MOTION} layout role="status" aria-live="polite" className={CHIP}>
            <motion.span
              layout="position"
              className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg border-2 transition-colors duration-200", back ? "border-w-ok/40 bg-w-mint" : "border-w-line bg-w-sand")}
            >
              <ConnectionMark state={back ? "ok" : controlPlane === "connecting" ? "connecting" : "off"} size={16} />
            </motion.span>
            <AnimatePresence mode="popLayout" initial={false}>
              {back ? (
                <motion.span key="back" {...SWAP_MOTION} className="flex min-w-0 flex-col leading-tight">
                  <span className="whitespace-nowrap text-w-sm font-semibold text-w-strong">Back online</span>
                  <span className="whitespace-nowrap text-w-xs text-w-muted">Everything is up to date</span>
                </motion.span>
              ) : (
                <motion.span key="down" {...SWAP_MOTION} className="flex min-w-0 flex-col leading-tight">
                  <span className="whitespace-nowrap text-w-sm font-semibold text-w-strong">You’re offline</span>
                  <span className="flex min-w-0 items-center gap-1 whitespace-nowrap text-w-xs text-w-muted">
                    <span className="truncate">{who}.</span>
                    <Shimmer className="shrink-0">Reconnecting</Shimmer>
                  </span>
                </motion.span>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
