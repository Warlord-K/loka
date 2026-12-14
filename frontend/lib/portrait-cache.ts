export interface ByteBudgetLruOptions<V> {
  maxBytes: number;
  maxEntries: number;
  onEvict?: (key: string, value: V) => void;
}

interface Entry<V> {
  value: V;
  bytes: number;
}

export class ByteBudgetLru<V> {
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly onEvict?: (key: string, value: V) => void;
  private readonly map = new Map<string, Entry<V>>();
  private totalBytes = 0;

  constructor(options: ByteBudgetLruOptions<V>) {
    this.maxBytes = Math.max(0, options.maxBytes);
    this.maxEntries = Math.max(1, options.maxEntries);
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.map.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, bytes: number): void {
    const safeBytes = Math.max(0, Math.floor(bytes));
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
      if (existing.value !== value) this.onEvict?.(key, existing.value);
    }
    this.map.set(key, { value, bytes: safeBytes });
    this.totalBytes += safeBytes;
    this.trim(key);
  }

  delete(key: string): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.map.delete(key);
    this.totalBytes -= existing.bytes;
    this.onEvict?.(key, existing.value);
    return true;
  }

  clear(): void {
    if (this.onEvict) {
      for (const [key, entry] of this.map) this.onEvict(key, entry.value);
    }
    this.map.clear();
    this.totalBytes = 0;
  }

  private trim(keepKey: string): void {
    for (const [key, entry] of this.map) {
      if (this.map.size <= this.maxEntries && this.totalBytes <= this.maxBytes) break;
      if (key === keepKey && this.map.size === 1) break;
      this.map.delete(key);
      this.totalBytes -= entry.bytes;
      this.onEvict?.(key, entry.value);
    }
  }
}

export function canvasRgbaBytes(width: number, height: number): number {
  return Math.max(0, Math.floor(width)) * Math.max(0, Math.floor(height)) * 4;
}

export function dataUrlBytes(url: string | null | undefined): number {
  return url ? url.length * 2 : 0;
}
export type RisographPortraitKind = "agent" | "person";

const RISOGRAPH_VERSION = "4.1";
const RISO_ROOT = "/avatars/riso";
const RISO_CACHE = new ByteBudgetLru<string>({ maxBytes: 12 * 1024 * 1024, maxEntries: 192 });
const risoImages = new Map<string, Promise<HTMLImageElement>>();
const risoRendering = new Map<string, Promise<void>>();
const risoListeners = new Map<string, Set<() => void>>();

const HUMAN_BODIES = ["porcelain", "ivory", "olive", "honey", "terracotta", "bronze", "espresso"];
const AGENT_BODIES = ["raccoon", "fox", "owl", "cat", "shiba", "robot", "automaton"];
const EXPRESSIONS = ["warm_smile", "confident_smirk", "wide_grin", "focused_coder", "chill_sleepy", "determined", "playful_wink", "curious_brow", "surprised_o", "stoic_zen", "mischievous", "laughing_joy", "thoughtful"];
const DETAILS = ["freckles", "rosy_blush", "cheek_bandage", "beauty_mark", "tired_dev", "ink_mark"];
const HAIRS = ["wavy_bob", "tousled_crop", "high_bun", "textured_curls", "long_straight", "buzz_cut", "parted_waves", "twin_buns", "braided_crown", "messy_shag", "side_fade", "fluffy_afro", "slick_back", "wispy_bangs", "curly_bob"];
const CLOTHES = ["ochre_turtleneck", "indigo_chore", "smith_apron", "plum_cloak", "forest_cardigan", "charcoal_hoodie", "linen_blazer", "breton_tee", "denim_overalls", "indigo_haori", "terracotta_bomber", "cream_oxford", "alchemist_vest", "quilted_vest", "varsity_jacket", "mockneck_scarf"];
const HEADGEAR = ["wizard_hat", "studio_headphones", "ribbed_beanie", "forging_goggles", "french_beret", "baseball_cap", "bucket_hat", "paper_crown", "woven_sunhat", "hachimaki", "aviator_cap"];
const EYEWEAR = ["wire_specs", "tortoise", "shades", "craft_visor", "cat_eye", "square_scholar", "half_rim", "amber_bluelight", "cyber_visor", "brass_monocle", "round_sunglasses"];
const BACK_GEAR = ["smith_hammer", "ink_paintbrush", "katana_hilt", "acoustic_guitar", "wizard_staff", "canvas_backpack"];
const BACKDROPS = [
  ["#F4EDE0", "#E1D5BE"],
  ["#C76D52", "#A8523A"],
  ["#8CAAB4", "#6B8D98"],
  ["#CEDBCE", "#7D9B84"],
  ["#E6C783", "#CE9F4A"],
  ["#6F5362", "#8B6C7D"],
  ["#2B3F54", "#466380"],
  ["#385247", "#80A090"],
] as const;

