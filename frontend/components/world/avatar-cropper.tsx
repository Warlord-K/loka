"use client";

import { useCallback, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowsOutCardinal, Image as ImageGlyph } from "@phosphor-icons/react";
import type { AvatarCrop } from "@/lib/avatars";
import { cn } from "@/lib/utils";
import { FOCUS } from "./styles";

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

export const CENTERED_CROP: AvatarCrop = { zoom: 1, panX: 0, panY: 0 };

function clamp(value: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, value));
}

export function AvatarCropper({
  src,
  crop,
  onCrop,
  className,
  stageClassName,
}: {
  src: string;
  crop: AvatarCrop;
  onCrop: (next: (cur: AvatarCrop) => AvatarCrop) => void;
  className?: string;
  stageClassName?: string;
}) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [moved, setMoved] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const wheelOff = useRef<(() => void) | null>(null);

  const ratio = useMemo(() => {
    if (!natural) return { x: crop.zoom, y: crop.zoom };
    const side = Math.min(natural.w, natural.h);
    return { x: (natural.w / side) * crop.zoom, y: (natural.h / side) * crop.zoom };
  }, [natural, crop.zoom]);
  const over = { x: Math.max(0, ratio.x - 1), y: Math.max(0, ratio.y - 1) };
  const imageStyle: CSSProperties = {
    width: `${ratio.x * 100}%`,
    height: `${ratio.y * 100}%`,
    transform: `translate(${(crop.panX * over.x * 50) / ratio.x}%, ${(crop.panY * over.y * 50) / ratio.y}%)`,
  };

  const zoomTo = useCallback((next: (zoom: number) => number) => {
    setMoved(true);
    onCrop((cur) => ({ ...cur, zoom: clamp(next(cur.zoom), MIN_ZOOM, MAX_ZOOM) }));
  }, [onCrop]);

  const stageRef = useCallback(
    (stage: HTMLDivElement | null) => {
      wheelOff.current?.();
      wheelOff.current = null;
      if (!stage) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rate = e.ctrlKey ? 0.01 : 0.0018;
        zoomTo((zoom) => zoom * Math.exp(-e.deltaY * rate));
      };
      stage.addEventListener("wheel", onWheel, { passive: false });
      wheelOff.current = () => stage.removeEventListener("wheel", onWheel);
    },
    [zoomTo],
  );

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const pans: Record<string, [number, number]> = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] };
    const pan = pans[e.key];
    if (pan) {
      e.preventDefault();
      e.stopPropagation();
      setMoved(true);
      onCrop((cur) => ({ ...cur, panX: clamp(cur.panX + pan[0], -1, 1), panY: clamp(cur.panY + pan[1], -1, 1) }));
      return;
    }
    if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      e.stopPropagation();
      zoomTo((zoom) => zoom + (e.key === "-" ? -0.1 : 0.1));
    }
  };

  const changed = crop.zoom !== 1 || crop.panX !== 0 || crop.panY !== 0;
  const zoomButton = cn("grid h-[1.9em] w-[1.9em] shrink-0 place-items-center rounded-[0.45em] text-w-text2 transition-colors duration-150 hover:bg-w-sand hover:text-w-strong disabled:pointer-events-none disabled:opacity-35", FOCUS);

  return (
    <div className={cn("flex flex-col", className)}>
      <div
        ref={stageRef}
        role="group"
        tabIndex={0}
        aria-label="Crop your picture. Drag or use the arrow keys to move it, and scroll or press plus and minus to zoom."
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          e.preventDefault();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {}
          setDrag({ x: e.clientX, y: e.clientY, panX: crop.panX, panY: crop.panY });
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          const side = frameRef.current?.getBoundingClientRect().width || 1;
          const dx = over.x > 0 ? (2 * (e.clientX - drag.x)) / (over.x * side) : 0;
          const dy = over.y > 0 ? (2 * (e.clientY - drag.y)) / (over.y * side) : 0;
          if (dx || dy) setMoved(true);
          onCrop((cur) => ({ ...cur, panX: clamp(drag.panX + dx, -1, 1), panY: clamp(drag.panY + dy, -1, 1) }));
        }}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
        className={cn(
          "relative isolate min-h-[9em] w-full touch-none select-none overflow-hidden rounded-[0.85em] border-2 border-w-ink bg-w-invert outline-hidden",
          drag ? "cursor-grabbing" : "cursor-grab",
          FOCUS,
          stageClassName,
        )}
      >
        <img src={src} alt="" aria-hidden draggable={false} className="pointer-events-none absolute inset-0 -z-10 h-full w-full scale-125 object-cover opacity-45 blur-xl" />
        <div ref={frameRef} className="absolute inset-y-[0.85em] left-1/2 flex aspect-square -translate-x-1/2 items-center justify-center">
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })}
            style={imageStyle}
            className={cn("pointer-events-none max-w-none shrink-0 select-none transition-opacity duration-300 ease-w-out", natural ? "opacity-100" : "opacity-0")}
          />
        </div>
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-[0.85em] left-1/2 aspect-square -translate-x-1/2 rounded-[22%] shadow-[0_0_0_100em_rgb(0_0_0/0.5)] ring-2 ring-white/90"
        >
          <span
            className={cn(
              "absolute inset-0 grid grid-cols-3 grid-rows-3 overflow-hidden rounded-[inherit] transition-opacity duration-200 ease-w-out [&>i:nth-child(3n+2)]:border-x [&>i:nth-child(n+4):nth-child(-n+6)]:border-y [&>i]:border-white/40",
              drag ? "opacity-100" : "opacity-0",
            )}
          >
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
        </div>
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute bottom-[0.5em] left-1/2 inline-flex -translate-x-1/2 items-center gap-[0.35em] whitespace-nowrap rounded-[0.5em] bg-black/55 px-[0.6em] py-[0.25em] text-[0.72em] font-semibold text-white transition-opacity duration-200 ease-w-out",
            moved || drag ? "opacity-0" : "opacity-100",
          )}
        >
          <ArrowsOutCardinal size="1.05em" weight="bold" />
          Drag to move
        </span>
      </div>

      <div className="mt-[0.55em] flex items-center gap-[0.35em]">
        <button type="button" aria-label="Zoom out" disabled={crop.zoom <= MIN_ZOOM} onClick={() => zoomTo((zoom) => zoom - 0.25)} className={zoomButton}>
          <ImageGlyph size="0.85em" weight="bold" />
        </button>
        <input
          type="range"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={0.01}
          value={crop.zoom}
          aria-label="Zoom"
          aria-valuetext={`${crop.zoom.toFixed(1)} times`}
          onChange={(e) => {
            const zoom = Number(e.target.value);
            zoomTo(() => zoom);
          }}
          className="h-[1.9em] min-w-0 flex-1 cursor-pointer accent-w-teal"
        />
        <button type="button" aria-label="Zoom in" disabled={crop.zoom >= MAX_ZOOM} onClick={() => zoomTo((zoom) => zoom + 0.25)} className={zoomButton}>
          <ImageGlyph size="1.25em" weight="bold" />
        </button>
        <button
          type="button"
          tabIndex={changed ? 0 : -1}
          aria-hidden={!changed}
          onClick={() => onCrop(() => CENTERED_CROP)}
          className={cn(
            "ml-[0.2em] h-[1.9em] shrink-0 rounded-[0.45em] px-[0.5em] text-[0.8em] font-semibold text-w-link transition-opacity duration-150 ease-w-out hover:bg-w-sand",
            changed ? "opacity-100" : "pointer-events-none opacity-0",
            FOCUS,
          )}
        >
          Reset
        </button>
      </div>
    </div>
  );
}
