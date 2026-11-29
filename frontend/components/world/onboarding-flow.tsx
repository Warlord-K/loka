"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent, type FormEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ArrowRight, Camera, Check, Copy, Laptop, UploadSimple } from "@phosphor-icons/react";
import {
  FIRST_PARTY_AVATARS,
  notifyMeAvatar,
  renderPresetAvatar,
  squareAvatar,
  useAvatar,
  type HumanAvatarPreset,
} from "@/lib/avatars";
import { desktopApi, type DesktopStatus } from "@/lib/desktop";
import { lookFor } from "@/lib/looks";
import { cn } from "@/lib/utils";
import { worldApi, type OnboardingState, type OnboardingTool, type RunnerView } from "@/lib/world";
import { AgentAvatar, lookPortrait, portraitRendering, usePortrait } from "./channel-ui";
import type { Me } from "./hud";
import { useMediaQuery } from "./mobile-shell";
import { Shimmer } from "./shimmer";
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, FOCUS, PILL_NEUTRAL, PILL_OK, PILL_WARN, PIXEL } from "./styles";
import type { LokaLook } from "./types";

type StepKey = "you" | "mac" | "tools" | "goal";
type Phase = "active" | "saying" | "landing";

const NAME_MAX = 40;
const ONBOARDING_LOOKS = FIRST_PARTY_AVATARS.slice(0, 6);
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ACCEPTED_TYPES = /^image\/(png|jpeg|webp|gif|avif|svg\+xml)$/;
const GOAL_EXAMPLES = ["Chart the longest Collatz chain under 10M", "Compare 3 note apps on one page"];
const SKIP_GOAL = "Skip";
const CONNECT_WAIT_MS = 20000;

const STEPS: Record<StepKey | "done" | "skipped", { q: string; hint: string }> = {
  you: { q: "Hi, I'm Priya! What's your name?", hint: "Pick a look too. You can change it later." },
  mac: { q: "Can I move in on this Mac?", hint: "I'll work next to your code. Pause me any time." },
  tools: { q: "Sign me in to a coding tool.", hint: "One is enough. Run it, then check again." },
  goal: { q: "What should I do first?", hint: "Plain words work. Results land in our chat." },
  done: { q: "On it! See you at home.", hint: "" },
  skipped: { q: "See you at home!", hint: "" },
};

const PANE_CLASS =
  "col-start-1 row-start-1 flex min-w-0 flex-col transition-[opacity,transform,translate,filter,visibility] duration-250 ease-w-out motion-reduce:transform-none motion-reduce:blur-none";

function fitLineText(el: HTMLElement | null, text: string, minRatio = 0.68) {
  if (!el) return;
  el.style.fontSize = "";
  if (!text) return;
  const avail = el.clientWidth - 22;
  if (avail <= 0) return;
  const probe = document.createElement("span");
  probe.textContent = text;
  probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;pointer-events:none;font:inherit";
  el.appendChild(probe);
  const measured = probe.offsetWidth;
  probe.remove();
  if (measured > avail) {
    const base = parseFloat(getComputedStyle(el).fontSize) || 16;
    el.style.fontSize = `${Math.max(base * minRatio, (base * avail) / measured)}px`;
  }
}

function useFitLine(text: string, minRatio = 0.76) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => fitLineText(el, text, minRatio);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, minRatio]);
  return ref;
}

function PresetThumb({ preset }: { preset: HumanAvatarPreset }) {
  const portrait = usePortrait(preset.look, 4);
  const src = portrait?.url ?? preset.fallbackSrc;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className={cn(
        "h-full w-full select-none object-contain object-bottom",
        portrait ? portraitRendering(portrait) : "[image-rendering:pixelated]",
      )}
    />
  );
}

