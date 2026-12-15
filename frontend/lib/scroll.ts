export const SCROLL_JUMP = "loka:scroll-jump";

type Block = "start" | "center" | "nearest" | "end" | "reveal";

const GLIDE_SCREENS = 1.25;
const GLIDE_STIFFNESS = 320;
const GLIDE_DAMPING = 2 * Math.sqrt(GLIDE_STIFFNESS);
const GLIDE_MAX_MS = 1600;
const REVEAL_PAD = 16;
const REVEAL_BIAS = 0.4;

const glides = new WeakMap<HTMLElement, () => void>();

function prefersCalm(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function isGliding(area: HTMLElement | null | undefined): boolean {
  return !!area && glides.has(area);
}

export function stopGlide(area: HTMLElement | null | undefined) {
  if (area) glides.get(area)?.();
}

export function glideScroll(
  area: HTMLElement,
  target: () => number | null,
  opts: { onDone?: (arrived: boolean) => void } = {},
) {
  stopGlide(area);
  area.dispatchEvent(new Event(SCROLL_JUMP));
  const clamp = (top: number) => Math.max(0, Math.min(top, area.scrollHeight - area.clientHeight));
  const first = target();
  if (first === null) {
    opts.onDone?.(false);
    return;
  }
  if (prefersCalm()) {
    area.scrollTop = clamp(first);
    opts.onDone?.(true);
    return;
  }
  const view = area.clientHeight;
  const lead = clamp(first) - area.scrollTop;
  if (Math.abs(lead) > view * GLIDE_SCREENS) area.scrollTop = clamp(first) - Math.sign(lead) * view * GLIDE_SCREENS;
  const behavior = area.style.scrollBehavior;
  area.style.scrollBehavior = "auto";
  area.dataset.gliding = "";
  let pos = area.scrollTop;
  let velocity = 0;
  let settled = 0;
  let frame = 0;
  let last = performance.now();
  const started = last;
  let finished = false;
  const finish = (arrived: boolean) => {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(frame);
    for (const type of CANCEL_EVENTS) area.removeEventListener(type, cancel);
    glides.delete(area);
    delete area.dataset.gliding;
    area.style.scrollBehavior = behavior;
    opts.onDone?.(arrived);
  };
  const cancel = () => finish(false);
  for (const type of CANCEL_EVENTS) area.addEventListener(type, cancel, { passive: true });
  glides.set(area, cancel);
  const tick = (now: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    if (!area.isConnected) return finish(false);
    if (Math.abs(area.scrollTop - pos) > 3) return finish(false);
    const goal = target();
    if (goal === null) return finish(false);
    const to = clamp(goal);
    velocity += (GLIDE_STIFFNESS * (to - pos) - GLIDE_DAMPING * velocity) * dt;
    pos += velocity * dt;
    if (Math.abs(to - pos) < 0.5 && Math.abs(velocity) < 12) {
      pos = to;
      settled += 1;
    } else {
      settled = 0;
    }
    area.scrollTop = pos;
    pos = Math.abs(area.scrollTop - pos) <= 1 ? pos : area.scrollTop;
    if (settled >= 2 || now - started > GLIDE_MAX_MS) {
      area.scrollTop = clamp(target() ?? to);
      return finish(true);
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

const CANCEL_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

function scrollArea(el: Element): HTMLElement | null {
  let node = el.parentElement;
  while (node) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return null;
}

function blockTarget(area: HTMLElement, el: Element, block: Block): number | null {
  const box = area.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  const delta = rect.top - box.top - area.clientTop;
  const view = area.clientHeight;
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  if (block === "start") return area.scrollTop + delta - margin;
  if (block === "end") return area.scrollTop + delta + rect.height - view;
  if (block === "center") return area.scrollTop + delta - (view - rect.height) / 2;
  if (block === "reveal") {
    const pad = REVEAL_PAD + margin;
    const room = view - rect.height;
    if (room <= pad * 2) return area.scrollTop + delta - pad;
    return area.scrollTop + delta - Math.max(pad, room * REVEAL_BIAS);
  }
  if (delta < 0) return area.scrollTop + delta;
  if (delta + rect.height > view) return area.scrollTop + delta + rect.height - view;
  return null;
}

export function scrollWithin(
  el: Element | null | undefined,
  opts: { block?: Block; smooth?: boolean; onArrive?: (arrived: boolean) => void } = {},
) {
  if (!el) return opts.onArrive?.(false);
  const area = scrollArea(el);
  if (!area) return opts.onArrive?.(true);
  const block = opts.block ?? "start";
  const initial = blockTarget(area, el, block);
  if (initial === null) return opts.onArrive?.(true);
  if (opts.smooth) {
    const side: Block = block === "nearest" ? (initial < area.scrollTop ? "start" : "end") : block;
    glideScroll(area, () => (el.isConnected ? blockTarget(area, el, side) : null), { onDone: opts.onArrive });
    return;
  }
  stopGlide(area);
  area.dispatchEvent(new Event(SCROLL_JUMP));
  const top = blockTarget(area, el, block) ?? area.scrollTop;
  area.scrollTo({ top: Math.max(0, Math.min(top, area.scrollHeight - area.clientHeight)), behavior: "auto" });
  opts.onArrive?.(true);
}

function inlineScrollArea(el: Element): HTMLElement | null {
  let node = el.parentElement;
  while (node) {
    const { overflowX } = getComputedStyle(node);
    if ((overflowX === "auto" || overflowX === "scroll") && node.scrollWidth > node.clientWidth) return node;
    node = node.parentElement;
  }
  return null;
}

export function scrollInlineWithin(el: Element | null | undefined, opts: { smooth?: boolean } = {}) {
  if (!el) return;
  const area = inlineScrollArea(el);
  if (!area) return;
  if (area.scrollWidth <= area.clientWidth + 1 && area.scrollLeft === 0) return;
  const box = area.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  const delta = rect.left - box.left - area.clientLeft;
  const view = area.clientWidth;
  const pad = 12;
  let left: number | null = null;
  if (delta < pad) left = area.scrollLeft + delta - pad;
  else if (delta + rect.width > view - pad) left = area.scrollLeft + delta + rect.width - view + pad;
  if (left === null) return;
  const calm = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const smooth = opts.smooth && !calm;
  area.scrollTo({ left: Math.max(0, left), behavior: smooth ? "smooth" : "auto" });
}

export function pinClippedScroll(root: HTMLElement): () => void {
  const reset = (event: Event) => {
    const node = event.target;
    if (!(node instanceof HTMLElement) || !root.contains(node)) return;
    const style = getComputedStyle(node);
    if (node.scrollTop && (style.overflowY === "hidden" || style.overflowY === "clip")) node.scrollTop = 0;
    if (node.scrollLeft && (style.overflowX === "hidden" || style.overflowX === "clip")) node.scrollLeft = 0;
  };
  document.addEventListener("scroll", reset, true);
  return () => document.removeEventListener("scroll", reset, true);
}
