"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { useAvatar } from "@/lib/avatars";
import { declaredAccessories, lookFor } from "@/lib/looks";
import { ByteBudgetLru, dataUrlBytes, risographPortraitSnapshot, subscribeRisographPortrait, type RisographPortraitKind } from "@/lib/portrait-cache";
import type { WorldAgent } from "@/lib/world";
import { portraitUrl } from "./characters";
import { context, makeCanvas } from "./pixels";
import { artVersion, figurePortrait, newArtOn, onNewArtStatus } from "./sprites";
import type { LokaLook } from "./types";

const PALETTE = ["#0fa3a3", "#e0663d", "#7b5cc4", "#3f8f4f", "#c99a1a", "#c4507a", "#3a6fb5", "#8a5a3b"];

function seeded(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts.length === 1 ? parts[0].slice(0, 2) : `${parts[0][0]}${parts[parts.length - 1][0]}`).toUpperCase();
}

const BROKEN_PICTURES = new Set<string>();

function useLoadablePicture(url: string | null | undefined): [string | null, () => void] {
  const [failed, setFailed] = useState<string | null>(null);
  const picture = url && url !== failed && !BROKEN_PICTURES.has(url) ? url : null;
  const broke = () => {
    if (!picture) return;
    if (!picture.startsWith("blob:") && !picture.startsWith("data:")) BROKEN_PICTURES.add(picture);
    setFailed(picture);
  };
  return [picture, broke];
}

export function PersonAvatar({
  id,
  name,
  size = 36,
  soft = false,
  rounded,
  className,
  image,
}: {
  id: string;
  name: string;
  size?: Size;
  soft?: boolean;
  rounded?: string;
  className?: string;
  image?: string | null;
}) {
  const known = useAvatar(id);
  const [picture, broke] = useLoadablePicture(image ?? known);
  const side = length(size);
  const risograph = useRisographPortrait(picture ? null : `person:${id}`, portraitCacheSize(size), "person");
  if (picture)
    return (
      <img
        src={picture}
        alt=""
        aria-hidden
        draggable={false}
        onError={broke}
        style={{ width: side, height: side }}
        className={cn("shrink-0 select-none object-cover", rounded ?? (soft ? "rounded-md" : "rounded-lg border-2 border-w-ink"), className)}
      />
    );
  if (risograph)
    return (
      <img
        src={risograph}
        alt=""
        aria-hidden
        draggable={false}
        style={{ width: side, height: side }}
        className={cn("shrink-0 select-none object-cover", rounded ?? (soft ? "rounded-md" : "rounded-lg border-2 border-w-ink"), className)}
      />
    );
  return (
    <span
      aria-hidden
      style={{ width: side, height: side, backgroundColor: seeded(id), fontSize: `calc(${side} * 0.38)` }}
      className={cn("inline-flex shrink-0 select-none items-center justify-center font-bold text-white", rounded ?? (soft ? "rounded-md" : "rounded-lg border-2 border-w-ink"), className)}
    >
      {initials(name)}
    </span>
  );
}

export interface Portrait {
  url: string | null;
  smooth: boolean;
  risoSeed?: string;
}

const CLASSIC_ROWS = 17;
const PORTRAIT_URL_CACHE_BYTES = 2 * 1024 * 1024;
const PORTRAIT_URL_CACHE_MAX = 128;
const LOADING: Portrait = { url: null, smooth: true };
const classicPortraits = new ByteBudgetLru<Portrait>({
  maxBytes: PORTRAIT_URL_CACHE_BYTES,
  maxEntries: PORTRAIT_URL_CACHE_MAX,
});
const newArtPortraits = new ByteBudgetLru<Portrait>({
  maxBytes: PORTRAIT_URL_CACHE_BYTES,
  maxEntries: PORTRAIT_URL_CACHE_MAX,
});

let newArtCacheVersion = -1;

function syncNewArtPortraitCache(): void {
  const current = artVersion();
  if (current === newArtCacheVersion) return;
  newArtCacheVersion = current;
  if (!newArtOn()) newArtPortraits.clear();
}

function scaledUrl(src: HTMLCanvasElement, scale: number): string {
  const k = Math.max(1, Math.ceil((2 * CLASSIC_ROWS * scale) / src.height));
  const out = makeCanvas(src.width * k, src.height * k);
  context(out).drawImage(src, 0, 0, out.width, out.height);
  const url = out.toDataURL("image/png");
  out.width = 0;
  out.height = 0;
  return url;
}

function validLook(look: LokaLook): LokaLook {
  const accOk = look.accessories === undefined || Array.isArray(look.accessories);
  if (accOk && typeof look.skin === "string" && typeof look.hair === "string" && typeof look.shirt === "string" && typeof look.pants === "string") {
    return look;
  }
  const fallback = lookFor({ slug: "agent", look: look as unknown as Record<string, unknown>, persona: null });
  return {
    ...fallback,
    ...(typeof look.skin === "string" ? { skin: look.skin } : {}),
    ...(typeof look.hair === "string" ? { hair: look.hair } : {}),
    ...(typeof look.shirt === "string" ? { shirt: look.shirt } : {}),
    ...(typeof look.pants === "string" ? { pants: look.pants } : {}),
    ...(typeof look.accent === "string" ? { accent: look.accent } : {}),
    accessories: Array.isArray(look.accessories) ? look.accessories : declaredAccessories(look.accessories),
  };
}

