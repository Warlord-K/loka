type Puff = [number, number, number];

const SHAPES: { w: number; h: number; puffs: Puff[] }[] = [
  { w: 46, h: 18, puffs: [[8, 13, 4.5], [15, 10, 5.5], [23, 7, 6.5], [32, 9, 5.5], [39, 12, 4.5]] },
  { w: 32, h: 14, puffs: [[7, 10, 4], [13, 7, 5], [20, 6, 5.5], [26, 9, 4]] },
  { w: 60, h: 21, puffs: [[8, 16, 4.5], [15, 12, 6], [24, 8, 7.5], [34, 6, 7], [43, 9, 6.5], [51, 13, 5], [56, 16, 3.5]] },
  { w: 24, h: 11, puffs: [[6, 8, 3.5], [11, 5, 4.5], [17, 7, 3.5]] },
];

function cells(shape: (typeof SHAPES)[number]) {
  const top: string[] = [];
  const shade: string[] = [];
  const rim: string[] = [];
  const base = shape.h - 1;
  const minX = Math.min(...shape.puffs.map(([cx, , r]) => cx - r * 0.6));
  const maxX = Math.max(...shape.puffs.map(([cx, , r]) => cx + r * 0.6));
  const inside = (x: number, y: number) =>
    y >= 0 && y <= base && ((y >= base - 2 && x + 0.5 >= minX && x + 0.5 <= maxX) || shape.puffs.some(([cx, cy, r]) => (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r || (y + 0.5 >= cy && Math.abs(x + 0.5 - cx) <= r)));
  for (let y = 0; y < shape.h; y++) {
    let run = -1;
    let kind = "";
    const flush = (x: number) => {
      if (run < 0) return;
      const d = `M${run} ${y}h${x - run}v1h-${x - run}z`;
      (kind === "shade" ? shade : kind === "rim" ? rim : top).push(d);
      run = -1;
    };
    for (let x = 0; x <= shape.w; x++) {
      const on = x < shape.w && inside(x, y);
      const k = !on ? "" : y >= base - 2 ? "shade" : !inside(x, y - 1) ? "rim" : "top";
      if (k !== kind || !on) {
        flush(x);
        if (on) {
          run = x;
          kind = k;
        } else kind = "";
      }
    }
  }
  return { top: top.join(""), shade: shade.join(""), rim: rim.join("") };
}

const BUILT = SHAPES.map(cells);

export function PixelCloud({ shape = 0, scale = 4, className }: { shape?: number; scale?: number; className?: string }) {
  const s = SHAPES[shape];
  const c = BUILT[shape];
  return (
    <svg width={s.w * scale} height={s.h * scale} viewBox={`0 0 ${s.w} ${s.h}`} shapeRendering="crispEdges" className={className} aria-hidden>
      <path d={c.shade} fill="#cfe2f8" />
      <path d={c.top} fill="#f4f9ff" />
      <path d={c.rim} fill="#ffffff" />
    </svg>
  );
}

const SKY: { shape: number; scale: number; x: string; y: string; o: number; mobile?: boolean }[] = [
  { shape: 2, scale: 5, x: "58%", y: "14%", o: 1 },
  { shape: 1, scale: 4, x: "84%", y: "6%", o: 0.95, mobile: true },
  { shape: 0, scale: 4, x: "72%", y: "34%", o: 0.9 },
  { shape: 3, scale: 4, x: "92%", y: "46%", o: 0.8 },
  { shape: 1, scale: 3, x: "4%", y: "62%", o: 0.55 },
];

export default function Sky() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {SKY.map((c, i) => (
        <div key={i} className={`absolute ${c.mobile ? "" : "hidden md:block"}`} style={{ left: c.x, top: c.y, opacity: c.o }}>
          <PixelCloud shape={c.shape} scale={c.scale} className="drop-shadow-[0_6px_0_rgba(40,90,160,0.08)]" />
        </div>
      ))}
    </div>
  );
}