interface RisoAnchors {
  eyeCenterY: number;
  eyeSpanPx: number;
  crownY: number;
  crownWidthPx: number;
  headWidthPx: number;
  collarY: number;
  eyewearScale?: number;
  hasTopEars?: boolean;
}

interface RisoHeadgear {
  clipsHairAbove?: number;
  tucksAnimalEars?: boolean;
  crownFollow: number;
  widthFollow: number;
}

const RISO_CANONICAL: RisoAnchors = { eyeCenterY: 451, eyeSpanPx: 158, crownY: 217, crownWidthPx: 317, headWidthPx: 384, collarY: 736 };
const AGENT_ANCHORS: Record<string, RisoAnchors> = {
  raccoon: { eyeCenterY: 483, eyeSpanPx: 168, crownY: 251, crownWidthPx: 430, headWidthPx: 540, collarY: 736, hasTopEars: true },
  fox: { eyeCenterY: 455, eyeSpanPx: 166, crownY: 247, crownWidthPx: 429, headWidthPx: 478, collarY: 736, hasTopEars: true },
  owl: { eyeCenterY: 460, eyeSpanPx: 172, crownY: 255, crownWidthPx: 361, headWidthPx: 436, collarY: 736 },
  cat: { eyeCenterY: 474, eyeSpanPx: 176, crownY: 278, crownWidthPx: 423, headWidthPx: 447, collarY: 736, hasTopEars: true },
  shiba: { eyeCenterY: 455, eyeSpanPx: 167, crownY: 275, crownWidthPx: 420, headWidthPx: 439, collarY: 736, hasTopEars: true },
  robot: { eyeCenterY: 455, eyeSpanPx: 159, crownY: 217, crownWidthPx: 318, headWidthPx: 402, collarY: 736, eyewearScale: 1.07 },
  automaton: { eyeCenterY: 460, eyeSpanPx: 159, crownY: 212, crownWidthPx: 308, headWidthPx: 430, collarY: 736, eyewearScale: 1.06 },
};
const HEADGEAR_ANCHORS: Record<string, RisoHeadgear> = {
  wizard_hat: { clipsHairAbove: 344, tucksAnimalEars: true, crownFollow: 0.55, widthFollow: 0.42 },
  studio_headphones: { crownFollow: 0.45, widthFollow: 0.72 },
  ribbed_beanie: { clipsHairAbove: 342, tucksAnimalEars: true, crownFollow: 0.7, widthFollow: 0.65 },
  forging_goggles: { crownFollow: 0.55, widthFollow: 0.36 },
  french_beret: { clipsHairAbove: 336, tucksAnimalEars: true, crownFollow: 0.65, widthFollow: 0.58 },
  baseball_cap: { clipsHairAbove: 340, tucksAnimalEars: true, crownFollow: 0.65, widthFollow: 0.62 },
  bucket_hat: { clipsHairAbove: 344, tucksAnimalEars: true, crownFollow: 0.62, widthFollow: 0.56 },
  paper_crown: { crownFollow: 0.72, widthFollow: 0.48 },
  woven_sunhat: { clipsHairAbove: 344, tucksAnimalEars: true, crownFollow: 0.58, widthFollow: 0.44 },
  hachimaki: { crownFollow: 0.5, widthFollow: 0.55 },
  aviator_cap: { clipsHairAbove: 340, tucksAnimalEars: true, crownFollow: 0.65, widthFollow: 0.68 },
};