export function OnboardingFlow({
  me,
  assistantLook,
  desktop,
  agentName,
  onRename,
  onStarted,
  onReveal,
  onGetLandingSpot,
  onHideNpc,
  onLandNpc,
  onFinish,
}: {
  me: Me;
  assistantLook: LokaLook | null;
  desktop: boolean;
  agentName: (id: string | null) => string | null;
  onRename: (name: string) => Promise<boolean>;
  onStarted: (state: OnboardingState) => void;
  onReveal: () => void;
  onGetLandingSpot: (agentId: string | null) => { x: number; y: number; height: number } | null;
  onHideNpc: (agentId: string | null) => void;
  onLandNpc: (agentId: string) => void;
  onFinish: (agentId: string | null, skipped: boolean) => void;
}) {
  const reduced = Boolean(useReducedMotion());
  const phone = useMediaQuery("(max-width: 639px)");
  const existingAvatar = useAvatar(me.id);
  const priyaFallbackLook = useMemo(
    () =>
      lookFor({
        slug: "priya",
        look: { species: "peacock", archetype: "town keeper", palette: ["teal", "gold"], accessories: ["clipboard"] },
        persona: null,
      }),
    [],
  );
  const priyaPortrait = usePortrait(assistantLook ?? priyaFallbackLook, 6);

  const [native, setNative] = useState<DesktopStatus | null>(null);
  const [plan, setPlan] = useState<StepKey[]>(() => (desktop ? ["you", "mac", "tools", "goal"] : ["you", "goal"]));
  const [index, setIndex] = useState(0);
  const [state, setState] = useState<OnboardingState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("active");
  const [finishKind, setFinishKind] = useState<"done" | "skipped">("done");

  const [nameInput, setNameInput] = useState(me.name ?? "");
  const [preset, setPreset] = useState<HumanAvatarPreset>(FIRST_PARTY_AVATARS[0]);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [avatarTouched, setAvatarTouched] = useState(false);
  const [avatarGen, setAvatarGen] = useState(0);

  const [macName, setMacName] = useState("");
  const [goalText, setGoalText] = useState("");

  const overlayRef = useRef<HTMLDivElement>(null);
  const portraitRef = useRef<HTMLDivElement>(null);
  const timersRef = useRef<number[]>([]);
  const rafsRef = useRef<number[]>([]);
  const flyerRef = useRef<HTMLDivElement | null>(null);

  const step = plan[index] ?? plan[0];

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id);
      for (const id of rafsRef.current) window.cancelAnimationFrame(id);
      flyerRef.current?.remove();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  useEffect(() => {
    if (!desktop || state) return;
    setPlan((p) => (p.includes("tools") ? p : ["you", "mac", "tools", "goal"]));
  }, [desktop, state]);

  useEffect(() => {
    if (!desktop) return;
    let live = true;
    desktopApi.status().then(
      (status) => {
        if (!live) return;
        setNative(status);
        if (status.name) setMacName((cur) => cur || status.name);
        if (status.runner_id) setPlan((p) => p.filter((s) => s !== "mac"));
      },
      () => live && setPlan((p) => p.filter((s) => s !== "mac")),
    );
    return () => {
      live = false;
    };
  }, [desktop]);

  const moveTo = useCallback(
    (next: StepKey, nextPlan?: StepKey[]) => {
      const list = nextPlan ?? plan;
      if (nextPlan) setPlan(nextPlan);
      const at = list.indexOf(next);
      setIndex(Math.max(0, at));
      setError(null);
    },
    [plan],
  );

  const begin = useCallback(async () => {
    const started = await worldApi.startOnboarding();
    setState(started);
    onStarted(started);
    if (!started.pending) {
      onReveal();
      onFinish(started.agent_id, false);
      return null;
    }
    return started;
  }, [onFinish, onReveal, onStarted]);

  const afterSetup = useCallback(async () => {
    const started = await begin();
    if (!started) return;
    if (started.step && started.step !== "tools" && started.step !== "goal") {
      onReveal();
      onFinish(started.agent_id, false);
      return;
    }
    const needsTools = started.step === "tools";
    const nextPlan = needsTools
      ? plan.includes("tools")
        ? plan
        : ([...plan.slice(0, -1), "tools", "goal"] as StepKey[])
      : plan.filter((s) => s !== "tools");
    moveTo(needsTools ? "tools" : "goal", nextPlan);
  }, [begin, moveTo, onFinish, onReveal, plan]);

  const run = async (label: string, work: () => Promise<void>) => {
    if (busy || phase !== "active") return;
    setBusy(label);
    setError(null);
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof Error && problem.message ? problem.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const acceptPhoto = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      if (!ACCEPTED_TYPES.test(file.type)) {
        setError("Use a PNG, JPG, WebP, GIF, AVIF or SVG image.");
        return;
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        setError("That image is over 8 MB. Try a smaller one.");
        return;
      }
      setError(null);
      setPhotoUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(file);
      });
      setPhotoFile(file);
      setAvatarTouched(true);
      setAvatarGen((n) => n + 1);
    },
    [],
  );

  const pickPreset = useCallback((next: HumanAvatarPreset) => {
    setError(null);
    setPhotoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setPhotoFile(null);
    setPreset(next);
    setAvatarTouched(true);
    setAvatarGen((n) => n + 1);
  }, []);

  const clearPhoto = useCallback(() => {
    setPhotoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setPhotoFile(null);
    setAvatarTouched(true);
    setAvatarGen((n) => n + 1);
    setError(null);
  }, []);

  const submitYou = () =>
    run("you", async () => {
      const clean = nameInput.trim();
      if (!clean) return;
      if (clean !== (me.name ?? "").trim()) {
        const ok = await onRename(clean);
        if (!ok) throw new Error("Use letters or numbers, up to 40 characters.");
      }
      if (photoFile) {
        const blob = await squareAvatar(photoFile, 256);
        const { avatar } = await worldApi.setAvatar(blob);
        notifyMeAvatar(me.id, avatar);
      } else if (avatarTouched || !existingAvatar) {
        try {
          const presetSrc = lookPortrait(preset.look, 8)?.url ?? preset.fallbackSrc;
          const blob = await renderPresetAvatar(presetSrc, preset.tint, 256);
          const { avatar } = await worldApi.setAvatar(blob);
          notifyMeAvatar(me.id, avatar);
        } catch (err) {
          if (avatarTouched) throw err;
        }
      }
      if (plan.includes("mac")) moveTo("mac");
      else await afterSetup();
    });

  const connectMac = () =>
    run("mac", async () => {
      const status = await desktopApi.pair(macName.trim());
      setNative(status);
      const until = Date.now() + CONNECT_WAIT_MS;
      while (Date.now() < until) {
        const runners = await fetch("/api/world/runners", { cache: "no-store" })
          .then((r) => (r.ok ? (r.json() as Promise<RunnerView[]>) : []))
          .catch(() => [] as RunnerView[]);
        const mine = runners.find((runner) => runner.id === status.runner_id);
        if (mine?.status === "online" && mine.capabilities && Object.keys(mine.capabilities).length) break;
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
      await afterSetup();
    });

  const skipMac = () => run("skip-mac", afterSetup);

  const refreshTools = useCallback(() => {
    void run("check", async () => {
      const started = await begin();
      if (started && started.step !== "tools") moveTo("goal");
    });
  }, [begin, moveTo]);

  const toolsContinue = () =>
    run("tools", async () => {
      if (!state?.agent_id) return;
      await worldApi.send(state.agent_id, "Continue");
      const started = await begin();
      if (started && started.step === "tools") throw new Error("Sign in to Claude Code, Codex or Cursor first, then press Check again.");
      moveTo("goal");
    });

  const playLanding = useCallback(
    (agentId: string | null, skipped: boolean) => {
      setFinishKind(skipped ? "skipped" : "done");
      setPhase("saying");
      const sayWait = reduced ? 180 : 620;
      schedule(() => {
        const overlay = overlayRef.current;
        const portraitEl = portraitRef.current;
        const stageRect = overlay?.getBoundingClientRect();
        const fromRect = portraitEl?.getBoundingClientRect();
        if (agentId) onHideNpc(agentId);
        onReveal();
        setPhase("landing");

        const complete = () => {
          flyerRef.current?.remove();
          flyerRef.current = null;
          if (agentId) onLandNpc(agentId);
          schedule(() => onFinish(agentId, skipped), reduced ? 0 : 320);
        };

        const frame1 = window.requestAnimationFrame(() => {
          const frame2 = window.requestAnimationFrame(() => {
            const spot = onGetLandingSpot(agentId);
            const currentStage = overlayRef.current?.getBoundingClientRect() ?? stageRect;
            if (!overlay || !currentStage || !fromRect || !priyaPortrait?.url) {
              schedule(complete, reduced ? 180 : 720);
              return;
            }
            const targetW = spot ? spot.height * (14 / 17) : 42;
            const targetH = spot ? spot.height : 51;
            const tx = spot ? spot.x - targetW / 2 : currentStage.width * (phone ? 0.5 : 0.38) - targetW / 2;
            const ty = spot ? spot.y - targetH : currentStage.height * (phone ? 0.27 : 0.74) - targetH;

            const flyer = document.createElement("div");
            flyer.style.cssText = `position:absolute;left:${tx}px;top:${ty}px;width:${targetW}px;height:${targetH}px;z-index:90;pointer-events:none;transform-origin:center bottom`;
            const img = document.createElement("img");
            img.src = priyaPortrait.url;
            img.alt = "";
            img.style.cssText = `width:100%;height:100%;object-fit:contain;image-rendering:${priyaPortrait.smooth ? "auto" : "pixelated"}`;
            flyer.appendChild(img);
            overlay.appendChild(flyer);
            flyerRef.current = flyer;

            const fromX = fromRect.left - currentStage.left;
            const fromY = fromRect.top - currentStage.top;
            const dx = fromX - tx;
            const dy = fromY - ty;
            const sx = fromRect.width / Math.max(1, targetW);
            const sy = fromRect.height / Math.max(1, targetH);

            if (reduced) {
              const anim = flyer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, fill: "both" });
              anim.finished.then(complete, complete);
            } else {
              const anim = flyer.animate(
                [
                  { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 1 },
                  { transform: `translate(${dx * 0.45}px, ${dy * 0.45 - 60}px) scale(${(sx + 1) / 2})`, offset: 0.55 },
                  { transform: "translate(0px, 0px) scale(1.08, 0.9)", offset: 0.86 },
                  { transform: "translate(0px, 0px) scale(1, 1)" },
                ],
                { duration: 760, easing: "cubic-bezier(0.3, 0.7, 0.3, 1)", fill: "both" },
              );
              anim.finished.then(complete, complete);
            }
          });
          rafsRef.current.push(frame2);
        });
        rafsRef.current.push(frame1);
      }, sayWait);
    },
    [onFinish, onGetLandingSpot, onHideNpc, onLandNpc, onReveal, phone, priyaPortrait, reduced, schedule],
  );

  const sendGoal = (text: string, skipped: boolean) =>
    run(skipped ? "unsure" : "goal", async () => {
      const agent = state?.agent_id ?? (await begin())?.agent_id ?? null;
      if (!agent) return;
      await worldApi.send(agent, text);
      playLanding(agent, skipped);
    });

  useEffect(() => {
    if (step !== "tools" || phase !== "active") return;
    const onFocus = () => {
      if (!busy) refreshTools();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [busy, phase, refreshTools, step]);

  useEffect(() => {
    if (phase !== "active") return;
    const focusTimer = schedule(() => {
      const selector = step === "you" ? "#onboarding-name" : step === "mac" ? "#onboarding-device" : step === "goal" ? "#onboarding-goal" : null;
      if (!selector) return;
      const target = overlayRef.current?.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
    }, reduced ? 0 : 220);
    return () => window.clearTimeout(focusTimer);
  }, [phase, reduced, schedule, step]);

  const speakerKey = phase !== "active" ? finishKind : step;
  const speakerLine = STEPS[speakerKey];
  const toolsList = state?.tools ?? [];
  const toolsReady = toolsList.some((t) => t.coding && t.state === "ready");
  const speakerFirstName = agentName(state?.agent_id ?? me.main_agent_id);
  const titleText =
    speakerKey === "you" && speakerFirstName && speakerFirstName !== "Priya"
      ? `Hi, I'm ${speakerFirstName}! What's your name?`
      : speakerLine.q;
  const hintText =
    speakerKey === "tools" && toolsReady
      ? "You're ready to go. Add more or press Continue."
      : speakerLine.hint;
  const [typedCount, setTypedCount] = useState(0);

  useEffect(() => {
    if (reduced) {
      setTypedCount(titleText.length);
      return;
    }
    setTypedCount(0);
    const id = window.setInterval(() => {
      setTypedCount((count) => {
        const next = count + 2;
        if (next >= titleText.length) {
          window.clearInterval(id);
          return titleText.length;
        }
        return next;
      });
    }, 18);
    return () => window.clearInterval(id);
  }, [reduced, speakerKey, titleText]);

  const typingDone = typedCount >= titleText.length;
  const qRef = useFitLine(titleText, 0.68);
  const hintRef = useFitLine(hintText, 0.72);

  const shownQuestion = reduced ? titleText : titleText.slice(0, typedCount);

  const goalWords = useMemo(() => goalText.trim().split(/\s+/).filter(Boolean).length, [goalText]);

  const onPasteImage = (e: ReactClipboardEvent) => {
    if (step !== "you" || phase !== "active") return;
    for (const item of Array.from(e.clipboardData?.items ?? [])) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          acceptPhoto(file);
          break;
        }
      }
    }
  };

  const posFor = (k: StepKey): "before" | "now" | "after" => {
    const idx = plan.indexOf(k);
    if (idx === index) return "now";
    return idx < index ? "before" : "after";
  };

  return (
    <motion.div
      ref={overlayRef}
      key="onboarding"
      initial={false}
      onPaste={onPasteImage}
      className={cn(
        "absolute inset-0 z-[85] flex items-center justify-center p-3 transition-[opacity,backdrop-filter] duration-700 ease-w-out sm:p-6",
        phase === "landing"
          ? "pointer-events-none bg-transparent opacity-0 backdrop-blur-none"
          : "bg-[linear-gradient(180deg,rgb(var(--w-paper)/0.16)_0%,rgb(var(--w-scrim)/0.06)_45%,rgb(var(--w-scrim)/0.38)_100%)] opacity-100 backdrop-blur-[10px] dark:bg-[linear-gradient(180deg,rgb(var(--w-scrim)/0.5),rgb(var(--w-scrim)/0.72))]",
      )}
    >
      <motion.section
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        style={{ fontSize: "clamp(0.9375rem, 0.5rem + 0.55vw, 1.45rem)" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0, transition: { duration: reduced ? 0.16 : 0.42, ease: [0.22, 1, 0.36, 1] } }}
        className="grid w-[min(38em,100%)] max-h-full grid-cols-[minmax(0,1fr)] gap-[0.8em] overflow-y-auto pt-[1em] pb-[0.5em] scrollbar-none"
      >
        <div className="flex items-end gap-[0.8em]">
          <div
            ref={portraitRef}
            className={cn(
              "shrink-0 transition-opacity duration-150",
              phase === "landing" ? "opacity-0" : "opacity-100",
            )}
          >
            <AgentAvatar
              portrait={priyaPortrait}
              size={phone ? "4.2em" : "5.1em"}
              tall
              rounded="rounded-[0.9em]"
              className="bg-w-mint shadow-[0_0.2em_0_rgb(var(--w-ink))]"
            />
          </div>
          <div
            className={cn(
              "relative min-w-0 flex-1 rounded-[1em_1em_1em_0.4em] border-2 border-w-ink bg-w-paper px-[1.05em] py-[0.85em] shadow-[0_0.2em_0_rgb(var(--w-ink))] transition-[opacity,transform] duration-250 ease-w-out",
              phase === "landing" && (reduced ? "opacity-0" : "-translate-y-[0.3em] opacity-0"),
            )}
          >
            <svg
              viewBox="0 0 14 18"
              aria-hidden
              className="pointer-events-none absolute -left-[0.72em] bottom-[0.65em] h-[1.05em] w-[0.82em] overflow-visible"
            >
              <path d="M1 10.5 L14 17.5 L14 14.5 L1 8.5 Z" className="fill-w-ink" />
              <path d="M15.5 2 L1.8 8.8 Q0.8 9.2 1.8 9.8 L15.5 15 Z" className="fill-w-paper" />
              <path d="M14 2 L1.8 8.8 Q0.8 9.2 1.8 9.8 L14 15" fill="none" stroke="rgb(var(--w-ink))" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </svg>
            <div
              className="absolute -top-[0.72em] right-[0.9em] flex gap-[0.3em] rounded-full border-2 border-w-ink bg-w-paper px-[0.5em] py-[0.26em]"
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin={1}
              aria-valuemax={plan.length}
              aria-valuenow={phase === "active" ? index + 1 : plan.length}
            >
              {plan.map((k, i) => {
                const done = phase !== "active" || i < index;
                const current = phase === "active" && i === index;
                return (
                  <span
                    key={k}
                    className={cn(
                      "h-[0.45em] rounded-full transition-[width,background-color] duration-300 ease-w-out",
                      current ? "w-[1.15em] bg-w-teal" : done ? "w-[0.45em] bg-w-teal" : "w-[0.45em] bg-w-line2",
                    )}
                  />
                );
              })}
            </div>
            <p
              id="onboarding-title"
              ref={qRef}
              aria-live="polite"
              className={cn(PIXEL, "min-h-[1.25em] overflow-hidden whitespace-nowrap text-[1.28em] leading-[1.25] text-w-strong")}
            >
              {shownQuestion}
              {!reduced && <span aria-hidden className="ml-[0.12em] inline-block h-[1em] w-[0.42em] translate-y-[0.12em] bg-w-teal animate-w-caret" />}
            </p>
            <p
              ref={hintRef}
              className={cn(
                "mt-[0.3em] min-h-[1.3em] overflow-hidden text-ellipsis whitespace-nowrap text-[0.9em] leading-[1.4] text-w-text2 transition-[opacity,transform] duration-300 ease-w-out",
                hintText && (typingDone || reduced) ? "translate-y-0 opacity-100" : "translate-y-[0.2em] opacity-0",
              )}
            >
              {hintText}
            </p>
          </div>
        </div>

        <div
          className={cn(
            "rounded-[1em] border-2 border-w-ink bg-w-card p-[1.05em] shadow-[0_0.2em_0_rgb(var(--w-ink)),0_1.5em_3.5em_-1.5em_rgb(0_0_0/0.5)] transition-[opacity,transform] duration-250 ease-w-out",
            phase !== "active" && (reduced ? "pointer-events-none opacity-0" : "pointer-events-none translate-y-[0.6em] scale-[0.98] opacity-0"),
          )}
        >
          <div className="grid grid-cols-[minmax(0,1fr)]">
            {plan.map((k) => {
              const pos = posFor(k);
              const active = pos === "now" && phase === "active";
              const hiddenClass =
                pos === "before"
                  ? reduced
                    ? "pointer-events-none invisible opacity-0"
                    : "pointer-events-none invisible -translate-x-[1.1em] opacity-0 blur-[2px]"
                  : reduced
                    ? "pointer-events-none invisible opacity-0"
                    : "pointer-events-none invisible translate-x-[1.1em] opacity-0 blur-[2px]";

              return (
                <div
                  key={k}
                  inert={!active || undefined}
                  aria-hidden={!active}
                  className={cn(
                    PANE_CLASS,
                    pos === "now" ? "visible translate-x-0 opacity-100 blur-none delay-75" : hiddenClass,
                  )}
                >
                  {k === "you" && (
                    <YouPane
                      me={me}
                      name={nameInput}
                      onNameChange={(v) => {
                        setNameInput(v);
                        if (error) setError(null);
                      }}
                      preset={preset}
                      photoUrl={photoUrl}
                      existingAvatar={avatarTouched ? null : existingAvatar}
                      avatarGen={avatarGen}
                      reduced={reduced}
                      onPickPreset={pickPreset}
                      onAcceptPhoto={acceptPhoto}
                      onClearPhoto={clearPhoto}
                      error={active ? error : null}
                      busy={busy === "you"}
                      onSubmit={submitYou}
                    />
                  )}
                  {k === "mac" && (
                    <MacPane
                      macName={macName}
                      onMacNameChange={(v) => {
                        setMacName(v);
                        if (error) setError(null);
                      }}
                      connected={Boolean(native?.runner_id) || index > plan.indexOf("mac")}
                      connecting={busy === "mac"}
                      skipping={busy === "skip-mac"}
                      busy={Boolean(busy)}
                      error={active ? error : null}
                      onBack={() => moveTo(plan[index - 1])}
                      onSkip={skipMac}
                      onConnect={connectMac}
                      onContinue={() => void run("mac", afterSetup)}
                    />
                  )}
                  {k === "tools" && (
                    <ToolsPane
                      tools={toolsList}
                      ready={toolsReady}
                      busy={busy}
                      error={active ? error : null}
                      onBack={() => moveTo(plan[index - 1])}
                      onCheck={refreshTools}
                      onContinue={toolsContinue}
                    />
                  )}
                  {k === "goal" && (
                    <GoalPane
                      goal={goalText}
                      words={goalWords}
                      onGoalChange={(v) => {
                        setGoalText(v);
                        if (error) setError(null);
                      }}
                      canBack={index > 0}
                      busy={busy}
                      error={active ? error : null}
                      onBack={() => moveTo(plan[index - 1])}
                      onSkip={() => void sendGoal(SKIP_GOAL, true)}
                      onSubmit={() => void sendGoal(goalText.trim(), false)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

      </motion.section>
    </motion.div>
  );
}

function YouPane({
  me,
  name,
  onNameChange,
  preset,
  photoUrl,
  existingAvatar,
  avatarGen,
  reduced,
  onPickPreset,
  onAcceptPhoto,
  onClearPhoto,
  error,
  busy,
  onSubmit,
}: {
  me: Me;
  name: string;
  onNameChange: (value: string) => void;
  preset: HumanAvatarPreset;
  photoUrl: string | null;
  existingAvatar: string | null;
  avatarGen: number;
  reduced: boolean;
  onPickPreset: (preset: HumanAvatarPreset) => void;
  onAcceptPhoto: (file: File | null | undefined) => void;
  onClearPhoto: () => void;
  error: string | null;
  busy: boolean;
  onSubmit: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const selectedPortrait = usePortrait(preset.look, 6);
  const displayPhoto = photoUrl ?? existingAvatar;
  const presetSrc = selectedPortrait?.url ?? preset.fallbackSrc;
  const showingPreset = !displayPhoto;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && !busy) onSubmit();
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    onAcceptPhoto(e.dataTransfer.files?.[0]);
  };

  const moveFocus = (dir: number, current: HTMLElement) => {
    const items = Array.from(groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
    const at = items.indexOf(current as HTMLButtonElement);
    if (at < 0 || !items.length) return;
    items[(at + dir + items.length) % items.length]?.focus();
  };

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col">
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml"
        className="hidden"
        onChange={(e) => {
          onAcceptPhoto(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      <div className="flex items-center gap-[1em]">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          aria-label="Upload a profile photo"
          style={{ backgroundColor: displayPhoto ? "rgb(var(--w-sand))" : preset.tint }}
          className={cn(
            "group relative h-[4.1em] w-[4.1em] shrink-0 rounded-[0.95em] border-2 border-w-ink p-0 shadow-[0_0.2em_0_rgb(var(--w-ink))] transition-[transform,translate,scale,background-color] duration-150 ease-w-press active:scale-95 motion-reduce:transform-none",
            dragOver && "outline-3 outline-dashed outline-w-teal outline-offset-3",
            FOCUS,
          )}
        >
          <span className="absolute inset-0 overflow-hidden rounded-[calc(0.95em-2px)]">
            {displayPhoto ? (
              <img key={`photo-${avatarGen}`} src={displayPhoto} alt="" draggable={false} className={cn("h-full w-full object-cover", !reduced && avatarGen > 0 && "animate-pop-in")} />
            ) : (
              <img
                key={`preset-${preset.id}-${avatarGen}`}
                src={presetSrc}
                alt=""
                draggable={false}
                className={cn(
                  "h-full w-full object-contain object-[center_88%]",
                  selectedPortrait ? portraitRendering(selectedPortrait) : "[image-rendering:pixelated]",
                  !reduced && avatarGen > 0 && "animate-pop-in",
                )}
              />
            )}
          </span>
          <span aria-hidden className="absolute -bottom-[0.35em] -right-[0.35em] grid h-[1.55em] w-[1.55em] place-items-center rounded-[0.5em] border-2 border-w-ink bg-w-paper text-w-strong transition-colors group-hover:bg-w-sand">
            <Camera size="0.85em" weight="bold" />
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <label htmlFor="onboarding-name" className="mb-[0.35em] block text-[0.8em] font-semibold text-w-text2">
            Your name
          </label>
          <input
            id="onboarding-name"
            value={name}
            maxLength={NAME_MAX}
            autoComplete="given-name"
            onChange={(e) => onNameChange(e.target.value)}
            placeholder={me.name ? me.name : "e.g. Maya"}
            className="h-[2.65em] w-full rounded-[0.7em] border-2 border-w-line2 bg-w-field px-[0.85em] text-[1em] text-w-strong outline-hidden transition-[border-color,box-shadow] duration-150 placeholder:text-w-muted/80 focus:border-w-ink focus:shadow-[0_0_0_0.22em_rgb(var(--w-teal)/0.2)] dark:focus:border-w-teal2"
          />
        </div>
      </div>

      <div className="mt-[0.95em]">
        <div className="mb-[0.45em] flex items-center justify-between gap-2">
          <span className="text-[0.8em] font-semibold text-w-text2">Your look</span>
          {photoUrl && (
            <button
              type="button"
              onClick={onClearPhoto}
              className={cn("text-[0.78em] font-medium text-w-text2 underline underline-offset-3 decoration-w-text2/40 hover:text-w-strong hover:decoration-w-strong", FOCUS)}
            >
              Remove photo
            </button>
          )}
        </div>

        <div
          ref={groupRef}
          role="radiogroup"
          aria-label="Your look"
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") {
              e.preventDefault();
              moveFocus(1, e.target as HTMLElement);
            } else if (e.key === "ArrowLeft") {
              e.preventDefault();
              moveFocus(-1, e.target as HTMLElement);
            }
          }}
          className="grid w-[min(100%,25.5em)] grid-cols-7 gap-[0.45em] max-[440px]:gap-[0.3em]"
        >
          {ONBOARDING_LOOKS.map((item) => {
            const picked = showingPreset && preset.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={picked}
                aria-label={item.label}
                title={item.label}
                style={{ backgroundColor: item.tint }}
                onClick={() => onPickPreset(item)}
                className={cn(
                  "relative aspect-square w-full overflow-hidden rounded-[0.55em] border-2 p-0.5 transition-[transform,translate,scale,border-color,box-shadow] duration-150 ease-w-press hover:scale-[1.04] active:scale-95 motion-reduce:transform-none",
                  picked ? "border-w-ink shadow-[0_0.15em_0_rgb(var(--w-ink))]" : "border-w-ink/35 hover:border-w-ink/70",
                  FOCUS,
                )}
              >
                <PresetThumb preset={item} />
                <span
                  aria-hidden
                  className={cn(
                    "absolute right-[0.12em] top-[0.12em] grid h-[1em] w-[1em] place-items-center rounded-[0.25em] bg-w-teal text-w-strong ring-1 ring-w-ink transition-transform duration-200 ease-w-press",
                    picked ? "scale-100" : "scale-0",
                  )}
                >
                  <Check size="0.7em" weight="bold" />
                </span>
              </button>
            );
          })}

          <button
            type="button"
            role="radio"
            aria-checked={Boolean(photoUrl)}
            aria-label="Upload a photo"
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className={cn(
              "relative grid aspect-square w-full place-items-center overflow-hidden rounded-[0.55em] border-2 bg-w-sand/35 font-semibold text-w-text2 transition-[transform,translate,scale,border-color,box-shadow] duration-150 ease-w-press hover:scale-[1.04] active:scale-95 motion-reduce:transform-none",
              photoUrl ? "border-solid border-w-ink shadow-[0_0.15em_0_rgb(var(--w-ink))]" : "border-dashed border-w-line2 hover:border-w-ink/60",
              FOCUS,
            )}
          >
            {photoUrl ? (
              <>
                <img src={photoUrl} alt="" className="h-full w-full object-cover" />
                <span
                  aria-hidden
                  className="absolute right-[0.12em] top-[0.12em] grid h-[1em] w-[1em] place-items-center rounded-[0.25em] bg-w-teal text-w-strong ring-1 ring-w-ink"
                >
                  <Check size="0.7em" weight="bold" />
                </span>
              </>
            ) : (
              <span className="grid justify-items-center gap-[0.12em] text-[0.62em] leading-none">
                <UploadSimple size="1.25em" weight="bold" />
                <span>Photo</span>
              </span>
            )}
          </button>
        </div>
      </div>

      <p role="alert" aria-live="polite" className="mt-[0.45em] min-h-[1.2em] text-[0.78em] text-w-danger">
        {error ?? ""}
      </p>

      <div className="mt-auto flex items-center justify-end gap-[0.6em] pt-[0.6em] max-sm:flex-col-reverse max-sm:items-stretch">
        <button type="submit" disabled={busy || !name.trim()} className={cn(BTN_PRIMARY, "h-[2.75em] px-[1.1em] text-[0.95em] max-sm:h-[3em] max-sm:w-full")}>
          {busy ? (
            <Shimmer>Saving</Shimmer>
          ) : (
            <>
              Continue
              <ArrowRight size="1.05em" weight="bold" />
            </>
          )}
        </button>
      </div>
    </form>
  );
}

function MacPane({
  macName,
  onMacNameChange,
  connected,
  connecting,
  skipping,
  busy,
  error,
  onBack,
  onSkip,
  onConnect,
  onContinue,
}: {
  macName: string;
  onMacNameChange: (value: string) => void;
  connected: boolean;
  connecting: boolean;
  skipping: boolean;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSkip: () => void;
  onConnect: () => void;
  onContinue: () => void;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (connected) {
      onContinue();
      return;
    }
    if (macName.trim()) onConnect();
  };
  return (
    <form onSubmit={submit} className="flex flex-1 flex-col">
      <label htmlFor="onboarding-device" className="mb-[0.4em] block text-[0.8em] font-semibold text-w-text2">
        Name this Mac
      </label>
      <input
        id="onboarding-device"
        value={macName}
        maxLength={60}
        onChange={(e) => onMacNameChange(e.target.value)}
        placeholder="My MacBook"
        className="h-[2.65em] w-full rounded-[0.7em] border-2 border-w-line2 bg-w-field px-[0.85em] text-[1em] text-w-strong outline-hidden transition-[border-color,box-shadow] duration-150 placeholder:text-w-muted/80 focus:border-w-ink focus:shadow-[0_0_0_0.22em_rgb(var(--w-teal)/0.2)] dark:focus:border-w-teal2"
      />
      <div className="mt-[0.8em] flex items-center gap-[0.8em] rounded-[0.8em] border-[1.5px] border-w-line bg-w-paper px-[0.85em] py-[0.8em]">
        <span className="grid h-[2.6em] w-[2.6em] shrink-0 place-items-center rounded-[0.65em] bg-w-sand text-w-strong">
          <Laptop size="1.4em" weight="duotone" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[0.93em] font-semibold text-w-strong">{macName.trim() || "This Mac"}</span>
          <span className="block text-[0.8em] text-w-muted">Shows up in Settings, Devices</span>
        </span>
        <span className={cn(connected ? PILL_OK : PILL_NEUTRAL, "ml-auto shrink-0 whitespace-nowrap py-[0.3em] px-[0.55em]")}>
          {connecting ? (
            <Shimmer>Connecting</Shimmer>
          ) : connected ? (
            <>
              <Check size="0.9em" weight="bold" />
              Connected
            </>
          ) : (
            "Not connected"
          )}
        </span>
      </div>

      <p role="alert" aria-live="polite" className="mt-[0.45em] min-h-[1.2em] text-[0.78em] text-w-danger">
        {error ?? ""}
      </p>

      <div className="mt-auto flex items-center justify-between gap-[0.6em] pt-[0.6em] max-sm:grid max-sm:grid-cols-2 max-sm:gap-[0.55em]">
        <button type="button" disabled={busy} onClick={onBack} className={cn(BTN_SECONDARY, "h-[2.75em] px-[0.95em] text-[0.92em] max-sm:order-2 max-sm:h-[2.85em] max-sm:w-full")}>
          <ArrowLeft size="1em" weight="bold" />
          Back
        </button>
        <div className="flex items-center gap-[0.6em] max-sm:contents">
          {!connected && (
            <button type="button" disabled={busy} onClick={onSkip} className={cn(BTN_SECONDARY, "h-[2.75em] px-[0.95em] text-[0.92em] max-sm:order-3 max-sm:h-[2.85em] max-sm:w-full")}>
              {skipping ? <Shimmer>Getting ready</Shimmer> : "Not now"}
            </button>
          )}
          <button type="submit" disabled={busy || (!connected && !macName.trim())} className={cn(BTN_PRIMARY, "h-[2.75em] px-[1.15em] text-[0.95em] max-sm:order-1 max-sm:col-span-2 max-sm:h-[3em] max-sm:w-full")}>
            {connecting ? (
              <Shimmer>Connecting</Shimmer>
            ) : (
              <>
                {connected ? "Continue" : "Connect"}
                <ArrowRight size="1.05em" weight="bold" />
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  );
}

function ToolsPane({
  tools,
  ready,
  busy,
  error,
  onBack,
  onCheck,
  onContinue,
}: {
  tools: OnboardingTool[];
  ready: boolean;
  busy: string | null;
  error: string | null;
  onBack: () => void;
  onCheck: () => void;
  onContinue: () => void;
}) {
  const coding = tools.filter((t) => t.coding);
  const gh = tools.find((t) => t.key === "gh");
  const [ghCopied, setGhCopied] = useState(false);
  const ghCmd = gh ? (gh.state === "missing" ? `${gh.install} && ${gh.sign_in}` : gh.sign_in) : "";

  const copyGh = () => {
    if (!ghCmd) return;
    void navigator.clipboard?.writeText(ghCmd).then(() => {
      setGhCopied(true);
      window.setTimeout(() => setGhCopied(false), 1200);
    });
  };

  return (
    <div className="flex flex-1 flex-col">
      <ul className="divide-y-[1.5px] divide-w-line overflow-hidden rounded-[0.8em] border-[1.5px] border-w-line bg-w-paper">
        {coding.map((tool) => (
          <ToolRow key={tool.key} tool={tool} />
        ))}
      </ul>

      {gh && (
        <p className="mt-[0.6em] flex items-center gap-[0.35em] overflow-hidden whitespace-nowrap text-[0.8em] text-w-muted">
          <span>GitHub CLI</span>
          {gh.state === "ready" ? (
            <>
              <span className="inline-flex items-center gap-[0.2em] font-semibold text-w-ok">
                <Check size="0.9em" weight="bold" />
                Ready
              </span>
              <span className="truncate">agents can open pull requests</span>
            </>
          ) : (
            <>
              <span>(optional):</span>
              <code className="min-w-0 flex-1 truncate font-mono text-w-text2" title={ghCmd}>
                {ghCmd}
              </code>
              <button
                type="button"
                onClick={copyGh}
                aria-label="Copy the GitHub CLI command"
                className={cn(
                  "grid h-[1.6em] w-[1.6em] shrink-0 place-items-center rounded-[0.4em] border border-w-line2 bg-w-card text-w-text2 transition-colors hover:bg-w-sand hover:text-w-text",
                  FOCUS,
                )}
              >
                {ghCopied ? <Check size="0.85em" weight="bold" /> : <Copy size="0.85em" weight="bold" />}
              </button>
            </>
          )}
        </p>
      )}

      <p role="alert" aria-live="polite" className="mt-[0.45em] min-h-[1.2em] text-[0.78em] text-w-danger">
        {error ?? ""}
      </p>

      <div className="mt-auto flex items-center justify-between gap-[0.6em] pt-[0.6em] max-sm:grid max-sm:grid-cols-2 max-sm:gap-[0.55em]">
        <button type="button" disabled={Boolean(busy)} onClick={onBack} className={cn(BTN_SECONDARY, "h-[2.75em] px-[0.95em] text-[0.92em] max-sm:order-2 max-sm:h-[2.85em] max-sm:w-full")}>
          <ArrowLeft size="1em" weight="bold" />
          Back
        </button>
        <div className="flex items-center gap-[0.6em] max-sm:contents">
          <button type="button" disabled={Boolean(busy)} onClick={onCheck} className={cn(BTN_SECONDARY, "h-[2.75em] px-[1.05em] text-[0.92em] max-sm:order-3 max-sm:h-[2.85em] max-sm:w-full")}>
            {busy === "check" ? <Shimmer>Checking</Shimmer> : "Check again"}
          </button>
          <button type="button" disabled={Boolean(busy) || !ready} onClick={onContinue} className={cn(BTN_PRIMARY, "h-[2.75em] px-[1.15em] text-[0.95em] max-sm:order-1 max-sm:col-span-2 max-sm:h-[3em] max-sm:w-full")}>
            {busy === "tools" ? (
              <Shimmer>Continuing</Shimmer>
            ) : (
              <>
                Continue
                <ArrowRight size="1.05em" weight="bold" />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function ToolRow({ tool }: { tool: OnboardingTool }) {
  const [copied, setCopied] = useState(false);
  const command = tool.state === "missing" ? `${tool.install} && ${tool.sign_in}` : tool.sign_in;
  const runnable = !command.startsWith("add ") && !command.startsWith("set ");
  const status = tool.state === "ready" ? "Ready" : tool.state === "signed_out" ? "Sign in needed" : "Not installed";

  const copy = () => {
    void navigator.clipboard?.writeText(command).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };

  return (
    <li className="grid min-h-[3.6em] grid-cols-[minmax(0,1fr)_auto_2em] items-center gap-[0.65em] px-[0.8em] py-[0.55em]">
      <span className="grid min-w-0">
        <span className="truncate text-[0.93em] font-semibold text-w-strong">{tool.name}</span>
        {tool.state === "ready" ? (
          <span className="text-[0.78em] text-w-ok">Signed in</span>
        ) : (
          <code className="truncate font-mono text-[0.78em] text-w-muted" title={command}>
            {command}
          </code>
        )}
      </span>
      <span
        className={cn(
          tool.state === "ready" ? PILL_OK : tool.state === "signed_out" ? PILL_WARN : PILL_NEUTRAL,
          "whitespace-nowrap py-[0.3em] px-[0.55em]",
        )}
      >
        {tool.state === "ready" && <Check size="0.9em" weight="bold" />}
        {status}
      </span>
      {tool.state === "ready" || !runnable ? (
        <span />
      ) : (
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy the ${tool.name} command`}
          className={cn(
            "grid h-[2em] w-[2em] place-items-center rounded-[0.55em] border-[1.5px] border-w-line2 bg-w-card p-0! text-w-text2 transition-colors hover:bg-w-sand hover:text-w-text",
            FOCUS,
          )}
        >
          {copied ? <Check size="1em" weight="bold" /> : <Copy size="1em" weight="bold" />}
        </button>
      )}
    </li>
  );
}

function GoalPane({
  goal,
  words,
  onGoalChange,
  canBack,
  busy,
  error,
  onBack,
  onSkip,
  onSubmit,
}: {
  goal: string;
  words: number;
  onGoalChange: (value: string) => void;
  canBack: boolean;
  busy: string | null;
  error: string | null;
  onBack: () => void;
  onSkip: () => void;
  onSubmit: () => void;
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (words >= 2 && !busy) onSubmit();
  };

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col">
      <label htmlFor="onboarding-goal" className="sr-only">
        Your first quest
      </label>
      <textarea
        id="onboarding-goal"
        ref={areaRef}
        value={goal}
        maxLength={2000}
        onChange={(e) => onGoalChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder="e.g. Fix the flaky login test in acme/web"
        className="h-[5.8em] w-full resize-none rounded-[0.7em] border-2 border-w-line2 bg-w-field px-[0.85em] py-[0.7em] text-[1em] leading-[1.45] text-w-strong outline-hidden transition-[border-color,box-shadow] duration-150 placeholder:text-w-muted/80 focus:border-w-ink focus:shadow-[0_0_0_0.22em_rgb(var(--w-teal)/0.2)] dark:focus:border-w-teal2"
      />
      <div className="mt-[0.65em] flex flex-wrap gap-[0.45em]">
        {GOAL_EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => {
              onGoalChange(example);
              areaRef.current?.focus();
            }}
            className={cn(
              "max-w-full truncate rounded-lg border-[1.5px] border-w-line2 bg-w-paper px-[0.75em] py-[0.36em] text-left text-[0.84em] text-w-text2 transition-[border-color,color,transform] duration-150 hover:border-w-ink hover:text-w-text active:scale-[0.97]",
              FOCUS,
              "focus-visible:ring-offset-0",
            )}
          >
            {example}
          </button>
        ))}
      </div>

      <p role="alert" aria-live="polite" className="mt-[0.45em] min-h-[1.2em] text-[0.78em] text-w-danger">
        {error ?? ""}
      </p>

      <div className="mt-auto flex items-center justify-between gap-[0.6em] pt-[0.6em] max-sm:grid max-sm:grid-cols-2 max-sm:gap-[0.55em]">
        {canBack ? (
          <button type="button" disabled={Boolean(busy)} onClick={onBack} className={cn(BTN_SECONDARY, "h-[2.75em] px-[0.95em] text-[0.92em] max-sm:order-2 max-sm:h-[2.85em] max-sm:w-full")}>
            <ArrowLeft size="1em" weight="bold" />
            Back
          </button>
        ) : (
          <span className="max-sm:hidden" />
        )}
        <div className="flex items-center gap-[0.6em] max-sm:contents">
          <button type="button" disabled={Boolean(busy)} onClick={onSkip} className={cn(BTN_SECONDARY, "h-[2.75em] px-[0.95em] text-[0.92em] max-sm:order-3 max-sm:h-[2.85em] max-sm:w-full", !canBack && "max-sm:col-span-2")}>
            {busy === "unsure" ? <Shimmer>One moment</Shimmer> : "Skip for now"}
          </button>
          <button type="submit" disabled={Boolean(busy) || words < 2} className={cn(BTN_PRIMARY, "h-[2.75em] px-[1.15em] text-[0.95em] max-sm:order-1 max-sm:col-span-2 max-sm:h-[3em] max-sm:w-full")}>
            {busy === "goal" ? (
              <Shimmer>Starting</Shimmer>
            ) : (
              <>
                Start quest
                <ArrowRight size="1.05em" weight="bold" />
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  );
}
