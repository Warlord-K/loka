type ResizeStyle = Pick<CSSStyleDeclaration, "cursor" | "userSelect">;

type ResizeDragEnvironment = {
  requestFrame: (callback: FrameRequestCallback) => number;
  cancelFrame: (handle: number) => void;
  bodyStyle: ResizeStyle;
};

type ResizeDragOptions = {
  target: HTMLElement;
  pointerId: number;
  start: number;
  axis: "x" | "y";
  cursor: "col-resize" | "row-resize";
  preview: (position: number) => void;
  commit: (position: number) => void;
  rollback: () => void;
};

type StyleLease = {
  token: symbol;
  cursor: ResizeDragOptions["cursor"];
};

type StyleState = {
  cursor: string;
  userSelect: string;
  leases: StyleLease[];
};

const styleStates = new WeakMap<object, StyleState>();

function acquireStyle(style: ResizeStyle, cursor: ResizeDragOptions["cursor"]): () => void {
  const token = Symbol();
  const state = styleStates.get(style) ?? { cursor: style.cursor, userSelect: style.userSelect, leases: [] };
  state.leases.push({ token, cursor });
  styleStates.set(style, state);
  style.cursor = cursor;
  style.userSelect = "none";
  return () => {
    const current = styleStates.get(style);
    if (!current) return;
    current.leases = current.leases.filter((lease) => lease.token !== token);
    const active = current.leases.at(-1);
    if (active) {
      style.cursor = active.cursor;
      style.userSelect = "none";
      return;
    }
    style.cursor = current.cursor;
    style.userSelect = current.userSelect;
    styleStates.delete(style);
  };
}

function browserEnvironment(): ResizeDragEnvironment {
  return {
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (handle) => window.cancelAnimationFrame(handle),
    bodyStyle: document.body.style,
  };
}

export function startPaneResizeDrag(options: ResizeDragOptions, environment = browserEnvironment()): { cancel: () => void } {
  const { target, pointerId, start, axis, cursor, preview, commit, rollback } = options;
  const position = (event: PointerEvent) => axis === "x" ? event.clientX : event.clientY;
  const releaseStyle = acquireStyle(environment.bodyStyle, cursor);
  let frame: number | null = null;
  let latest = start;
  let rendered: number | null = null;
  let settled = false;

  const clearFrame = () => {
    if (frame === null) return;
    environment.cancelFrame(frame);
    frame = null;
  };
  const render = () => {
    frame = null;
    if (rendered === latest) return;
    rendered = latest;
    preview(latest);
  };
  const removeListeners = () => {
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", up);
    target.removeEventListener("pointercancel", cancel);
    target.removeEventListener("lostpointercapture", lostCapture);
    if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    releaseStyle();
  };
  const finish = (next: number | null) => {
    if (settled) return;
    settled = true;
    clearFrame();
    if (next !== null) latest = next;
    if (next !== null && latest !== start && rendered !== latest) {
      rendered = latest;
      preview(latest);
    }
    removeListeners();
    if (latest === start || next === null) rollback();
    else commit(latest);
  };
  function move(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    latest = position(event);
    if (frame !== null) return;
    frame = environment.requestFrame(render);
  }
  function up(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    finish(position(event));
  }
  function cancel(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    finish(null);
  }
  function lostCapture(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    finish(null);
  }

  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", up);
  target.addEventListener("pointercancel", cancel);
  target.addEventListener("lostpointercapture", lostCapture);
  target.setPointerCapture(pointerId);

  return { cancel: () => finish(null) };
}
