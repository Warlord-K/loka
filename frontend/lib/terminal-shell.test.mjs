import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

function moduleUrl(source) {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function element() {
  return {
    appendChild() {},
    remove() {},
    querySelector() {
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
    className: "",
    clientHeight: 300,
    clientWidth: 800,
    isConnected: true,
  };
}

class MockTerminal {
  constructor(options) {
    this.options = options;
    this.cols = 80;
    this.rows = 24;
    this.textarea = element();
    this.selection = "";
  }

  loadAddon() {}
  open() {}
  registerCharacterJoiner(join) {
    this.joinCharacters = join;
  }
  reset() {}
  write() {}
  writeln() {}
  focus() {}
  dispose() {}
  hasSelection() {
    return this.selection.length > 0;
  }
  getSelection() {
    return this.selection;
  }
  onSelectionChange(callback) {
    this.onSelected = callback;
    return { dispose() {} };
  }
  select(selection) {
    this.selection = selection;
    this.onSelected?.();
  }
  trimSelection() {
    this.selection = "";
  }
  onScroll(callback) {
    this.onScrolled = callback;
    return { dispose() {} };
  }
  scroll() {
    this.onScrolled?.();
  }
  onData(callback) {
    this.onInput = callback;
    return { dispose() {} };
  }
  input(data) {
    this.onInput?.(data);
  }
  onResize(callback) {
    this.onSized = callback;
    return { dispose() {} };
  }
  resize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.onSized?.({ cols, rows });
  }
  onTitleChange() {
    return { dispose() {} };
  }
}

class MockFitAddon {
  static instances = [];

  constructor() {
    this.fits = 0;
    MockFitAddon.instances.push(this);
  }

  fit() {
    this.fits += 1;
  }
}

class MockWebSocket {
  static OPEN = 1;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.OPEN;
    this.sent = [];
    MockWebSocket.instances.push(this);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
}

const mocks = {
  loadTerminalFont: async (_size, family) => family || "monospace",
  wb: {
    termClose: async () => {},
    termRelease: () => {},
    termResize: async () => {},
    termWrite: async () => {},
  },
  worldApi: {
    closeTerminal: async () => {},
    openTerminal: async () => ({ session_id: "unused", socket: "ws://unused" }),
  },
  typeCommand: async (_term, send, command, at) => {
    if (!at.alive()) return "cancelled";
    send(command);
    return "typed";
  },
};

globalThis.__terminalShellMocks = mocks;
globalThis.document = {
  body: element(),
  createElement: element,
};
const resizeObservers = [];
const frames = new Map();
let nextFrame = 0;
globalThis.window = globalThis;
globalThis.requestAnimationFrame = (run) => {
  const id = ++nextFrame;
  frames.set(id, run);
  return id;
};
globalThis.cancelAnimationFrame = (id) => frames.delete(id);
globalThis.ResizeObserver = class {
  constructor(run) {
    this.run = run;
    resizeObservers.push(this);
  }
  observe() {}
  disconnect() {}
  resize() {
    this.run([]);
  }
};
globalThis.WebSocket = MockWebSocket;

const mockedModules = new Map([
  ["@xterm/xterm", moduleUrl(`export const Terminal = globalThis.__terminalShellMocks.Terminal;`)],
  ["@xterm/addon-fit", moduleUrl(`export const FitAddon = globalThis.__terminalShellMocks.FitAddon;`)],
  ["@/lib/desktop", moduleUrl(`export const isDesktopApp = () => globalThis.__terminalShellMocks.desktop;`)],
  ["@/lib/terminal-keys", moduleUrl(`export function bindTerminalKeys() {}`)],
  ["@/lib/world", moduleUrl(`export const worldApi = globalThis.__terminalShellMocks.worldApi;`)],
  ["./workbench/bridge", moduleUrl(`export const wb = globalThis.__terminalShellMocks.wb;`)],
  [
    "./terminal-surface",
    moduleUrl(`
      export const TERMINAL_FONTS = "monospace";
      export const loadTerminalFont = (...args) => globalThis.__terminalShellMocks.loadTerminalFont(...args);
      export const readTerminal = () => null;
      export const reducedMotion = () => false;
      export const selectionSpot = () => null;
      export const terminalFontSize = () => 13;
      export const terminalTheme = () => ({});
      export const typeCommand = (...args) => globalThis.__terminalShellMocks.typeCommand(...args);
    `),
  ],
]);

mocks.Terminal = MockTerminal;
mocks.FitAddon = MockFitAddon;

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const mocked = mockedModules.get(specifier);
    if (mocked) return { url: mocked, shortCircuit: true };
    if (specifier === "@/lib/terminal-close") return { url: new URL("./terminal-close.ts", import.meta.url).href, shortCircuit: true };
    if (specifier === "@/lib/terminal-lifecycle") return { url: new URL("./terminal-lifecycle.ts", import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { Shell } = await import("../components/world/terminal-shell.ts");
hooks.deregister();

function shell(id, onSelection = () => {}) {
  const native = [];
  const instance = new Shell(
    id,
    {
      changed() {},
      shortcut() {},
      focused() {},
      selection: onSelection,
      native: (_pane, value) => native.push(value),
    },
    "web",
  );
  return { instance, native };
}

function resetMocks() {
  MockWebSocket.instances = [];
  MockFitAddon.instances = [];
  resizeObservers.length = 0;
  frames.clear();
  mocks.loadTerminalFont = async (_size, family) => family || "monospace";
  mocks.wb.termClose = async () => {};
  mocks.wb.termRelease = () => {};
  mocks.wb.termResize = async () => {};
  mocks.wb.termWrite = async () => {};
  mocks.worldApi.closeTerminal = async () => {};
  mocks.worldApi.openTerminal = async () => ({ session_id: "unused", socket: "ws://unused" });
  mocks.typeCommand = async (_term, send, command, at) => {
    if (!at.alive()) return "cancelled";
    send(command);
    return "typed";
  };
}

function flushFits() {
  for (const [id, run] of [...frames]) {
    frames.delete(id);
    run();
  }
}

test("resize observations fit once per frame", async () => {
  resetMocks();
  const { instance } = shell("resize-pane");
  await Promise.resolve();
  const fitter = MockFitAddon.instances[0];
  const before = fitter.fits;
  const observer = resizeObservers[0];
  observer.resize();
  observer.resize();
  observer.resize();
  assert.equal(frames.size, 1);
  flushFits();
  assert.equal(fitter.fits, before + 1);
  instance.dispose();
});

test("desktop shells use DOM font metrics and preserve flag cell ranges", (context) => {
  resetMocks();
  const canvas = Object.getOwnPropertyDescriptor(window, "OffscreenCanvas");
  class OffscreenCanvas {}
  Object.defineProperty(window, "OffscreenCanvas", { configurable: true, value: OffscreenCanvas });
  mocks.desktop = true;
  context.after(() => {
    mocks.desktop = false;
    if (canvas) Object.defineProperty(window, "OffscreenCanvas", canvas);
    else Reflect.deleteProperty(window, "OffscreenCanvas");
  });
  const open = context.mock.method(MockTerminal.prototype, "open", () => {
    assert.equal(window.OffscreenCanvas, undefined);
  });
  const { instance } = shell("desktop-pane");
  assert.equal(open.mock.callCount(), 1);
  assert.equal(window.OffscreenCanvas, OffscreenCanvas);
  const text = "😀 🇺🇸 👩‍💻 🇰🇷";
  const flags = instance.term.joinCharacters(text).map(([start, end]) => text.slice(start, end));
  assert.deepEqual(flags, ["🇺🇸", "🇰🇷"]);
  instance.dispose();
});

test("a live shell fits with the loaded font and takes the latest choice when revealed", async () => {
  resetMocks();
  const initial = deferred();
  mocks.loadTerminalFont = () => initial.promise;
  const { instance } = shell("hidden-pane");
  const fitter = MockFitAddon.instances[0];
  resizeObservers[0].resize();
  flushFits();
  assert.equal(fitter.fits, 1);
  await instance.openLocal(async () => ({ id: "existing-pty", exited: false }), null, "this Mac");
  initial.resolve("bundled");
  await Promise.resolve();
  flushFits();
  const stale = deferred();
  const latest = deferred();
  mocks.loadTerminalFont = (_size, family) => family === "Menlo" ? stale.promise : latest.promise;

  instance.setSuspended(true);
  instance.setFont("Menlo");
  instance.setFont("Monaco");
  instance.setSuspended(false);
  flushFits();
  assert.equal(instance.term.options.fontFamily, "bundled");
  const fits = fitter.fits;

  instance.setSuspended(true);
  latest.resolve("Monaco");
  stale.resolve("Menlo");
  await Promise.resolve();
  flushFits();
  assert.equal(fitter.fits, fits);
  assert.equal(instance.term.options.fontFamily, "bundled");

  instance.setSuspended(false);
  flushFits();
  assert.equal(fitter.fits, fits + 1);
  assert.equal(instance.term.options.fontFamily, "Monaco");
  assert.equal(instance.native, "existing-pty");
  assert.equal(instance.phase, "live");
  instance.dispose();
});

test("scrolling without a selection does not update the quote", () => {
  resetMocks();
  const selections = [];
  const { instance } = shell("scroll-pane", (...args) => selections.push(args));
  instance.term.scroll();
  assert.equal(selections.length, 0);
  instance.term.select("picked output");
  assert.equal(selections.length, 1);
  instance.term.scroll();
  assert.equal(selections.length, 2);
  instance.term.trimSelection();
  instance.term.scroll();
  assert.equal(selections.length, 3);
  instance.term.scroll();
  assert.equal(selections.length, 3);
  instance.dispose();
});

test("unchanged terminal sizes are sent once per connection", async () => {
  resetMocks();
  const nativeSizes = [];
  mocks.wb.termResize = async (id, cols, rows) => nativeSizes.push([id, cols, rows]);
  const local = shell("local-size-pane").instance;
  await local.openLocal(async () => ({ id: "local-size", exited: false }), null, "this Mac");
  local.term.resize(80, 24);
  local.term.resize(81, 24);
  assert.deepEqual(nativeSizes, [
    ["local-size", 80, 24],
    ["local-size", 81, 24],
  ]);
  local.dispose();

  mocks.worldApi.openTerminal = async () => ({ session_id: "remote-size", socket: "ws://remote-size" });
  const remote = shell("remote-size-pane").instance;
  await remote.openRemote("Build Mac");
  const socket = MockWebSocket.instances.at(-1);
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ type: "status", state: "live" }) });
  remote.term.resize(80, 24);
  remote.term.resize(82, 24);
  assert.deepEqual(socket.sent, [
    { type: "resize", cols: 80, rows: 24 },
    { type: "resize", cols: 82, rows: 24 },
  ]);
  remote.dispose();
});

