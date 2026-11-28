export type ScrollTargetLike = {
  scrollHeight: number;
  clientHeight: number;
  scrollWidth: number;
  clientWidth: number;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  classList?: { contains: (name: string) => boolean };
};

export function createScrollRevealController(opts: {
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
} = {}) {
  const delayMs = opts.delayMs ?? 750;
  const setTimer = opts.setTimer ?? ((fn, ms) => window.setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((id) => window.clearTimeout(id));
  const timers = new Map<ScrollTargetLike, number>();

  const reveal = (target: ScrollTargetLike | null) => {
    if (!target) return;
    if (target.classList?.contains("scrollbar-none") || target.classList?.contains("no-scrollbar")) return;
    const canScrollY = target.scrollHeight > target.clientHeight + 1;
    const canScrollX = target.scrollWidth > target.clientWidth + 1;
    if (!canScrollY && !canScrollX) return;
    target.setAttribute("data-scrolling", "");
    const existing = timers.get(target);
    if (existing !== undefined) clearTimer(existing);
    const id = setTimer(() => {
      timers.delete(target);
      target.removeAttribute("data-scrolling");
    }, delayMs);
    timers.set(target, id);
  };

  const cleanup = () => {
    for (const [target, id] of timers) {
      clearTimer(id);
      target.removeAttribute("data-scrolling");
    }
    timers.clear();
  };

  return { reveal, cleanup };
}

export function installScrollReveal(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  const controller = createScrollRevealController();
  const onScroll = (event: Event) => {
    const raw = event.target;
    const el = raw === document ? document.documentElement : raw instanceof Element ? raw : null;
    controller.reveal(el);
  };
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    window.removeEventListener("scroll", onScroll, { capture: true });
    controller.cleanup();
  };
}
