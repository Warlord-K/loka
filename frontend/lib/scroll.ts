export const SCROLL_JUMP = "loka:scroll-jump";

type Block = "start" | "center" | "nearest" | "end";

const GLIDE_SCREENS = 1.25;

function scrollArea(el: Element): HTMLElement | null {
  let node = el.parentElement;
  while (node) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return null;
}

export function scrollWithin(el: Element | null | undefined, opts: { block?: Block; smooth?: boolean } = {}) {
  if (!el) return;
  const area = scrollArea(el);
  if (!area) return;
  if (area.scrollWidth <= area.clientWidth + 1 && area.scrollLeft === 0) return;
  const box = area.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  const delta = rect.top - box.top - area.clientTop;
  const view = area.clientHeight;
  const block = opts.block ?? "start";
  let top: number;
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  if (block === "start") top = area.scrollTop + delta - margin;
  else if (block === "end") top = area.scrollTop + delta + rect.height - view;
  else if (block === "center") top = area.scrollTop + delta - (view - rect.height) / 2;
  else if (delta < 0) top = area.scrollTop + delta;
  else if (delta + rect.height > view) top = area.scrollTop + delta + rect.height - view;
  else return;
  area.dispatchEvent(new Event(SCROLL_JUMP));
  const calm = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const smooth = opts.smooth && !calm;
  const gap = top - area.scrollTop;
  if (smooth && Math.abs(gap) > view * GLIDE_SCREENS) area.scrollTop = top - Math.sign(gap) * view * GLIDE_SCREENS;
  area.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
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
