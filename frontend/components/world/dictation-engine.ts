"use client";

import { useEffect, useState } from "react";
import { encodeWav, toBase64 } from "@/lib/wav";

export type DictationEngine = "device" | "wispr";

const ENGINE_KEY = "world.dictation.engine";
const listeners = new Set<(engine: DictationEngine) => void>();
let current: DictationEngine | null = null;

function stored(): DictationEngine {
  try {
    return window.localStorage.getItem(ENGINE_KEY) === "wispr" ? "wispr" : "device";
  } catch {
    return "device";
  }
}

export function dictationEngine(): DictationEngine {
  if (typeof window === "undefined") return "device";
  current ??= stored();
  return current;
}

export function setDictationEngine(engine: DictationEngine) {
  current = engine;
  try {
    window.localStorage.setItem(ENGINE_KEY, engine);
  } catch {}
  for (const l of listeners) l(engine);
}

export function useDictationEngine(): DictationEngine {
  const [engine, setEngine] = useState<DictationEngine>("device");
  useEffect(() => {
    setEngine(dictationEngine());
    listeners.add(setEngine);
    return () => {
      listeners.delete(setEngine);
    };
  }, []);
  return engine;
}

export async function wisprConfigured(): Promise<boolean> {
  try {
    const r = await fetch("/api/world/dictation", { cache: "no-store" });
    if (!r.ok) return false;
    return Boolean(((await r.json()) as { wispr?: boolean }).wispr);
  } catch {
    return false;
  }
}

export class DictationProblem extends Error {}

export interface DictationContext {
  before?: string;
  after?: string;
}

function language(): string | undefined {
  if (typeof navigator === "undefined") return undefined;
  const primary = (navigator.language || "").split("-")[0].toLowerCase();
  return /^[a-z]{2}$/.test(primary) ? primary : undefined;
}

export async function transcribeWithWispr(pcm: Float32Array, context: DictationContext = {}): Promise<string> {
  let r: Response;
  try {
    r = await fetch("/api/world/dictation/transcribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ audio: toBase64(encodeWav(pcm, 16000)), language: language(), before: context.before, after: context.after }),
    });
  } catch {
    throw new DictationProblem("Could not reach Wispr Flow. Check your connection");
  }
  const body = (await r.json().catch(() => null)) as { text?: string; error?: string } | null;
  if (!r.ok) throw new DictationProblem(body?.error ?? "Wispr Flow could not transcribe that");
  return (body?.text ?? "").trim();
}
