import { useSyncExternalStore } from "react";
import type { LokaLook } from "@/components/world/types";

const images = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

export const MAX_AVATAR_BYTES = 512 * 1024;
export const ME_AVATAR_EVENT = "world:me-avatar";

export interface HumanAvatarPreset {
  id: string;
  label: string;
  tint: string;
  fallbackSrc: string;
  look: LokaLook;
}

export const FIRST_PARTY_AVATARS: readonly HumanAvatarPreset[] = [
  {
    id: "explorer",
    label: "Explorer",
    tint: "#d6efec",
    fallbackSrc: "/landing/agents/you-human.png",
    look: { skin: "#f1c7a1", hair: "#2b1d16", shirt: "#e8b64a", pants: "#35506e", accent: "#16a39a", accessories: ["beanie"] },
  },
  {
    id: "maya",
    label: "Maya",
    tint: "#fbe5d4",
    fallbackSrc: "/landing/agents/maya-human.png",
    look: { skin: "#c68a5e", hair: "#5a3a22", shirt: "#6c5ce7", pants: "#3a2a26", accent: "#e0663d", accessories: ["headband"] },
  },
  {
    id: "alex",
    label: "Alex",
    tint: "#f6e6ee",
    fallbackSrc: "/landing/agents/alex-morgan.png",
    look: { skin: "#e0ac83", hair: "#c9a14a", shirt: "#2f80ed", pants: "#2f3e46", accent: "#e85d75", accessories: ["bun"] },
  },
  {
    id: "dev",
    label: "Dev",
    tint: "#e5ebf8",
    fallbackSrc: "/landing/agents/dev-businessman.png",
    look: { body: "businessman", skin: "#f6d6bd", hair: "#2b1d16", shirt: "#2f3e46", pants: "#2f3e46", accent: "#e85d75", accessories: [] },
  },
  {
    id: "sam",
    label: "Sam",
    tint: "#d9f0e4",
    fallbackSrc: "/landing/agents/you-human.png",
    look: { skin: "#8d5a3b", hair: "#2b1d16", shirt: "#e0663d", pants: "#35506e", accent: "#16a39a", accessories: ["glasses"] },
  },
  {
    id: "nora",
    label: "Nora",
    tint: "#fbe5d4",
    fallbackSrc: "/landing/agents/maya-human.png",
    look: { skin: "#f1c7a1", hair: "#8e3b2e", shirt: "#16a39a", pants: "#4b5563", accent: "#e8b64a", accessories: ["glasses", "scarf"] },
  },
  {
    id: "kai",
    label: "Kai",
    tint: "#e3ebe6",
    fallbackSrc: "/landing/agents/you-human.png",
    look: { skin: "#e0ac83", hair: "#1f2a44", shirt: "#3f8a48", pants: "#2f3e46", accent: "#e8b64a", accessories: ["headphones"] },
  },
  {
    id: "zoe",
    label: "Zoe",
    tint: "#f4e5f0",
    fallbackSrc: "/landing/agents/alex-morgan.png",
    look: { skin: "#f6d6bd", hair: "#2b1d16", shirt: "#e85d75", pants: "#5b3b6b", accent: "#9b7be0", accessories: ["bun"] },
  },
  {
    id: "leo",
    label: "Leo",
    tint: "#efe6d5",
    fallbackSrc: "/landing/agents/you-human.png",
    look: { skin: "#c68a5e", hair: "#2b1d16", shirt: "#16a39a", pants: "#3a2a26", accent: "#e0663d", accessories: ["cap", "beard"] },
  },
  {
    id: "asha",
    label: "Asha",
    tint: "#f8eed2",
    fallbackSrc: "/landing/agents/maya-human.png",
    look: { skin: "#8d5a3b", hair: "#1f2a44", shirt: "#e8b64a", pants: "#5b3b6b", accent: "#e85d75", accessories: ["headband"] },
  },
  {
    id: "tariq",
    label: "Tariq",
    tint: "#e5ebf8",
    fallbackSrc: "/landing/agents/dev-businessman.png",
    look: { skin: "#c68a5e", hair: "#5a3a22", shirt: "#2f80ed", pants: "#4b5563", accent: "#16a39a", accessories: ["glasses", "beard"] },
  },
  {
    id: "mina",
    label: "Mina",
    tint: "#ece9f6",
    fallbackSrc: "/landing/agents/alex-morgan.png",
    look: { skin: "#f6d6bd", hair: "#e9e3d5", shirt: "#9b7be0", pants: "#35506e", accent: "#16a39a", accessories: ["beanie"] },
  },
];