function risoHash(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function risoRandom(seed: string): () => number {
  let value = risoHash(seed);
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function risoPick(values: readonly string[], random: () => number): string {
  return values[Math.floor(random() * values.length)];
}

function risoImage(name: string): Promise<HTMLImageElement> {
  const src = `${RISO_ROOT}/${name}.webp`;
  const cached = risoImages.get(src);
  if (cached) return cached;
  const loading = new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
  risoImages.set(src, loading);
  return loading;
}

function drawRisoBackdrop(context: CanvasRenderingContext2D, size: number, seed: string): void {
  const random = risoRandom(seed);
  const [background, ink] = BACKDROPS[Math.floor(random() * BACKDROPS.length)];
  context.fillStyle = background;
  context.fillRect(0, 0, size, size);
  context.save();
  context.translate(size / 2, size / 2);
  context.rotate(Math.PI / 4);
  context.fillStyle = ink;
  context.globalAlpha = 0.24;
  const pitch = Math.max(5, size / 18);
  for (let y = -size; y < size; y += pitch) {
    for (let x = -size; x < size; x += pitch) {
      context.beginPath();
      context.arc(x, y, Math.max(0.7, size / 190), 0, Math.PI * 2);
      context.fill();
    }
  }
  context.restore();
}

function clipRisoArch(context: CanvasRenderingContext2D, size: number, centerY: number, dropAtSide: number, halfWidth: number): void {
  const scale = size / 1024;
  context.beginPath();
  context.moveTo(0, size);
  context.lineTo(0, (centerY + dropAtSide) * scale);
  for (let step = 0; step <= 24; step++) {
    const x = (step / 24) * 1024;
    const distance = (x - 512) / halfWidth;
    context.lineTo(x * scale, Math.min(1024, centerY + dropAtSide * distance * distance) * scale);
  }
  context.lineTo(size, size);
  context.closePath();
  context.clip();
}

function drawRisoLayer(context: CanvasRenderingContext2D, image: HTMLImageElement, size: number, clip?: { centerY: number; dropAtSide: number; halfWidth: number }): void {
  context.save();
  if (clip) clipRisoArch(context, size, clip.centerY, clip.dropAtSide, clip.halfWidth);
  context.drawImage(image, 0, 0, size, size);
  context.restore();
}

function drawRisoHeadgear(context: CanvasRenderingContext2D, image: HTMLImageElement, size: number, anchors: RisoAnchors, headgear: RisoHeadgear, dy: number): void {
  const scale = size / 1024;
  const rawWidth = anchors.crownWidthPx / RISO_CANONICAL.crownWidthPx;
  const scaleX = Math.min(1.25, Math.max(0.96, 1 + (rawWidth - 1) * headgear.widthFollow));
  const scaleY = 1 + (scaleX - 1) * 0.45;
  const pivotX = 512 * scale;
  const pivotY = (RISO_CANONICAL.crownY + 125) * scale;
  context.save();
  context.translate(pivotX, pivotY + dy * scale);
  context.scale(scaleX, scaleY);
  context.translate(-pivotX, -pivotY);
  context.drawImage(image, 0, 0, size, size);
  context.restore();
}

function drawRisoEyewear(context: CanvasRenderingContext2D, image: HTMLImageElement, size: number, anchors: RisoAnchors): void {
  const scale = size / 1024;
  const span = Math.min(1.16, Math.max(0.9, anchors.eyeSpanPx / RISO_CANONICAL.eyeSpanPx));
  const bodyScale = anchors.eyewearScale ?? 1;
  const scaleX = span * bodyScale;
  const scaleY = (1 + (span - 1) * 0.55) * bodyScale;
  const pivotX = 512 * scale;
  const pivotY = RISO_CANONICAL.eyeCenterY * scale;
  const maxHalfWidth = Math.max(anchors.headWidthPx * 0.52, 202) * scale;
  context.save();
  context.beginPath();
  context.rect(pivotX - maxHalfWidth, 0, maxHalfWidth * 2, size);
  context.clip();
  context.translate(pivotX, pivotY + (anchors.eyeCenterY - RISO_CANONICAL.eyeCenterY) * scale);
  context.scale(scaleX, scaleY);
  context.translate(-pivotX, -pivotY);
  context.drawImage(image, 0, 0, size, size);
  context.restore();
}

async function composeRisoPortrait(seed: string, size: number, kind: RisographPortraitKind): Promise<string> {
  const random = risoRandom(`${RISOGRAPH_VERSION}:${kind}:${seed}`);
  const body = risoPick(kind === "agent" ? AGENT_BODIES : HUMAN_BODIES, random);
  const expression = risoPick(EXPRESSIONS, random);
  const detail = risoPick(DETAILS, random);
  const hair = risoPick(HAIRS, random);
  const clothes = risoPick(CLOTHES, random);
  const headgear = random() < 0.42 ? risoPick(HEADGEAR, random) : null;
  const eyewear = random() < 0.46 ? risoPick(EYEWEAR, random) : null;
  const backGear = random() < 0.24 ? risoPick(BACK_GEAR, random) : null;
  const anchors = kind === "agent" ? AGENT_ANCHORS[body] : RISO_CANONICAL;
  const headgearAnchors = headgear ? HEADGEAR_ANCHORS[headgear] : null;
  const layers = [
    backGear && `prop_${backGear}_back`,
    kind === "person" && `hair_${hair}_back`,
    headgear && `headgear_${headgear}_back`,
    kind === "person" ? `body_human_${body}_blank` : `body_agent_${body}`,
    kind === "person" && `expr_${expression}`,
    kind === "person" && `detail_${detail}`,
    `clothes_${clothes}`,
    kind === "person" && `hair_${hair}_front`,
    eyewear && `eyewear_${eyewear}`,
    headgear && `headgear_${headgear}_shadow`,
    headgear && `headgear_${headgear}_front`,
  ].filter((layer): layer is string => Boolean(layer));
  const images = await Promise.all(layers.map(risoImage));
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return "";
  drawRisoBackdrop(context, size, seed);
  const imageMap = new Map(layers.map((layer, index) => [layer, images[index]]));
  const headgearDy = headgearAnchors
    ? Math.min(
        Math.round((anchors.crownY - RISO_CANONICAL.crownY) * headgearAnchors.crownFollow),
        Math.max(6, anchors.eyeCenterY - RISO_CANONICAL.eyeCenterY + 10),
      )
    : 0;
  if (backGear) drawRisoLayer(context, imageMap.get(`prop_${backGear}_back`)!, size);
  if (kind === "person") drawRisoLayer(context, imageMap.get(`hair_${hair}_back`)!, size);
  if (headgear && headgearAnchors) drawRisoHeadgear(context, imageMap.get(`headgear_${headgear}_back`)!, size, anchors, headgearAnchors, headgearDy);
  const bodyClip = anchors.hasTopEars && headgearAnchors?.tucksAnimalEars && headgearAnchors.clipsHairAbove !== undefined
    ? { centerY: headgearAnchors.clipsHairAbove + headgearDy + 8, dropAtSide: 18, halfWidth: 270 }
    : undefined;
  drawRisoLayer(context, imageMap.get(kind === "person" ? `body_human_${body}_blank` : `body_agent_${body}`)!, size, bodyClip);
  if (kind === "person") {
    context.save();
    context.translate(0, (anchors.eyeCenterY - RISO_CANONICAL.eyeCenterY) * (size / 1024));
    drawRisoLayer(context, imageMap.get(`expr_${expression}`)!, size);
    context.restore();
    drawRisoLayer(context, imageMap.get(`detail_${detail}`)!, size);
  }
  const hairClip = headgearAnchors?.clipsHairAbove !== undefined
    ? { centerY: headgearAnchors.clipsHairAbove + headgearDy, dropAtSide: 86, halfWidth: 215 }
    : undefined;
  if (kind === "person") drawRisoLayer(context, imageMap.get(`hair_${hair}_front`)!, size, hairClip);
  drawRisoLayer(context, imageMap.get(`clothes_${clothes}`)!, size);
  if (eyewear) drawRisoEyewear(context, imageMap.get(`eyewear_${eyewear}`)!, size, anchors);
  if (headgear && headgearAnchors) {
    const mask = document.createElement("canvas");
    mask.width = size;
    mask.height = size;
    const maskContext = mask.getContext("2d");
    if (maskContext) {
      drawRisoLayer(maskContext, imageMap.get(kind === "person" ? `body_human_${body}_blank` : `body_agent_${body}`)!, size, bodyClip);
      if (kind === "person") drawRisoLayer(maskContext, imageMap.get(`hair_${hair}_front`)!, size, hairClip);
      maskContext.globalCompositeOperation = "source-in";
      drawRisoHeadgear(maskContext, imageMap.get(`headgear_${headgear}_shadow`)!, size, anchors, headgearAnchors, headgearDy);
      context.save();
      context.globalCompositeOperation = "multiply";
      context.drawImage(mask, 0, 0);
      context.restore();
    }
    mask.width = 0;
    mask.height = 0;
    drawRisoHeadgear(context, imageMap.get(`headgear_${headgear}_front`)!, size, anchors, headgearAnchors, headgearDy);
  }
  const url = canvas.toDataURL("image/webp", 0.88);
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

function risoKey(seed: string, size: number, kind: RisographPortraitKind): string {
  return `${RISOGRAPH_VERSION}:${kind}:${seed}:${size}`;
}

function loadRisoPortrait(seed: string, size: number, kind: RisographPortraitKind): void {
  const key = risoKey(seed, size, kind);
  if (RISO_CACHE.has(key) || risoRendering.has(key)) return;
  const rendering = composeRisoPortrait(seed, size, kind)
    .then((url) => {
      if (url) RISO_CACHE.set(key, url, dataUrlBytes(url));
      for (const listener of risoListeners.get(key) ?? []) listener();
    })
    .catch(() => undefined)
    .finally(() => risoRendering.delete(key));
  risoRendering.set(key, rendering);
}

export function risographPortraitSnapshot(seed: string | null, size: number, kind: RisographPortraitKind): string | null {
  if (!seed) return null;
  const safeSize = Math.max(64, Math.min(256, Math.round(size)));
  return RISO_CACHE.get(risoKey(seed, safeSize, kind)) ?? null;
}

export function subscribeRisographPortrait(seed: string | null, size: number, kind: RisographPortraitKind, listener: () => void): () => void {
  if (!seed) return () => undefined;
  const safeSize = Math.max(64, Math.min(256, Math.round(size)));
  const key = risoKey(seed, safeSize, kind);
  let listeners = risoListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    risoListeners.set(key, listeners);
  }
  listeners.add(listener);
  loadRisoPortrait(seed, safeSize, kind);
  return () => {
    listeners?.delete(listener);
    if (listeners?.size === 0) risoListeners.delete(key);
  };
}
