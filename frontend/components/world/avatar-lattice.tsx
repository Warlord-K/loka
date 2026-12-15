"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useReducedMotion } from "motion/react";
import type { HumanAvatarPreset } from "@/lib/avatars";
import { cn } from "@/lib/utils";
import { portraitRendering, usePortrait } from "./channel-ui";
import { FOCUS } from "./styles";

type Cell = { col: number; row: number };
type Camera = { x: number; y: number };

const ROW_STEP = 3;
const ROLL_MS = 340;
const SHUFFLE_MS = 620;

function mod(n: number, m: number) {
  return ((n % m) + m) % m;
}

function worldX(cell: Cell) {
  return cell.col + (mod(cell.row, 2) === 1 ? 0.5 : 0);
}

function key(cell: Cell) {
  return `${cell.col}:${cell.row}`;
}

function ease(t: number) {
  return 1 - Math.pow(1 - t, 4);
}

function LatticeThumb({ preset }: { preset: HumanAvatarPreset }) {
  const portrait = usePortrait(preset.look, 4);
  return (
    <img
      src={portrait?.url ?? preset.fallbackSrc}
      alt=""
      draggable={false}
      className={cn("h-full w-full select-none object-contain object-[center_92%]", portrait ? portraitRendering(portrait) : "[image-rendering:pixelated]")}
    />
  );
}

export function useAvatarLattice(presets: readonly HumanAvatarPreset[], valueId: string | null) {
  const count = presets.length;
  const presetAt = useCallback((cell: Cell) => presets[mod(cell.col + cell.row * ROW_STEP, count)], [count, presets]);
  const home = useMemo<Cell>(() => {
    const at = Math.max(0, presets.findIndex((p) => p.id === valueId));
    return { col: at, row: 0 };
  }, [presets, valueId]);
  return { presetAt, home };
}

