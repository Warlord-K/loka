"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent, type FormEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, ChatCircleDots, Check, Copy, House, Laptop, ShuffleSimple, UploadSimple, X } from "@phosphor-icons/react";
import {
  FIRST_PARTY_AVATARS,
  notifyMeAvatar,
  cropAvatarFile,
  renderPresetAvatar,
  useAvatar,
  type AvatarCrop,
  type HumanAvatarPreset,
} from "@/lib/avatars";
import { desktopApi, isDesktopApp, type DesktopStatus } from "@/lib/desktop";
import { qk } from "@/lib/query-keys";
import { IntegrationMark } from "../brand-marks";
import { refreshReadiness, useReadiness } from "./setup-hint";
import { lookFor } from "@/lib/looks";
import { cn } from "@/lib/utils";
import { worldApi, type ConnectionsOverview, type FeatureReadiness, type OnboardingState, type OnboardingTool, type RunnerView } from "@/lib/world";
import { AgentAvatar, lookPortrait, usePortrait } from "./channel-ui";
import { playArrival } from "./arrive";
import { AvatarCropper, CENTERED_CROP } from "./avatar-cropper";
import { AvatarLattice } from "./avatar-lattice";
import type { Me } from "./hud";
import { useMediaQuery } from "./mobile-shell";
import { Shimmer } from "./shimmer";
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, FOCUS, PILL_NEUTRAL, PILL_OK, PILL_WARN, PIXEL } from "./styles";
import type { LokaLook } from "./types";

type StepKey = "you" | "mac" | "tools" | "connect" | "goal";
type Phase = "active" | "saying" | "landing";

const NAME_MAX = 40;
const LOOK_BTN =
  "inline-flex h-[2em] shrink-0 items-center gap-[0.35em] whitespace-nowrap rounded-[0.55em] border-2 border-w-line2 bg-w-paper px-[0.6em] text-[0.78em] font-semibold text-w-text2 transition-[border-color,background-color,color,transform,translate,scale] duration-150 ease-w-press hover:border-w-ink/60 hover:text-w-strong active:scale-95 motion-reduce:transform-none";
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ACCEPTED_TYPES = /^image\/(png|jpeg|webp|gif|avif|svg\+xml)$/;
const GOAL_EXAMPLES = ["Chart the longest Collatz chain under 10M", "Compare 3 note apps on one page"];
const SKIP_GOAL = "Skip";
const CONNECT_WAIT_MS = 20000;
const RESUME_KEY = "world.onboarding.resume";
const CONNECT_DONE = "Continue";
const CONNECT_LATER = "Skip for now";