test("a fresh native open adopts the returned shell id", async () => {
  resetMocks();
  const { instance, native } = shell("fresh-pane");
  await instance.openLocal(async () => ({ id: "fresh-native", exited: false }), null, "this Mac");
  assert.equal(instance.native, "fresh-native");
  assert.equal(instance.phase, "live");
  assert.deepEqual(native, ["fresh-native"]);
  instance.dispose();
});

test("closing a pending native open cancels queued and later input", async () => {
  resetMocks();
  const opened = deferred();
  const closing = deferred();
  const writes = [];
  mocks.wb.termClose = () => closing.promise;
  mocks.wb.termWrite = async (_id, data) => writes.push(data);
  const { instance } = shell("pending-close-pane");
  const opening = instance.openLocal(() => opened.promise, null, "this Mac");
  const queued = instance.type("queued input");
  const close = instance.close();
  opened.resolve({ id: "pending-close-native", exited: false });
  await opening;
  assert.equal(await queued, null);
  assert.equal(await instance.type("later input"), null);
  await Promise.resolve();
  assert.deepEqual(writes, []);
  closing.resolve();
  assert.equal((await close).status, "closed");
  instance.dispose();
});

test("normal terminal input stops during close and resumes after a failed close", async () => {
  resetMocks();
  const closing = deferred();
  const writes = [];
  mocks.wb.termClose = () => closing.promise;
  mocks.wb.termWrite = async (_id, data) => writes.push(data);
  const { instance } = shell("normal-input-close-pane");
  await instance.openLocal(async () => ({ id: "normal-input-close-native", exited: false }), null, "this Mac");
  instance.term.input("before close");
  const close = instance.close();
  instance.term.input("during close");
  closing.reject(new Error("offline"));
  assert.equal((await close).status, "failed");
  instance.term.input("after failed close");
  assert.deepEqual(writes, ["before close", "after failed close"]);
  instance.dispose();
});