export function lookPortrait(look: LokaLook, scale = 3): Portrait | null {
  if (typeof document === "undefined" || !look || typeof look !== "object") return null;
  syncNewArtPortraitCache();
  const resolved = validLook(look);
  const key = `${scale}:${JSON.stringify(resolved)}`;
  if (newArtOn()) {
    const cached = newArtPortraits.get(key);
    if (cached) return cached;
    const figure = figurePortrait(resolved);
    if (figure === undefined) return { ...LOADING, risoSeed: key };
    if (figure) {
      const url = scaledUrl(figure, scale);
      const made: Portrait = { url, smooth: true, risoSeed: key };
      newArtPortraits.set(key, made, dataUrlBytes(url));
      return made;
    }
  }
  let classic = classicPortraits.get(key);
  if (!classic) {
    const url = portraitUrl(resolved, scale);
    classic = { url, smooth: false, risoSeed: key };
    classicPortraits.set(key, classic, dataUrlBytes(url));
  }
  return classic;
}

export function portraitOf(agent: WorldAgent): Portrait {
  return risographPortrait(`agent:${agent.id}`);
}

export function risographPortrait(seed: string): Portrait {
  return { url: null, smooth: true, risoSeed: seed };
}

export function useArtVersion(): number {
  return useSyncExternalStore(onNewArtStatus, artVersion, () => 0);
}

export function usePortrait(look: LokaLook | null, scale = 3): Portrait | null {
  useArtVersion();
  return look ? lookPortrait(look, scale) : null;
}

export function portraitRendering(portrait: Portrait): string {
  return portrait.smooth ? "[image-rendering:auto]" : "[image-rendering:pixelated]";
}

type Size = number | string;

const SPRITE_RATIO = 14 / 17;

function length(size: Size): string {
  return typeof size === "number" ? `${size}px` : size;
}

function portraitCacheSize(size: Size): number {
  return typeof size === "number" ? size * 2 : 96;
}

function useRisographPortrait(seed: string | null, size: number, kind: RisographPortraitKind): string | null {
  const subscribe = useCallback((listener: () => void) => subscribeRisographPortrait(seed, size, kind, listener), [kind, seed, size]);
  const snapshot = useCallback(() => risographPortraitSnapshot(seed, size, kind), [kind, seed, size]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

export function AgentFace({ agent, size = 22, soft = true, tall, rounded, className }: { agent: WorldAgent; size?: Size; soft?: boolean; tall?: boolean; rounded?: string; className?: string }) {
  return <AgentAvatar portrait={portraitOf(agent)} emoji={agent.avatar_emoji} size={size} soft={soft} tall={tall} rounded={rounded} className={className} />;
}

export function AgentAvatar({
  portrait,
  emoji,
  size = 36,
  soft = false,
  tall = false,
  rounded,
  className,
}: {
  portrait?: Portrait | null;
  emoji?: string | null;
  size?: Size;
  soft?: boolean;
  tall?: boolean;
  rounded?: string;
  className?: string;
}) {
  const height = length(size);
  const width = tall ? `calc(${height} * ${SPRITE_RATIO.toFixed(4)})` : height;
  const risograph = useRisographPortrait(portrait?.risoSeed ?? null, portraitCacheSize(size), "agent");
  return (
    <span
      aria-hidden
      style={{ width, height }}
      className={cn(
        "relative inline-flex shrink-0 items-end justify-center overflow-hidden bg-w-mint",
        rounded ?? (soft ? "rounded-md" : "rounded-lg"),
        soft ? "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-w-line2" : "border-2 border-w-ink",
        className,
      )}
    >
      {portrait ? (
        (risograph || portrait.url) && <img src={risograph ?? portrait.url ?? ""} alt="" className={cn("block h-full w-auto max-w-none", risograph ? "[image-rendering:auto]" : portraitRendering(portrait))} />
      ) : (
        <span className="self-center" style={{ fontSize: `calc(${height} * 0.5)` }}>
          {emoji ?? "🤖"}
        </span>
      )}
    </span>
  );
}

export function PlayerAvatar({
  userId,
  name,
  portrait,
  size = 36,
  soft = false,
  tall = false,
  rounded,
  className,
  preview,
}: {
  userId?: string | null;
  name?: string | null;
  portrait?: Portrait | null;
  size?: Size;
  soft?: boolean;
  tall?: boolean;
  rounded?: string;
  className?: string;
  preview?: string | null;
}) {
  const saved = useAvatar(userId ?? "");
  const [picture, broke] = useLoadablePicture(preview !== undefined ? preview : saved);
  const height = length(size);
  if (picture) {
    return (
      <span
        aria-hidden
        style={{ width: height, height }}
        className={cn(
          "relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-w-card",
          rounded ?? (soft ? "rounded-md" : "rounded-lg"),
          soft ? "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-w-line2" : "border-2 border-w-ink",
          className,
        )}
      >
        <img
          src={picture}
          alt=""
          draggable={false}
          onError={broke}
          className="block h-full w-full object-cover"
        />
      </span>
    );
  }
  if (!portrait || name) {
    return (
      <PersonAvatar
        id={userId ?? name ?? "you"}
        name={name ?? "You"}
        size={size}
        soft={soft}
        rounded={rounded}
        className={className}
      />
    );
  }
  return <AgentAvatar portrait={portrait} size={size} soft={soft} tall={tall} rounded={rounded} className={className} />;
}

export const GROUP_GAP_MS = 5 * 60 * 1000;

export function startsGroup(
  current: { author_kind: string; author_user_id: string | null; author_agent_id: string | null; created_at: string },
  previous?: { author_kind: string; author_user_id: string | null; author_agent_id: string | null; created_at: string },
): boolean {
  if (!previous) return true;
  if (previous.author_kind !== current.author_kind) return true;
  if ((previous.author_user_id ?? previous.author_agent_id) !== (current.author_user_id ?? current.author_agent_id)) return true;
  if (new Date(previous.created_at).toDateString() !== new Date(current.created_at).toDateString()) return true;
  return new Date(current.created_at).getTime() - new Date(previous.created_at).getTime() > GROUP_GAP_MS;
}