export const AVATAR_BACKDROPS = [
  { id: "aqua", label: "Aqua", hex: "#d6efec" },
  { id: "mint", label: "Mint", hex: "#d9f0e4" },
  { id: "lemon", label: "Sun", hex: "#f8eed2" },
  { id: "coral", label: "Peach", hex: "#fbe5d4" },
  { id: "rose", label: "Rose", hex: "#f6e6ee" },
  { id: "sky", label: "Sky", hex: "#e5ebf8" },
  { id: "sand", label: "Sand", hex: "#efe6d5" },
  { id: "ink", label: "Night", hex: "#261822" },
] as const;

export type AvatarCrop = { zoom: number; panX: number; panY: number };

export function avatarCropRect(
  naturalWidth: number,
  naturalHeight: number,
  zoom: number,
  panX: number,
  panY: number,
): { sx: number; sy: number; size: number } {
  const minSide = Math.max(1, Math.min(naturalWidth, naturalHeight));
  const safeZoom = Math.min(3, Math.max(1, Number.isFinite(zoom) ? zoom : 1));
  const size = minSide / safeZoom;
  const maxX = Math.max(0, naturalWidth - size);
  const maxY = Math.max(0, naturalHeight - size);
  const clampedX = Math.min(1, Math.max(-1, Number.isFinite(panX) ? panX : 0));
  const clampedY = Math.min(1, Math.max(-1, Number.isFinite(panY) ? panY : 0));
  const sx = (maxX / 2) * (1 - clampedX);
  const sy = (maxY / 2) * (1 - clampedY);
  return { sx, sy, size };
}

export function rememberAvatars(people: readonly { id: string; avatar?: string | null }[]) {
  let changed = false;
  for (const person of people) {
    const next = person.avatar ?? null;
    if ((images.get(person.id) ?? null) === next) continue;
    if (next) images.set(person.id, next);
    else images.delete(person.id);
    changed = true;
  }
  if (!changed) return;
  version += 1;
  for (const listener of listeners) listener();
}

export function notifyMeAvatar(id: string, avatar: string | null) {
  rememberAvatars([{ id, avatar }]);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ME_AVATAR_EVENT, { detail: { id, avatar } }));
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAvatar(id: string): string | null {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return images.get(id) ?? null;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("That file is not a picture Loka can read."));
    img.src = url;
  });
}

async function encodeCanvas(canvas: HTMLCanvasElement): Promise<Blob> {
  const qualities = [0.92, 0.8, 0.65, 0.5];
  for (const q of qualities) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", q));
    if (blob && blob.size <= MAX_AVATAR_BYTES) return blob;
  }
  const fallback = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!fallback) throw new Error("That picture could not be saved.");
  return fallback;
}

export async function renderPresetAvatar(src: string, bgHex: string, size = 256): Promise<Blob> {
  const img = await loadImage(src);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("That picture could not be read.");
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = false;
  const box = Math.round(size * 0.88);
  const scale = Math.min(box / img.naturalWidth, box / img.naturalHeight);
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);
  const x = Math.round((size - w) / 2);
  const y = Math.round(size - h - Math.round(size * 0.04));
  ctx.drawImage(img, x, y, w, h);
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (png && png.size <= MAX_AVATAR_BYTES) return png;
  return encodeCanvas(canvas);
}

export async function cropAvatarFile(file: File, crop: AvatarCrop, size = 256): Promise<Blob> {
  if (file.type === "image/gif" && file.size > 0 && file.size <= MAX_AVATAR_BYTES && crop.zoom === 1 && crop.panX === 0 && crop.panY === 0) {
    return file;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("That picture could not be read.");
    const rect = avatarCropRect(img.naturalWidth, img.naturalHeight, crop.zoom, crop.panX, crop.panY);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("That picture could not be read.");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, rect.sx, rect.sy, rect.size, rect.size, 0, 0, size, size);
    return encodeCanvas(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function squareAvatar(file: File, size = 256): Promise<Blob> {
  return cropAvatarFile(file, { zoom: 1, panX: 0, panY: 0 }, size);
}