test("a failed close still cancels input that was waiting to type", async () => {
  resetMocks();
  const ready = deferred();
  const writes = [];
  mocks.typeCommand = async (_term, send, command, at) => {
    await ready.promise;
    if (!at.alive()) return "cancelled";
    send(command);
    return "typed";
  };
  mocks.wb.termClose = async () => {
    throw new Error("offline");
  };
  mocks.wb.termWrite = async (_id, data) => writes.push(data);
  const { instance } = shell("failed-close-input-pane");
  await instance.openLocal(async () => ({ id: "failed-close-input-native", exited: false }), null, "this Mac");
  const typed = instance.type("waiting input");
  assert.equal((await instance.close()).status, "failed");
  ready.resolve();
  assert.equal(await typed, "cancelled");
  assert.deepEqual(writes, []);
  instance.dispose();
});

test("a failed native close preserves its id and retries the same shell", async () => {
  resetMocks();
  const closes = [];
  let attempts = 0;
  mocks.wb.termClose = async (id) => {
    closes.push(id);
    attempts += 1;
    if (attempts === 1) throw new Error("offline");
  };
  const { instance, native } = shell("native-retry-pane");
  await instance.openLocal(async () => ({ id: "retry-native", exited: false }), null, "this Mac");
  const failed = await instance.close();
  assert.equal(failed.status, "failed");
  assert.equal(instance.native, "retry-native");
  assert.equal(instance.phase, "live");
  assert.deepEqual(native, ["retry-native"]);
  const closed = await instance.close();
  assert.equal(closed.status, "closed");
  assert.equal(instance.native, null);
  assert.equal(instance.phase, "idle");
  assert.deepEqual(closes, ["retry-native", "retry-native"]);
  assert.deepEqual(native, ["retry-native", null]);
  instance.dispose();
});

