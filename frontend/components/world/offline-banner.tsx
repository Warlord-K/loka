"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { ArrowClockwise, WifiHigh, WifiSlash } from "@phosphor-icons/react";
import { isDesktopApp } from "@/lib/desktop";
import { useOnline } from "@/lib/use-online";
import { cn } from "@/lib/utils";
import { ConnectionMark } from "./connection-mark";
import { NOTICE_MOTION, SWAP_MOTION } from "./motion";
import { Shimmer } from "./shimmer";
import { BTN_SECONDARY_SM } from "./styles";
import { TOAST_CARD, TOAST_INNER, TOAST_TILE, TOAST_WIDTH, ToastDismissButton, ToastTimedBar, useToastHold } from "./toast-kit";

const SHOW_AFTER_MS = 8_000;
const FIRST_CONNECT_GRACE_MS = 20_000;
const BACK_FOR_MS = 2_500;

export const RECONNECT_EVENT = "world:reconnect";

type Phase = "hidden" | "down" | "back";

export function OfflineBanner({
  controlPlane,
  onHeightChange,
}: {
  controlPlane: "connecting" | "online" | "offline";
  onHeightChange?: (height: number) => void;
}) {
  const [phase, setPhase] = useState<Phase>("hidden");
  const [trying, setTrying] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [backCount, setBackCount] = useState(0);
  const wasOffline = useRef(false);
  const shownRef = useRef(false);
  const everOnline = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const network = useOnline();
  const down = !network || controlPlane !== "online";
  const { paused, bind } = useToastHold(phase !== "back");

  useLayoutEffect(() => {
    if (phase === "hidden") {
      onHeightChange?.(0);
      return;
    }
    const el = cardRef.current;
    if (!el) return;
    const report = () => {
      const h = el.offsetHeight;
      if (h > 0) onHeightChange?.(h);
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [phase, onHeightChange]);

  useEffect(() => () => onHeightChange?.(0), [onHeightChange]);

  useEffect(() => {
    if (down) {
      if (dismissed) return;
      const timer = window.setTimeout(
        () => {
          shownRef.current = true;
          setPhase("down");
        },
        !network ? 0 : everOnline.current ? SHOW_AFTER_MS : FIRST_CONNECT_GRACE_MS,
      );
      return () => window.clearTimeout(timer);
    }
    setDismissed(false);
    const firstConnect = !everOnline.current;
    everOnline.current = true;
    if (!shownRef.current) return;
    shownRef.current = false;
    if (firstConnect) {
      setPhase("hidden");
      return;
    }
    setBackCount((n) => n + 1);
    setPhase("back");
  }, [down, network, dismissed]);

  useEffect(() => {
    if (!network) {
      wasOffline.current = true;
      setRecovering(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setRecovering(true);
    const timer = window.setTimeout(() => setRecovering(false), SHOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [network]);

  useEffect(() => {
    if (!trying) return;
    const timer = window.setTimeout(() => setTrying(false), 2_500);
    return () => window.clearTimeout(timer);
  }, [trying]);

  const tryNow = () => {
    setTrying(true);
    window.dispatchEvent(new Event(RECONNECT_EVENT));
  };

  const dismiss = () => {
    if (phase === "down") setDismissed(true);
    shownRef.current = false;
    setPhase("hidden");
  };

  const back = phase === "back";
  const who = isDesktopApp() ? "Mac stays active" : "Agents stay on";
  const title = !network ? "No internet" : recovering ? "Connection is back" : "Can’t reach Loka";
  const detail = !network ? "Drafts send when back" : recovering ? "Catching up now" : who;
  const mark = back ? "ok" : !network ? "off" : recovering || controlPlane === "connecting" || trying ? "connecting" : "off";
  const bodyKey = back ? "back" : !network ? "network" : recovering ? "recovering" : "server";
  return (
    <MotionConfig reducedMotion="user">
      {phase !== "hidden" && <span hidden data-over-search="" />}
      <AnimatePresence mode="wait" initial={false}>
        {phase !== "hidden" && (
          <motion.div
            ref={cardRef}
            key="offline-banner"
            {...NOTICE_MOTION}
            {...bind}
            role="status"
            aria-live="polite"
            className={cn(TOAST_CARD, TOAST_WIDTH)}
          >
            <ToastDismissButton onClick={dismiss} />
            <div className={TOAST_INNER}>
              <div className="flex items-center gap-2.5 p-2 text-left">
                <span
                  className={cn(
                    TOAST_TILE,
                    "transition-colors duration-200",
                    back ? "bg-w-mint text-w-ok" : !network ? "bg-w-rose text-w-danger" : mark === "connecting" ? "bg-w-lemon" : "bg-w-rose",
                  )}
                >
                  {back ? (
                    <WifiHigh size={16} weight="bold" aria-hidden />
                  ) : !network ? (
                    <WifiSlash size={16} weight="bold" aria-hidden />
                  ) : (
                    <ConnectionMark state={mark} size={16} />
                  )}
                </span>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div key={bodyKey} {...SWAP_MOTION} className="flex min-w-0 flex-1 items-center gap-2">
                    {back ? (
                      <span className="flex min-w-0 flex-1 flex-col py-0.5 pr-1 leading-tight">
                        <span className="truncate text-w-sm font-semibold leading-snug text-w-strong">Back online</span>
                        <span className="truncate text-w-xs leading-snug text-w-muted">All caught up</span>
                      </span>
                    ) : (
                      <>
                        <span className="flex min-w-0 flex-1 flex-col py-0.5 leading-tight">
                          <span className="flex min-w-0 items-baseline gap-1.5">
                            <span className="truncate text-w-sm font-semibold leading-snug text-w-strong">{title}</span>
                            {network && !recovering && <Shimmer className="shrink-0 text-w-xs font-medium">{trying ? "Retrying" : "Reconnecting"}</Shimmer>}
                          </span>
                          {recovering ? (
                            <Shimmer className="truncate text-w-xs font-medium leading-snug">{detail}</Shimmer>
                          ) : (
                            <span className="truncate text-w-xs leading-snug text-w-muted">{detail}</span>
                          )}
                        </span>
                        {network && !recovering && (
                          <button type="button" onClick={tryNow} disabled={trying} className={cn(BTN_SECONDARY_SM, "shrink-0 whitespace-nowrap px-2.5")}>
                            <ArrowClockwise size={13} weight="bold" aria-hidden />
                            Try now
                          </button>
                        )}
                      </>
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
              {back && (
                <ToastTimedBar
                  durationMs={BACK_FOR_MS}
                  paused={paused}
                  resetKey={backCount}
                  onExpire={() => setPhase("hidden")}
                />
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