const STEPS: Record<StepKey | "done" | "skipped", { q: string; hint: string }> = {
  you: { q: "Hi, I'm Priya! What's your name?", hint: "Pick an avatar too. You can change it later." },
  mac: { q: "Can I move in on this Mac?", hint: "I'll work next to your code. Pause me any time." },
  tools: { q: "Sign me in to a coding tool.", hint: "One is enough. Run it, then check again." },
  connect: { q: "Want me plugged into your tools?", hint: "Pick any you use. Each one asks before it shares." },
  goal: { q: "What should I do first?", hint: "Plain words work. Results land in our chat." },
  done: { q: "On it! Meet me in our chat.", hint: "" },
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

export function OnboardingFlow({
  me,
  assistantLook,
  desktop,
  agentName,
  onRename,
  onStarted,
  onReveal,
  onPrepare,
  onStageIn,
  onFinish,
}: {
  me: Me;
  assistantLook: LokaLook | null;
  desktop: boolean;
  agentName: (id: string | null) => string | null;
  onRename: (name: string) => Promise<boolean>;
  onStarted: (state: OnboardingState) => void;
  onReveal: () => void;
  onPrepare: (agentId: string | null, skipped: boolean) => void;
  onStageIn: () => void;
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
  const [plan, setPlan] = useState<StepKey[]>(() => (desktop ? ["you", "mac", "tools", "connect", "goal"] : ["you", "connect", "goal"]));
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
  const [photoCrop, setPhotoCrop] = useState<AvatarCrop>(CENTERED_CROP);
  const [avatarTouched, setAvatarTouched] = useState(false);
  const [avatarGen, setAvatarGen] = useState(0);

  const [macName, setMacName] = useState("");
  const [goalText, setGoalText] = useState("");

  const overlayRef = useRef<HTMLDivElement>(null);
  const portraitRef = useRef<HTMLDivElement>(null);
  const timersRef = useRef<number[]>([]);
  const rafsRef = useRef<number[]>([]);
  const cardRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const settleFrom = useRef<DOMRect | null>(null);
  const [revealed, setRevealed] = useState(false);
  const fxRef = useRef<HTMLElement[]>([]);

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
      for (const el of fxRef.current) el.remove();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  useEffect(() => {
    if (!desktop || state) return;
    setPlan((p) => (p.includes("tools") ? p : ["you", "mac", "tools", "connect", "goal"]));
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
    if (started.step && started.step !== "tools" && started.step !== "connect" && started.step !== "goal") {
      onReveal();
      onFinish(started.agent_id, false);
      return;
    }
    const needsTools = started.step === "tools";
    const withTools = needsTools
      ? plan.includes("tools")
        ? plan
        : ([...plan.filter((s) => s !== "connect" && s !== "goal"), "tools", "connect", "goal"] as StepKey[])
      : plan.filter((s) => s !== "tools");
    const nextPlan = started.step === "goal" && !needsTools ? withTools.filter((s) => s !== "connect") : withTools;
    moveTo(needsTools ? "tools" : started.step === "connect" ? "connect" : "goal", nextPlan);
  }, [begin, moveTo, onFinish, onReveal, plan]);

  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    let flag: string | null = null;
    try {
      flag = window.sessionStorage.getItem(RESUME_KEY);
      window.sessionStorage.removeItem(RESUME_KEY);
    } catch {}
    if (flag !== "connect") return;
    void begin().then((started) => {
      if (started?.step === "connect") moveTo("connect");
      else if (started?.step === "goal") moveTo("goal");
    }, () => {});
  }, [begin, moveTo]);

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
      setPhotoCrop(CENTERED_CROP);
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
        const blob = await cropAvatarFile(photoFile, photoCrop, 256);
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
      if (started && started.step !== "tools") moveTo(started.step === "connect" ? "connect" : "goal");
    });
  }, [begin, moveTo]);

  const toolsContinue = () =>
    run("tools", async () => {
      if (!state?.agent_id) return;
      await worldApi.send(state.agent_id, "Continue");
      const started = await begin();
      if (started && started.step === "tools") throw new Error("Sign in to Claude Code, Codex or Cursor first, then press Check again.");
      moveTo(started?.step === "connect" ? "connect" : "goal");
    });

  const connectDone = (later: boolean) =>
    run(later ? "connect-later" : "connect", async () => {
      const current = state?.step === "connect" ? state : await begin();
      if (current?.step === "connect" && current.agent_id) {
        await worldApi.send(current.agent_id, later ? CONNECT_LATER : CONNECT_DONE);
        await begin();
      }
      moveTo("goal");
    });

  const rememberResume = useCallback(() => {
    try {
      window.sessionStorage.setItem(RESUME_KEY, "connect");
    } catch {}
  }, []);

  const playLanding = useCallback(
    (agentId: string | null, skipped: boolean) => {
      setFinishKind(skipped ? "skipped" : "done");
      setPhase("saying");
      settleFrom.current = sectionRef.current?.getBoundingClientRect() ?? null;
      setRevealed(true);
      onPrepare(agentId, skipped);
      onReveal();
      const finish = (ms: number) => schedule(() => onFinish(agentId, skipped), ms);
      schedule(() => {
        const overlay = overlayRef.current;
        const fromCard = cardRef.current?.getBoundingClientRect();
        const fromFace = portraitRef.current?.getBoundingClientRect();
        if (reduced || !overlay || !fromCard) {
          setPhase("landing");
          onStageIn();
          finish(reduced ? 200 : 420);
          return;
        }
        let frames = 0;
        const seek = () => {
          frames += 1;
          const stage = document.querySelector<HTMLElement>("[data-onboarding-stage]");
          const stageRect = stage?.getBoundingClientRect();
          const ready = stage && stageRect && stageRect.width > 80 && stageRect.height > 80;
          const land = ready && agentId
            ? Array.from(stage.querySelectorAll<HTMLElement>(`[data-land-agent="${CSS.escape(agentId)}"]`)).find((el) => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              }) ?? null
            : null;
          if ((!ready || (!land && frames < 24)) && frames < 48) {
            rafsRef.current.push(window.requestAnimationFrame(seek));
            return;
          }
          if (!ready || !stage || !stageRect) {
            setPhase("landing");
            onStageIn();
            finish(420);
            return;
          }
          const host = overlay.parentElement ?? overlay;
          const box = host.getBoundingClientRect();
          const track = (el: HTMLElement, into: HTMLElement) => {
            into.appendChild(el);
            fxRef.current.push(el);
            return el;
          };
          const drop = (el: HTMLElement) => {
            el.remove();
            fxRef.current = fxRef.current.filter((x) => x !== el);
          };
          const hold = (el: Element | null | undefined, frames: Keyframe[], duration: number) => el?.animate(frames, { duration, easing: "cubic-bezier(0.25, 1, 0.5, 1)", fill: "forwards" });

          const MORPH = 640;
          const to = { x: stageRect.left - box.left, y: stageRect.top - box.top, w: stageRect.width, h: stageRect.height };
          overlay.style.zIndex = "25";
          const ghost = track(document.createElement("div"), overlay);
          ghost.setAttribute("aria-hidden", "true");
          ghost.style.cssText = `position:absolute;left:${to.x}px;top:${to.y}px;width:${to.w}px;height:${to.h}px;z-index:2;pointer-events:none;transform-origin:0 0;border-radius:1rem;background:rgb(var(--w-paper));box-shadow:0 1.5em 3.5em -1.5em rgb(0 0 0/0.45);will-change:transform`;
          const shell = document.createElement("div");
          shell.style.cssText = "position:absolute;inset:0;border-radius:inherit;background:rgb(var(--w-card));border:4px solid rgb(var(--w-ink))";
          ghost.appendChild(shell);
          const gx = fromCard.left - box.left - to.x;
          const gy = fromCard.top - box.top - to.y;
          ghost.animate([{ transform: `translate(${gx}px, ${gy}px) scale(${fromCard.width / to.w}, ${fromCard.height / to.h})` }, { transform: "none" }], { duration: MORPH, easing: "cubic-bezier(0.25, 1, 0.5, 1)", fill: "both" });
          shell.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, delay: 80, easing: "cubic-bezier(0.25, 1, 0.5, 1)", fill: "both" });

          hold(cardRef.current, [{ opacity: 0 }, { opacity: 0 }], 1);
          hold(portraitRef.current, [{ opacity: 0 }, { opacity: 0 }], 1);
          hold(bubbleRef.current, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-0.4em)" }], 200);
          hold(backdropRef.current, [{ opacity: 1 }, { opacity: 0 }], 520);

          schedule(() => {
            setPhase("landing");
            onStageIn();
            playArrival(stage);
          }, 110);
          schedule(() => drop(ghost), MORPH + 200);

          const faceUrl = priyaPortrait?.url;
          if (!land || !fromFace || !faceUrl) {
            finish(MORPH + 260);
            return;
          }
          const target = land.getBoundingClientRect();
          const flyH = target.height * 1.35;
          const flyW = flyH * (14 / 17);
          const fx = target.left - box.left + target.width / 2 - flyW / 2;
          const fy = target.bottom - box.top - flyH;
          const flyer = track(document.createElement("div"), host);
          flyer.setAttribute("aria-hidden", "true");
          flyer.style.cssText = `position:absolute;left:${fx}px;top:${fy}px;width:${flyW}px;height:${flyH}px;z-index:95;pointer-events:none;transform-origin:50% 100%;will-change:transform,opacity`;
          const img = document.createElement("img");
          img.src = faceUrl;
          img.alt = "";
          img.style.cssText = `width:100%;height:100%;object-fit:contain;object-position:bottom;image-rendering:${priyaPortrait.smooth ? "auto" : "pixelated"}`;
          flyer.appendChild(img);

          const s0 = fromFace.height / flyH;
          const dx = fromFace.left - box.left + fromFace.width / 2 - (fx + flyW / 2);
          const dy = fromFace.bottom - box.top - (fy + flyH);
          const lift = Math.min(140, Math.max(60, Math.abs(dy) * 0.35 + 40));
          const FLIGHT = 760;
          const HOP = 60;
          land.animate([{ opacity: 0 }, { opacity: 0 }], { duration: HOP + FLIGHT, fill: "none" });
          flyer.animate(
            [
              { transform: `translate(${dx}px, ${dy}px) scale(${s0})` },
              { transform: `translate(${dx}px, ${dy + 6}px) scale(${s0 * 1.06}, ${s0 * 0.9})`, offset: 0.1 },
              { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - lift}px) scale(${(s0 + 1) / 2}) rotate(-7deg)`, offset: 0.52 },
              { transform: "translate(0px, 0px) scale(1.16, 0.82)", offset: 0.86 },
              { transform: "translate(0px, -2px) scale(0.96, 1.05)", offset: 0.94 },
              { transform: "none" },
            ],
            { duration: FLIGHT, delay: HOP, easing: "cubic-bezier(0.3, 0.7, 0.3, 1)", fill: "both" },
          );
          schedule(() => {
            flyer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: "linear", fill: "both" }).finished.then(() => drop(flyer), () => drop(flyer));
            land.animate([{ transform: "scale(1.3)" }, { transform: "scale(0.92)", offset: 0.55 }, { transform: "none" }], { duration: 360, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
            const now = land.getBoundingClientRect();
            const size = Math.max(now.width, now.height);
            const ring = track(document.createElement("div"), host);
            ring.setAttribute("aria-hidden", "true");
            ring.style.cssText = `position:absolute;left:${now.left - box.left + now.width / 2 - size / 2}px;top:${now.top - box.top + now.height / 2 - size / 2}px;width:${size}px;height:${size}px;z-index:95;pointer-events:none;border-radius:30%;border:2px solid rgb(var(--w-teal))`;
            ring.animate([{ opacity: 0.9, transform: "scale(1)" }, { opacity: 0, transform: "scale(2.4)" }], { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" }).finished.then(() => drop(ring), () => drop(ring));
          }, HOP + FLIGHT);
          finish(HOP + FLIGHT + 300);
        };
        rafsRef.current.push(window.requestAnimationFrame(seek));
      }, reduced ? 180 : 700);
    },
    [onFinish, onPrepare, onReveal, onStageIn, priyaPortrait, reduced, schedule],
  );

  useLayoutEffect(() => {
    const before = settleFrom.current;
    const el = sectionRef.current;
    settleFrom.current = null;
    if (!revealed || reduced || !before || !el) return;
    const after = el.getBoundingClientRect();
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    if (Math.abs(dx) + Math.abs(dy) < 1) return;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 480, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
  }, [revealed, reduced]);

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
      className={cn("absolute inset-0 z-[85] flex items-center justify-center p-3 sm:p-6", phase === "landing" && "pointer-events-none")}
    >
      <div
        ref={backdropRef}
        aria-hidden
        className={cn(
          "absolute inset-0 bg-[linear-gradient(180deg,rgb(var(--w-paper)/0.16)_0%,rgb(var(--w-scrim)/0.06)_45%,rgb(var(--w-scrim)/0.38)_100%)] backdrop-blur-[10px] transition-opacity duration-500 ease-w-out dark:bg-[linear-gradient(180deg,rgb(var(--w-scrim)/0.5),rgb(var(--w-scrim)/0.72))] motion-reduce:duration-200",
          phase === "landing" ? "opacity-0" : "opacity-100",
        )}
      />
      <motion.section
        ref={sectionRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        style={{ fontSize: "clamp(0.9375rem, 0.5rem + 0.55vw, 1.45rem)" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0, transition: { duration: reduced ? 0.16 : 0.42, ease: [0.22, 1, 0.36, 1] } }}
        className="relative grid w-[min(38em,100%)] max-h-full grid-cols-[minmax(0,1fr)] gap-[0.8em] overflow-y-auto pt-[1em] pb-[0.5em] scrollbar-none"
      >
        <div className="flex items-end gap-[0.8em]">
          <div
            ref={portraitRef}
            className={cn(
              "shrink-0 transition-opacity duration-150",
              phase === "landing" ? (reduced ? "opacity-0" : "opacity-0 duration-0") : "opacity-100",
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
            ref={bubbleRef}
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
          ref={cardRef}
          className={cn(
            "relative rounded-[1em] border-2 border-w-ink bg-w-card p-[1.05em] shadow-[0_0.2em_0_rgb(var(--w-ink)),0_1.5em_3.5em_-1.5em_rgb(0_0_0/0.5)] transition-[opacity,transform] duration-250 ease-w-out",
            phase !== "active" && "pointer-events-none",
            phase === "landing" && (reduced ? "opacity-0" : "opacity-0 duration-0"),
          )}
        >
          <div
            aria-hidden={phase !== "saying" || undefined}
            className={cn(
              "absolute inset-0 grid place-items-center transition-[opacity,transform] duration-300 ease-w-out motion-reduce:transform-none",
              phase === "saying" ? "translate-y-0 opacity-100 delay-150" : "pointer-events-none translate-y-[0.4em] opacity-0",
            )}
          >
            <span className="inline-flex items-center gap-[0.5em] text-[0.95em] font-semibold text-w-text2">
              {finishKind === "done" ? <ChatCircleDots size="1.15em" weight="duotone" className="shrink-0 text-w-link" /> : <House size="1.15em" weight="duotone" className="shrink-0 text-w-link" />}
              <Shimmer>{finishKind === "done" ? "Opening our chat" : "Getting your home ready"}</Shimmer>
            </span>
          </div>
          <div
            className={cn(
              "grid grid-cols-[minmax(0,1fr)] transition-[opacity,transform,filter] duration-200 ease-w-out motion-reduce:transform-none",
              phase !== "active" && "scale-[0.985] opacity-0 blur-[2px] motion-reduce:blur-none",
            )}
          >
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
                      photoCrop={photoCrop}
                      onPhotoCrop={setPhotoCrop}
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
                  {k === "connect" && (
                    <ConnectPane
                      active={active}
                      agentId={state?.agent_id ?? me.main_agent_id ?? null}
                      tools={toolsList}
                      busy={busy}
                      error={active ? error : null}
                      onBack={() => moveTo(plan[index - 1])}
                      canBack={index > 0}
                      onLater={() => void connectDone(true)}
                      onContinue={() => void connectDone(false)}
                      onLeaving={rememberResume}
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
  photoCrop,
  onPhotoCrop,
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
  photoCrop: AvatarCrop;
  onPhotoCrop: (next: (cur: AvatarCrop) => AvatarCrop) => void;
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
  const [dragOver, setDragOver] = useState(false);
  const [shuffle, setShuffle] = useState(0);

  const displayPhoto = photoUrl ?? existingAvatar;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && !busy) onSubmit();
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    onAcceptPhoto(e.dataTransfer.files?.[0]);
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

      <div>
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

      <div
        className="mt-[0.9em]"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <div className="flex items-center justify-between gap-[0.5em]">
          <span className="text-[0.8em] font-semibold text-w-text2">Your avatar</span>
          <span className="flex shrink-0 items-center gap-[0.35em]">
            {!photoUrl && (
              <button type="button" onClick={() => setShuffle((n) => n + 1)} className={cn(LOOK_BTN, FOCUS)}>
                <ShuffleSimple size="1.05em" weight="bold" className="shrink-0" />
                Shuffle
              </button>
            )}
            {displayPhoto ? (
              <span className={cn(LOOK_BTN, "gap-[0.4em] pr-[0.3em]")}>
                <img src={displayPhoto} alt="" className={cn("h-[1.45em] w-[1.45em] shrink-0 rounded-[0.35em] object-cover", !reduced && avatarGen > 0 && "animate-pop-in")} />
                Your photo
                <button
                  type="button"
                  onClick={photoUrl ? onClearPhoto : () => fileRef.current?.click()}
                  aria-label={photoUrl ? "Remove photo" : "Change photo"}
                  title={photoUrl ? "Remove photo" : "Change photo"}
                  className={cn("grid h-[1.45em] w-[1.45em] place-items-center rounded-[0.35em] text-w-muted hover:bg-w-sand hover:text-w-strong", FOCUS)}
                >
                  {photoUrl ? <X size="0.8em" weight="bold" /> : <UploadSimple size="0.85em" weight="bold" />}
                </button>
              </span>
            ) : (
              <button type="button" onClick={() => fileRef.current?.click()} className={cn(LOOK_BTN, dragOver && "border-w-teal bg-w-aqua", FOCUS)}>
                <UploadSimple size="1.05em" weight="bold" className="shrink-0" />
                Upload photo
              </button>
            )}
          </span>
        </div>
        <div className="mt-[0.35em] grid">
          <div
            inert={Boolean(photoUrl)}
            aria-hidden={photoUrl ? true : undefined}
            className={cn(
              "[grid-area:1/1] transition-[opacity,transform,translate,scale] duration-300 ease-w-out motion-reduce:transition-opacity",
              photoUrl ? "pointer-events-none scale-[0.97] opacity-0" : "opacity-100",
            )}
          >
            <AvatarLattice
              presets={FIRST_PARTY_AVATARS}
              value={preset.id}
              dimmed={Boolean(displayPhoto)}
              shuffleSignal={shuffle}
              label="Your avatar"
              onChange={(next) => {
                if (next.id !== preset.id || displayPhoto) onPickPreset(next);
              }}
            />
          </div>
          {photoUrl && (
            <AvatarCropper
              key={photoUrl}
              src={photoUrl}
              crop={photoCrop}
              onCrop={onPhotoCrop}
              stageClassName="h-[11em]"
              className={cn("[grid-area:1/1] self-start", !reduced && "animate-pop-in")}
            />
          )}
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

type ConnectRowState =
  | { kind: "checking" }
  | { kind: "ready"; label: string }
  | { kind: "added" }
  | { kind: "connect"; label: string; run: () => Promise<void> }
  | { kind: "elsewhere"; label: string; title?: string };

type ConnectRowSpec = { id: string; name: string; line: string; state: ConnectRowState };

const CONNECT_LINES: Record<string, string> = {
  github: "Tasks open pull requests, and I hear about reviews and CI.",
  slack: "Mention me in Slack and I pick it up.",
  linear: "I can read issues and turn them into tasks.",
  notion: "I can read and update your notes and docs.",
  gmail: "I can search your mail and draft replies.",
  google_calendar: "I plan around your day and find free time.",
};

const CONNECT_ORDER = ["linear", "notion", "gmail", "google_calendar"];

function featureRow(feature: FeatureReadiness | null, loaded: boolean, turnOn: (() => Promise<void>) | null, readyLabel: string): ConnectRowState {
  if (!loaded) return { kind: "checking" };
  if (!feature) return { kind: "elsewhere", label: "Later" };
  if (feature.state === "ready") return { kind: "ready", label: readyLabel };
  if (turnOn) return { kind: "connect", label: "Turn on", run: turnOn };
  if (feature.fix?.kind === "command") return { kind: "elsewhere", label: "Sign in needed", title: `${feature.reason} Run ${feature.fix.command} on ${feature.fix.runner}.` };
  if (isDesktopApp()) return { kind: "elsewhere", label: "After this Mac joins", title: "Connect this Mac in the previous step, then turn this on in Settings." };
  return { kind: "elsewhere", label: "In the Mac app", title: feature.step ?? feature.reason };
}

function ConnectPane({
  active,
  agentId,
  tools,
  busy,
  error,
  canBack,
  onBack,
  onLater,
  onContinue,
  onLeaving,
}: {
  active: boolean;
  agentId: string | null;
  tools: OnboardingTool[];
  busy: string | null;
  error: string | null;
  canBack: boolean;
  onBack: () => void;
  onLater: () => void;
  onContinue: () => void;
  onLeaving: () => void;
}) {
  const queryClient = useQueryClient();
  const readiness = useReadiness();
  const overview = useQuery({ queryKey: qk.connections(), queryFn: () => worldApi.connections(), enabled: active, staleTime: 15_000 });
  const [working, setWorking] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const desktop = isDesktopApp();

  useEffect(() => {
    if (!active) return;
    refreshReadiness();
    const onFocus = () => {
      refreshReadiness();
      void queryClient.invalidateQueries({ queryKey: qk.connections() });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, queryClient]);

  const act = async (id: string, work: () => Promise<void>) => {
    if (working) return;
    setWorking(id);
    setNotes((cur) => ({ ...cur, [id]: "" }));
    try {
      await work();
    } catch (problem) {
      setNotes((cur) => ({ ...cur, [id]: problem instanceof Error && problem.message ? problem.message : "That did not work. Try again." }));
    } finally {
      setWorking(null);
    }
  };

  const feature = (key: string) => readiness?.features.find((f) => f.key === key) ?? null;
  const github = feature("github_feed");
  const slack = feature("slack");
  const ghTool = tools.find((t) => t.key === "gh");
  const githubState: ConnectRowState =
    github?.state !== "ready" && ghTool?.state === "ready" && github?.fix?.kind !== "switch"
      ? { kind: "ready", label: "Signed in" }
      : featureRow(
          github,
          readiness !== null,
          github?.fix?.kind === "switch"
            ? async () => {
                await worldApi.setGithub(true);
                refreshReadiness();
              }
            : null,
          "Ready",
        );
  const slackState = featureRow(
    slack,
    readiness !== null,
    slack?.fix?.kind === "switch" && desktop
      ? async () => {
          await desktopApi.setSlackCapture(true);
          refreshReadiness();
        }
      : null,
    "Ready",
  );

  const data = overview.data ?? null;
  const connectRows: ConnectRowSpec[] = data
    ? CONNECT_ORDER.flatMap((provider) => {
        const spec = data.catalog.find((c) => c.provider === provider);
        if (!spec) return [];
        if (spec.auth_mode === "server_oauth" && !data.oauth_configured.google) return [];
        const conn = data.connections.find((c) => c.provider === provider) ?? null;
        const state: ConnectRowState =
          conn?.state === "connected"
            ? { kind: "ready", label: "Connected" }
            : conn?.state === "pending"
              ? { kind: "added" }
              : {
                  kind: "connect",
                  label: conn?.state === "needs_reauth" ? "Reconnect" : "Connect",
                  run: async () => {
                    const returnTo = `${window.location.pathname}${window.location.search}`;
                    const res = await worldApi.startConnection(spec.provider, { return_to: returnTo, ...(agentId ? { agent_id: agentId } : {}) });
                    if (res.mode === "oauth" && res.auth_url) {
                      onLeaving();
                      window.location.assign(res.auth_url);
                      return;
                    }
                    if (res.mode === "fallback") throw new Error(res.fallback_hint ?? res.reason ?? "Sign-in for this tool is not set up on this server yet.");
                    if (res.connection) {
                      const added = res.connection;
                      queryClient.setQueryData<ConnectionsOverview>(qk.connections(), (prev) => (prev ? { ...prev, connections: [...prev.connections.filter((c) => c.provider !== added.provider), added] } : prev));
                    } else {
                      await queryClient.invalidateQueries({ queryKey: qk.connections() });
                    }
                  },
                };
        return [{ id: provider, name: spec.name, line: CONNECT_LINES[provider] ?? spec.summary, state }];
      })
    : overview.isError
      ? []
      : CONNECT_ORDER.slice(0, 2).map((provider) => ({ id: provider, name: provider === "linear" ? "Linear" : "Notion", line: CONNECT_LINES[provider], state: { kind: "checking" } as const }));

  const groups: { label: string; rows: ConnectRowSpec[] }[] = [
    { label: "Code", rows: [{ id: "github", name: "GitHub", line: CONNECT_LINES.github, state: githubState }] },
    { label: "Where you talk and plan", rows: [{ id: "slack", name: "Slack", line: CONNECT_LINES.slack, state: slackState }, ...connectRows] },
  ];
  const linked = groups.flatMap((g) => g.rows).filter((r) => r.state.kind === "ready" || r.state.kind === "added").length;

  return (
    <div className="flex flex-1 flex-col">
      <div className="grid gap-[0.7em]">
        {groups.map((group) => (
          <section key={group.label} aria-label={group.label} className="grid gap-[0.35em]">
            <p className="px-[0.15em] text-[0.74em] font-semibold text-w-muted">{group.label}</p>
            <ul className="divide-y-[1.5px] divide-w-line overflow-hidden rounded-[0.8em] border-[1.5px] border-w-line bg-w-paper">
              {group.rows.map((row) => (
                <ConnectRow key={row.id} row={row} working={working === row.id} locked={Boolean(working) || Boolean(busy)} note={notes[row.id] ?? ""} onRun={(run) => void act(row.id, run)} />
              ))}
            </ul>
          </section>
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
          <button type="button" disabled={Boolean(busy)} onClick={onLater} className={cn(BTN_SECONDARY, "h-[2.75em] px-[0.95em] text-[0.92em] max-sm:order-3 max-sm:h-[2.85em] max-sm:w-full", !canBack && "max-sm:col-span-2")}>
            {busy === "connect-later" ? <Shimmer>One moment</Shimmer> : "Skip for now"}
          </button>
          <button type="button" disabled={Boolean(busy) || linked === 0} onClick={onContinue} className={cn(BTN_PRIMARY, "h-[2.75em] px-[1.15em] text-[0.95em] max-sm:order-1 max-sm:col-span-2 max-sm:h-[3em] max-sm:w-full")}>
            {busy === "connect" ? (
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

function ConnectRow({ row, working, locked, note, onRun }: { row: ConnectRowSpec; working: boolean; locked: boolean; note: string; onRun: (run: () => Promise<void>) => void }) {
  const state = row.state;
  return (
    <li className="grid min-h-[3.4em] grid-cols-[2.25em_minmax(0,1fr)_auto] items-center gap-x-[0.7em] px-[0.75em] py-[0.5em]">
      <span aria-hidden className="grid h-[2.25em] w-[2.25em] place-items-center rounded-[0.55em] border-[1.5px] border-w-line bg-w-card">
        <IntegrationMark id={row.id} size={18} className="text-w-strong" />
      </span>
      <span className="grid min-w-0">
        <span className="truncate text-[0.93em] font-semibold text-w-strong">{row.name}</span>
        <span className="line-clamp-2 text-[0.78em] leading-snug text-w-muted">{note || row.line}</span>
      </span>
      <span className="flex justify-end">
        {state.kind === "checking" ? (
          <span className={cn(PILL_NEUTRAL, "whitespace-nowrap px-[0.55em] py-[0.3em]")}>
            <Shimmer>Checking</Shimmer>
          </span>
        ) : state.kind === "ready" ? (
          <span className={cn(PILL_OK, "whitespace-nowrap px-[0.55em] py-[0.3em] motion-safe:animate-w-pop")}>
            <Check size="0.9em" weight="bold" />
            {state.label}
          </span>
        ) : state.kind === "added" ? (
          <span title="Finish signing in the first time an agent uses it." className={cn(PILL_OK, "whitespace-nowrap px-[0.55em] py-[0.3em] motion-safe:animate-w-pop")}>
            <Check size="0.9em" weight="bold" />
            Added
          </span>
        ) : state.kind === "elsewhere" ? (
          <span title={state.title} className={cn(PILL_NEUTRAL, "whitespace-nowrap px-[0.55em] py-[0.3em]")}>
            {state.label}
          </span>
        ) : (
          <button
            type="button"
            disabled={locked}
            onClick={() => onRun(state.run)}
            aria-label={`${state.label} ${row.name}`}
            className={cn(BTN_SECONDARY, "h-[2.3em] min-w-[5.6em] px-[0.8em] text-[0.84em]")}
          >
            {working ? <Shimmer>Opening</Shimmer> : state.label}
          </button>
        )}
      </span>
    </li>
  );
}
