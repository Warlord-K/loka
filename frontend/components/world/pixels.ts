export type Ctx = CanvasRenderingContext2D;

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

export function context(c: HTMLCanvasElement, options?: CanvasRenderingContext2DSettings): Ctx {
  const ctx = c.getContext("2d", options);
  if (!ctx) throw new Error("2d context unavailable");
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

export function rect(ctx: Ctx, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

export function disc(ctx: Ctx, cx: number, cy: number, r: number, color: string): void {
  ctx.fillStyle = color;
  for (let dy = -r; dy <= r; dy++) {
    const hw = Math.floor(Math.sqrt(Math.max(0, r * r - dy * dy + r * 0.6)));
    ctx.fillRect(Math.round(cx - hw), Math.round(cy + dy), hw * 2 + 1, 1);
  }
}

export function ellipse(ctx: Ctx, cx: number, cy: number, rx: number, ry: number, color: string): void {
  ctx.fillStyle = color;
  for (let dy = -ry; dy <= ry; dy++) {
    const hw = Math.floor(rx * Math.sqrt(Math.max(0, 1 - (dy * dy) / (ry * ry + 0.5))));
    ctx.fillRect(Math.round(cx - hw), Math.round(cy + dy), hw * 2 + 1, 1);
  }
}

function parse(hex: string): [number, number, number] {
  if (typeof hex !== "string") return [0, 0, 0];
  const raw = hex.startsWith("#") ? hex.slice(1) : hex;
  const full = raw.length === 3 ? raw.replace(/./g, "$&$&") : raw;
  const n = /^[0-9a-fA-F]{6}$/.test(full) ? parseInt(full, 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function shade(color: string, amount: number): string {
  const [r, g, b] = parse(color);
  const f = (v: number) => (amount < 0 ? v * (1 + amount) : v + (255 - v) * amount);
  return hex(f(r), f(g), f(b));
}

export function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = parse(a);
  const [r2, g2, b2] = parse(b);
  return hex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

export function rgbOf(color: string): [number, number, number] {
  return parse(color);
}

const GRASS_TONES = [rgbOf("#72bb60"), rgbOf("#6ab45a"), rgbOf("#63ad55")];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export function paintGrass(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const sinX = new Float64Array(w);
  const cosY = new Float64Array(h);
  const sinXY = new Float64Array(w + h - 1);
  for (let x = 0; x < w; x++) sinX[x] = Math.sin(x * 0.041);
  for (let y = 0; y < h; y++) cosY[y] = Math.cos(y * 0.047);
  for (let xy = 0; xy < sinXY.length; xy++) sinXY[xy] = Math.sin(xy * 0.019);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = sinX[x] + cosY[y] + sinXY[x + y] + Math.sin(x * 0.013 - y * 0.017) * 0.9;
      const v = n + ((BAYER[(y & 3) * 4 + (x & 3)] - 7.5) / 16) * 0.7;
      const tone = GRASS_TONES[v > 1.1 ? 0 : v < -1.1 ? 2 : 1];
      const i = (y * w + x) * 4;
      d[i] = tone[0];
      d[i + 1] = tone[1];
      d[i + 2] = tone[2];
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

export type SeededRng = (() => number) & { state: () => number };

export function rng(seed: number): SeededRng {
  let a = seed >>> 0;
  const next = (() => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as SeededRng;
  next.state = () => a;
  return next;
}

export function outline(src: HTMLCanvasElement, color: [number, number, number]): HTMLCanvasElement {
  const out = makeCanvas(src.width + 2, src.height + 2);
  const ctx = context(out);
  ctx.drawImage(src, 1, 1);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  const w = out.width;
  const h = out.height;
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) solid[i] = d[i * 4 + 3] > 0 ? 1 : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (solid[i]) continue;
      const near =
        (x > 0 && solid[i - 1]) ||
        (x < w - 1 && solid[i + 1]) ||
        (y > 0 && solid[i - w]) ||
        (y < h - 1 && solid[i + w]);
      if (near) {
        d[i * 4] = color[0];
        d[i * 4 + 1] = color[1];
        d[i * 4 + 2] = color[2];
        d[i * 4 + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

export function mirror(src: HTMLCanvasElement): HTMLCanvasElement {
  const out = makeCanvas(src.width, src.height);
  const ctx = context(out);
  ctx.translate(src.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(src, 0, 0);
  return out;
}