test("an empty remote close error preserves the exact session for retry", async () => {
  resetMocks();
  const closes = [];
  let attempts = 0;
  mocks.worldApi.openTerminal = async () => ({ session_id: "retry-remote", socket: "ws://retry-remote" });
  mocks.worldApi.closeTerminal = async (id) => {
    closes.push(id);
    attempts += 1;
    if (attempts === 1) throw new Error("");
  };
  const { instance } = shell("remote-retry-pane");
  await instance.openRemote("Build Mac");
  const failed = await instance.close();
  assert.deepEqual(failed, { status: "failed", error: "could not close the remote shell" });
  assert.equal(instance.phase, "starting");
  const closed = await instance.close();
  assert.equal(closed.status, "closed");
  assert.equal(instance.phase, "idle");
  assert.deepEqual(closes, ["retry-remote", "retry-remote"]);
  instance.dispose();
});

test("same-id attaches serialize and late contenders never kill a canvas native id", async () => {
  resetMocks();
  const closes = [];
  mocks.wb.termClose = async (id) => closes.push(id);
  const canvasOpen = deferred();
  const canvas = shell("canvas-pane").instance;
  const panel = shell("panel-pane").instance;
  const canvasOpening = canvas.openLocal(() => canvasOpen.promise, "shared-native", "this Mac");
  await Promise.resolve();
  let panelOpens = 0;
  const panelOpening = panel.openLocal(async () => {
    panelOpens += 1;
    return { id: "shared-native", exited: false };
  }, "shared-native", "this Mac");
  await Promise.resolve();
  assert.equal(panelOpens, 0);
  const panelClosing = panel.close("shared-native");
  assert.equal((await panelClosing).status, "protected");
  canvasOpen.resolve({ id: "shared-native", exited: false });
  await canvasOpening;
  await panelOpening;
  assert.equal(panelOpens, 0);
  assert.equal(canvas.native, "shared-native");
  assert.equal(canvas.phase, "live");
  assert.equal(panel.native, null);
  assert.equal(panel.phase, "idle");
  const staleOpen = deferred();
  const stale = shell("stale-pane").instance;
  const staleOpening = stale.openLocal(() => staleOpen.promise, "missing-native", "this Mac");
  await Promise.resolve();
  stale.dispose();
  staleOpen.resolve({ id: "shared-native", exited: false });
  await staleOpening;
  await Promise.resolve();
  assert.deepEqual(closes, []);
  panel.dispose();
  canvas.dispose();
});