export function AvatarLattice({
  presets,
  value,
  onChange,
  dimmed = false,
  shuffleSignal = 0,
  label = "Avatar",
  tint,
  className,
  boxClassName,
}: {
  presets: readonly HumanAvatarPreset[];
  value: string | null;
  onChange: (preset: HumanAvatarPreset) => void;
  dimmed?: boolean;
  shuffleSignal?: number;
  label?: string;
  tint?: string;
  className?: string;
  boxClassName?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const { presetAt, home } = useAvatarLattice(presets, value);
  const boxRef = useRef<HTMLDivElement>(null);
  const cellsRef = useRef(new Map<string, HTMLButtonElement>());
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [center, setCenter] = useState<Cell>(home);
  const camera = useRef<Camera>({ x: worldX(home), y: home.row });
  const [span, setSpan] = useState<{ from: Camera; to: Camera }>({ from: camera.current, to: camera.current });
  const frame = useRef(0);
  const centerRef = useRef(center);
  centerRef.current = center;

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pitchY = size.h / 3.5;
  const pitchX = pitchY * 1.12;
  const tile = pitchY * 0.84;

  const paint = useCallback(
    (cam: Camera) => {
      if (!size.w || !size.h) return;
      const halfW = size.w / 2;
      const halfH = size.h / 2;
      for (const [id, el] of cellsRef.current) {
        const [c, r] = id.split(":").map(Number);
        const dx = (worldX({ col: c, row: r }) - cam.x) * pitchX;
        const dy = (r - cam.y) * pitchY;
        const nx = dx / halfW;
        const ny = dy / (halfH * 1.08);
        const d = Math.sqrt(nx * nx + ny * ny);
        const squeeze = 1 - 0.1 * Math.min(1, d);
        const scale = Math.max(0.3, 1.24 - 0.86 * Math.pow(d, 1.1));
        const opacity = d < 0.8 ? 1 : Math.max(0, 1 - (d - 0.8) / 0.24);
        el.style.transform = `translate(${halfW + dx * squeeze - tile / 2}px, ${halfH + dy * squeeze - tile / 2}px) scale(${scale})`;
        el.style.opacity = String(opacity);
        el.style.zIndex = String(Math.round((2 - d) * 50));
        el.style.pointerEvents = opacity < 0.35 ? "none" : "";
      }
    },
    [pitchX, pitchY, size.h, size.w, tile],
  );

  const glide = useCallback(
    (to: Cell, ms: number) => {
      const from = { ...camera.current };
      const target = { x: worldX(to), y: to.row };
      setSpan({ from, to: target });
      setCenter(to);
      window.cancelAnimationFrame(frame.current);
      if (reduced || ms === 0) {
        camera.current = target;
        return;
      }
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / ms);
        const k = ease(t);
        camera.current = { x: from.x + (target.x - from.x) * k, y: from.y + (target.y - from.y) * k };
        paint(camera.current);
        if (t < 1) frame.current = window.requestAnimationFrame(step);
      };
      frame.current = window.requestAnimationFrame(step);
    },
    [paint, reduced],
  );

  useEffect(() => () => window.cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    if (!value) return;
    if (presetAt(centerRef.current).id === value) return;
    const here = centerRef.current;
    let best: Cell | null = null;
    let bestD = Infinity;
    for (let r = here.row - 2; r <= here.row + 2; r += 1) {
      for (let c = here.col - presets.length; c <= here.col + presets.length; c += 1) {
        const cell = { col: c, row: r };
        if (presetAt(cell).id !== value) continue;
        const d = Math.abs(worldX(cell) - worldX(here)) + Math.abs(r - here.row) * 1.2;
        if (d < bestD) {
          bestD = d;
          best = cell;
        }
      }
    }
    if (best) glide(best, ROLL_MS);
  }, [glide, presetAt, presets.length, value]);

  const shuffled = useRef(shuffleSignal);
  useEffect(() => {
    if (shuffled.current === shuffleSignal) return;
    shuffled.current = shuffleSignal;
    const here = centerRef.current;
    const current = presetAt(here).id;
    for (let tries = 0; tries < 24; tries += 1) {
      const dc = (Math.random() < 0.5 ? -1 : 1) * (2 + Math.floor(Math.random() * 3));
      const dr = Math.floor(Math.random() * 3) - 1;
      const cell = { col: here.col + dc, row: here.row + dr };
      if (presetAt(cell).id === current) continue;
      glide(cell, SHUFFLE_MS);
      onChange(presetAt(cell));
      return;
    }
  }, [glide, onChange, presetAt, shuffleSignal]);

  const cells = useMemo(() => {
    if (!size.w || !size.h) return [] as Cell[];
    const spanX = size.w / 2 / pitchX + 1.5;
    const spanY = size.h / 2 / pitchY + 1;
    const minX = Math.min(span.from.x, span.to.x) - spanX;
    const maxX = Math.max(span.from.x, span.to.x) + spanX;
    const minY = Math.floor(Math.min(span.from.y, span.to.y) - spanY);
    const maxY = Math.ceil(Math.max(span.from.y, span.to.y) + spanY);
    const out: Cell[] = [];
    for (let r = minY; r <= maxY; r += 1) {
      for (let c = Math.floor(minX) - 1; c <= Math.ceil(maxX); c += 1) out.push({ col: c, row: r });
    }
    return out;
  }, [pitchX, pitchY, size.h, size.w, span]);

  useLayoutEffect(() => {
    paint(camera.current);
  }, [cells, paint]);

  const pick = (cell: Cell) => {
    const preset = presetAt(cell);
    glide(cell, ROLL_MS);
    onChange(preset);
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const here = centerRef.current;
    const odd = mod(here.row, 2) === 1;
    const moves: Record<string, Cell> = {
      ArrowLeft: { col: here.col - 1, row: here.row },
      ArrowRight: { col: here.col + 1, row: here.row },
      ArrowUp: { col: odd ? here.col : here.col - 1, row: here.row - 1 },
      ArrowDown: { col: odd ? here.col + 1 : here.col, row: here.row + 1 },
    };
    const next = moves[e.key];
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    pick(next);
  };

  const centerPreset = presetAt(center);
  const centerKey = key(center);

  return (
    <div className={cn("flex flex-col items-center", className)}>
      <div
        ref={boxRef}
        role="radiogroup"
        aria-label={label}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className={cn(
          "relative isolate h-[12.5em] w-full touch-pan-y select-none overflow-hidden rounded-[1em] outline-hidden transition-opacity duration-200 ease-w-out",
          dimmed && "opacity-55",
          FOCUS,
          boxClassName,
        )}
      >
        {cells.map((cell) => {
          const preset = presetAt(cell);
          const id = key(cell);
          const isCenter = id === centerKey;
          return (
            <button
              key={id}
              ref={(el) => {
                if (el) cellsRef.current.set(id, el);
                else cellsRef.current.delete(id);
              }}
              type="button"
              tabIndex={-1}
              role={isCenter ? "radio" : undefined}
              aria-checked={isCenter ? !dimmed : undefined}
              aria-label={isCenter ? preset.label : undefined}
              aria-hidden={isCenter ? undefined : true}
              title={preset.label}
              onClick={() => pick(cell)}
              style={{ width: tile, height: tile, padding: tile * 0.07, backgroundColor: isCenter && tint ? tint : preset.tint }}
              className={cn(
                "absolute left-0 top-0 origin-center overflow-hidden rounded-[28%] border-2 transition-[border-color,box-shadow,background-color] duration-200 ease-w-out will-change-transform",
                isCenter && !dimmed ? "border-w-ink shadow-[0_0.18em_0_rgb(var(--w-ink))]" : "border-w-ink/20 hover:border-w-ink/55",
              )}
            >
              <LatticeThumb preset={preset} />
            </button>
          );
        })}
      </div>
      <p aria-live="polite" className="mt-[0.35em] min-h-[1.3em] text-[0.82em] font-semibold text-w-strong">
        <span key={centerPreset.id} className={cn("inline-block", !reduced && "animate-w-fade")}>
          {dimmed ? "Using your photo" : centerPreset.label}
        </span>
      </p>
    </div>
  );
}
