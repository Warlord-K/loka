import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_COMPLETED_RUNS,
  applyLiveEvent,
  getLiveRun,
  getLiveRunCounts,
  markRunCompleted,
  resetLiveStore,
} from "./live-stream.ts";
import { ByteBudgetLru, canvasRgbaBytes, dataUrlBytes } from "./portrait-cache.ts";
import { formatDocumentTitle, keepDocumentTitle, normalizeDocumentTitle } from "./document-title.ts";
import { isAppVisible, isWindowOccluded, subscribeAppVisibility, WINDOW_OCCLUSION_EVENT } from "./app-visibility.ts";
import { LruCache } from "./lru-cache.ts";
import { pollWhileVisible } from "./visible-poll.ts";
import { rng } from "../components/world/pixels.ts";
import { previewSound } from "../components/world/sounds.ts";
function readSource(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function makeLiveEvent(runId, agentId, seq, overrides = {}) {
  return {
    type: "run.live",
    run_id: runId,
    agent_id: agentId,
    created_at: "2026-12-12T10:00:00Z",
    payload: {
      kind: "text",
      block_id: 1,
      seq,
      delta: `chunk-${seq}`,
      done: false,
      chat: true,
      chat_surface: "main",
      ...overrides,
    },
  };
}

test("live-stream caps completed runs at 16 while never evicting active streams", () => {
  resetLiveStore();
  try {
    const activeIds = ["active-1", "active-2", "active-3"];
    for (const id of activeIds) {
      applyLiveEvent(makeLiveEvent(id, `agent-${id}`, 1, { delta: "still streaming" }));
    }

    const hugeThinking = "t".repeat(24_000);
    for (let i = 0; i < 25; i += 1) {
      const id = `done-${i}`;
      applyLiveEvent(makeLiveEvent(id, `agent-${i}`, 1, { kind: "thinking", block_id: 0, delta: hugeThinking }));
      applyLiveEvent(makeLiveEvent(id, `agent-${i}`, 2, { kind: "submessage", block_id: 1, delta: "tool step" }));
      applyLiveEvent(makeLiveEvent(id, `agent-${i}`, 3, { kind: "text", block_id: 2, delta: `final-${i}`, done: true }));
      markRunCompleted(id, 1000 + i);
    }

    const counts = getLiveRunCounts();
    assert.equal(counts.active, activeIds.length);
    assert.ok(counts.completed <= MAX_COMPLETED_RUNS, `expected <= ${MAX_COMPLETED_RUNS} completed runs, got ${counts.completed}`);
    assert.equal(counts.completed, MAX_COMPLETED_RUNS);

    for (const id of activeIds) {
      const active = getLiveRun(id);
      assert.ok(active, `active run ${id} must never be evicted`);
      assert.equal(active.completedAt, null);
    }

    for (let i = 0; i < 25 - MAX_COMPLETED_RUNS; i += 1) {
      assert.equal(getLiveRun(`done-${i}`), null, `oldest completed run done-${i} should be evicted`);
    }

    const newest = getLiveRun("done-24");
    assert.ok(newest);
    assert.equal(newest.blocks.some((b) => b.kind === "submessage"), false);
    const thinkingBlock = newest.blocks.find((b) => b.kind === "thinking");
    assert.ok(thinkingBlock);
    assert.ok(thinkingBlock.text.length <= 16_000);
  } finally {
    resetLiveStore();
  }
});

test("ByteBudgetLru enforces decoded byte budget, entry cap, LRU order, and eviction hooks", () => {
  const evicted = [];
  const cache = new ByteBudgetLru({
    maxBytes: 1000,
    maxEntries: 4,
    onEvict: (key, value) => evicted.push([key, value]),
  });

  assert.equal(canvasRgbaBytes(16, 16), 1024);
  assert.equal(dataUrlBytes("abcd"), 8);
  assert.equal(dataUrlBytes(null), 0);

  cache.set("a", "v-a", 400);
  cache.set("b", "v-b", 400);
  assert.equal(cache.get("a"), "v-a");
  cache.set("c", "v-c", 400);

  assert.equal(cache.has("b"), false);
  assert.equal(cache.has("a"), true);
  assert.equal(cache.has("c"), true);
  assert.equal(cache.bytes, 800);
  assert.deepEqual(evicted, [["b", "v-b"]]);

  cache.set("d", "v-d", 100);
  cache.set("e", "v-e", 50);
  cache.set("f", "v-f", 50);
  assert.ok(cache.size <= 4);
  assert.ok(cache.bytes <= 1000);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
});

test("static avatar portraits use a single front-idle frame and bounded caches", () => {
  const sprites = readSource("../components/world/sprites.ts");
  const portraitStart = sprites.indexOf("export function figurePortrait(");
  assert.ok(portraitStart >= 0);
  const portraitEnd = sprites.indexOf("\nfunction rowHasInk(", portraitStart);
  assert.ok(portraitEnd > portraitStart);
  const portraitFn = sprites.slice(portraitStart, portraitEnd);
  assert.ok(portraitFn.includes("frontIdleFrame("), "figurePortrait must build only the single front-idle frame");
  assert.ok(!portraitFn.includes("figureFor("), "figurePortrait must not build full 27-frame figures");
  assert.ok(sprites.includes("new ByteBudgetLru"), "sprites.ts must enforce a byte budget on portrait canvases");

  const channelUi = readSource("../components/world/channel-ui.tsx");
  assert.ok(channelUi.includes("classicPortraits = new ByteBudgetLru"), "classicPortraits must be byte-budgeted");
  assert.ok(channelUi.includes("newArtPortraits = new ByteBudgetLru"), "newArtPortraits must be byte-budgeted");

  const characters = readSource("../components/world/characters.ts");
  assert.ok(characters.includes("downIdle"), "buildSheet must share repeated down idle frame");
  assert.ok(characters.includes("upIdle"), "buildSheet must share repeated up idle frame");
  assert.ok(characters.includes("rightIdle"), "buildSheet must share mirrored right frames");
  assert.ok(characters.includes("sheetCache"), "buildSheet must share identical looks across resident sheets");
  assert.ok(characters.includes("releaseSheet(evicted)"), "sheetCache eviction must zero evicted canvas backing stores");
  assert.ok(characters.includes("canvas.width = 0") && characters.includes("canvas.height = 0"), "releaseSheet must zero canvas width and height");
});

test("60fps hygiene guards stay intact across providers, minimap, shimmer, and date formatting", () => {
  const providers = readSource("../app/providers.tsx");
  assert.match(providers, /refetchOnWindowFocus:\s*false/, "providers.tsx must keep refetchOnWindowFocus: false");

  const anchors = readSource("../components/world/chat-input-anchors.tsx");
  const minimapStart = anchors.indexOf("export const ChatAnchorMinimap");
  assert.ok(minimapStart >= 0);
  const minimapEnd = anchors.indexOf("export const ", minimapStart + 1);
  const minimapSource = anchors.slice(minimapStart, minimapEnd > minimapStart ? minimapEnd : undefined);
  const effectStart = minimapSource.indexOf("useEffect(() => {\n    if (sampledAnchors.length === 0)");
  const effectEnd = minimapSource.indexOf("}, [scrollContainer, sampledSignature", effectStart);
  assert.ok(effectStart >= 0 && effectEnd > effectStart, "ChatAnchorMinimap measurement must live inside its effect");
  const outsideEffect = minimapSource.slice(0, effectStart) + minimapSource.slice(effectEnd);
  assert.ok(!outsideEffect.includes("getBoundingClientRect"), "ChatAnchorMinimap must not read getBoundingClientRect in render body");
  assert.ok(!outsideEffect.includes("scrollHeight"), "ChatAnchorMinimap must not read scrollHeight in render body");

  const shimmer = readSource("../components/world/shimmer.tsx");
  const skeleton = readSource("../components/world/skeleton.tsx");
  assert.ok(!/background-position/i.test(shimmer), "Shimmer must not animate background-position");
  assert.ok(!/background-position/i.test(skeleton), "SkeletonBar must not animate background-position");
  assert.ok(shimmer.includes("animate-w-shimmer"));
  assert.ok(!shimmer.includes("will-change-transform"), "Shimmer must not unconditionally promote permanent GPU layers");
  assert.ok(shimmer.includes("useAppVisible"), "Shimmer must pause animated overlay when document is hidden or window is occluded");
  assert.ok(skeleton.includes("animate-w-shimmer"));
  for (const rel of ["./world.ts", "../components/world/message-row.tsx", "../components/world/quest-room.tsx"]) {
    const src = readSource(rel);
    assert.ok(!/\btoLocale(?:Time|Date)String\b/.test(src), `${rel} must use cached date-format.ts helpers instead of raw toLocaleTimeString/toLocaleDateString`);
  }
});

test("hidden-tab autosave flush, external terminal ownership, and 3D disposal guards stay intact", () => {
  const reports = readSource("../components/world/reports-ui.tsx");
  assert.ok(reports.includes("autosavePendingRef"), "reports-ui.tsx must track and flush pending autosave on hide/unmount");

  const terminal = readSource("../components/world/terminal.tsx");
  assert.ok(terminal.includes("acquireShellPool("), "terminal.tsx must acquire shells from external ShellPool");
  assert.ok(terminal.includes("releaseShellPool("), "terminal.tsx must release/suspend shells via external ShellPool");

  const canvasModel = readSource("../components/world/canvas-model.tsx");
  assert.ok(canvasModel.includes("disposeObject3D("), "canvas-model.tsx must dispose Three.js scene resources");

  const mediaViewer = readSource("../components/world/workbench/media-viewer.tsx");
  assert.ok(mediaViewer.includes("disposeObject3D("), "workbench media-viewer.tsx must dispose Three.js scene resources");
  assert.ok(mediaViewer.includes("if (controlsState.current.spin || interacting || moved)"), "workbench 3D viewer must render on demand when spin is off");
});

test("document.title sync normalizes whitespace and converges in one write under WebKit title collapsing", () => {
  assert.equal(normalizeDocumentTitle("  Pages \n\t  My   Doc  "), "Pages My Doc");
  assert.equal(formatDocumentTitle("  My   Page \n ", 0), "My Page");
  assert.equal(formatDocumentTitle("", 3), "(3) Loka");
  assert.equal(formatDocumentTitle("   \n\t ", 120), "(99+) Loka");
  assert.equal(formatDocumentTitle(null, 2), "(2) Loka");

  function makeWebKitDoc(initialTitle = "Loka", stripExtra = (s) => s) {
    const titleEl = { tagName: "TITLE" };
    const headEl = { tagName: "HEAD" };
    let currentTitleEl = titleEl;
    let rawTitle = initialTitle;
    let writes = 0;
    const observers = [];

    class FakeMutationObserver {
      constructor(cb) {
        this.cb = cb;
        this.target = null;
        this.options = null;
        this.connected = false;
        observers.push(this);
      }
      observe(target, options) {
        this.target = target;
        this.options = options;
        this.connected = true;
      }
      disconnect() {
        this.connected = false;
      }
    }

    const fire = (target) => {
      for (const obs of observers) {
        if (obs.connected && obs.target === target) obs.cb();
      }
    };

    const doc = {
      get title() {
        return stripExtra(rawTitle.replace(/[\t\n\f\r ]+/g, " ").trim());
      },
      set title(value) {
        writes += 1;
        if (writes > 10) throw new Error("document.title mutation loop detected");
        rawTitle = value;
        fire(currentTitleEl);
      },
      head: headEl,
      querySelector(sel) {
        return sel === "title" ? currentTitleEl : null;
      },
    };

    return {
      doc,
      FakeMutationObserver,
      observers,
      get writes() {
        return writes;
      },
      resetWrites() {
        writes = 0;
      },
      mutateUnrelatedHead() {
        fire(headEl);
      },
      replaceTitleElement(nextTitle) {
        currentTitleEl = { tagName: "TITLE" };
        rawTitle = nextTitle;
        fire(headEl);
      },
      externalTitleWrite(nextTitle) {
        rawTitle = nextTitle;
        fire(currentTitleEl);
      },
    };
  }

  for (const input of [
    "  Double  Space  Title  ",
    "Line1\nLine2\tLine3",
    "(3) ",
    "   ",
  ]) {
    const env = makeWebKitDoc("Loka");
    const stop = keepDocumentTitle(env.doc, input, env.FakeMutationObserver);
    assert.equal(env.writes, 1, `expected single write for ${JSON.stringify(input)}`);
    assert.equal(env.doc.title, normalizeDocumentTitle(input));
    const headObs = env.observers.find((o) => o.target === env.doc.head);
    assert.ok(headObs, "head observer should attach for title replacement");
    assert.equal(Boolean(headObs.options?.subtree), false, "head observer must not watch subtree");
    env.mutateUnrelatedHead();
    assert.equal(env.writes, 1, "unrelated head mutation must not rewrite title");
    env.externalTitleWrite("Loka");
    assert.equal(env.writes, 2, "external title overwrite must restore once");
    env.replaceTitleElement("Loka");
    assert.equal(env.writes, 3, "replaced title element must rebind and restore once");
    stop();
  }

  const exotic = makeWebKitDoc("Loka", (s) => s.replace(/\u200B/g, ""));
  const stopExotic = keepDocumentTitle(exotic.doc, "Alpha\u200BBeta", exotic.FakeMutationObserver);
  assert.equal(exotic.writes, 1, "even browser-stripped characters must not loop");
  stopExotic();
});

test("sounds.ts suspends singleton AudioContext after chimes and reschedules on rapid chimes", () => {
  const origAudio = globalThis.AudioContext;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origNow = Date.now;

  let now = 10_000;
  let nextTimerId = 1;
  const timers = new Map();
  let resumeCalls = 0;
  let suspendCalls = 0;
  let instance = null;

  class FakeAudioContext {
    constructor() {
      this.state = "suspended";
      this.currentTime = 0;
      this.destination = {};
      instance = this;
    }
    resume() {
      resumeCalls += 1;
      this.state = "running";
      return Promise.resolve();
    }
    suspend() {
      suspendCalls += 1;
      this.state = "suspended";
      return Promise.resolve();
    }
    createOscillator() {
      return {
        type: "triangle",
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(node) {
          return node;
        },
        start() {},
        stop() {},
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(node) {
          return node;
        },
      };
    }
  }

  try {
    Date.now = () => now;
    globalThis.AudioContext = FakeAudioContext;
    globalThis.setTimeout = (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    };
    globalThis.clearTimeout = (id) => {
      timers.delete(id);
    };

    previewSound("reply", 0.5);
    assert.equal(resumeCalls, 1);
    assert.equal(suspendCalls, 0);
    assert.equal(timers.size, 1);
    const firstDue = [...timers.values()][0].at;
    assert.ok(firstDue >= now + 650, "suspend must wait ~500ms after chime finishes");

    now += 100;
    previewSound("timer", 0.5);
    assert.equal(timers.size, 1, "rapid chime must cancel and reschedule single suspend timer");
    const secondDue = [...timers.values()][0].at;
    assert.ok(secondDue > firstDue, "longer rapid chime must push suspend deadline later");

    now = secondDue;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= now) {
        timers.delete(id);
        entry.fn();
      }
    }
    assert.equal(suspendCalls, 1);
    assert.equal(instance.state, "suspended");

    now += 1000;
    previewSound("notify", 0.5);
    assert.equal(resumeCalls, 2, "next chime must resume suspended AudioContext");
    assert.equal(instance.state, "running");
  } finally {
    globalThis.AudioContext = origAudio;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    Date.now = origNow;
  }
});

test("LruCache touches entries on get and set and evicts oldest beyond capacity", () => {
  assert.throws(() => new LruCache(0), RangeError);
  assert.throws(() => new LruCache(-3), RangeError);
  const cache = new LruCache(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.equal(cache.size, 3);
  assert.equal(cache.peek("a"), 1);
  assert.equal(cache.get("a"), 1);
  cache.set("d", 4);
  assert.equal(cache.has("b"), false);
  assert.deepEqual([...cache.keys()], ["c", "a", "d"]);
  cache.set("c", 30);
  cache.set("e", 5);
  assert.equal(cache.has("a"), false);
  assert.equal(cache.get("c"), 30);
  assert.deepEqual([...cache.keys()], ["d", "e", "c"]);
  assert.equal(cache.delete("e"), true);
  assert.equal(cache.size, 2);
  cache.clear();
  assert.equal(cache.size, 0);
});

test("app-visibility combines document.hidden with macOS window occlusion and drives pollWhileVisible", () => {
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origNow = Date.now;

  const docListeners = new Map();
  const winListeners = new Map();
  const fakeDoc = {
    hidden: false,
    addEventListener(type, fn) {
      const set = docListeners.get(type) ?? new Set();
      set.add(fn);
      docListeners.set(type, set);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn({ type });
    },
  };
  const fakeWin = {
    __lokaWindowOccluded: false,
    addEventListener(type, fn) {
      const set = winListeners.get(type) ?? new Set();
      set.add(fn);
      winListeners.set(type, set);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type, detail) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type, detail });
    },
  };

  let now = 100_000;
  let nextId = 1;
  const timers = new Map();
  Date.now = () => now;
  globalThis.document = fakeDoc;
  globalThis.window = fakeWin;
  globalThis.setTimeout = (fn, delay) => {
    const id = nextId++;
    timers.set(id, { fn, at: now + delay });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };

  try {
    assert.equal(isWindowOccluded(), false);
    assert.equal(isAppVisible(), true);

    const changes = [];
    const unsub = subscribeAppVisibility(() => changes.push(isAppVisible()));
    let loads = 0;
    const stopPoll = pollWhileVisible(() => {
      loads += 1;
    }, 30_000);

    assert.equal(timers.size, 1);

    fakeWin.dispatch(WINDOW_OCCLUSION_EVENT, { occluded: true });
    assert.equal(isWindowOccluded(), true);
    assert.equal(isAppVisible(), false);
    assert.deepEqual(changes, [false]);
    assert.equal(timers.size, 0, "pollWhileVisible must cancel timers while window is occluded");

    fakeDoc.hidden = true;
    fakeDoc.dispatch("visibilitychange");
    assert.deepEqual(changes, [false], "duplicate hidden signals must not notify twice");

    fakeWin.dispatch(WINDOW_OCCLUSION_EVENT, { occluded: false });
    assert.equal(isAppVisible(), false, "app remains hidden while document.hidden is true");
    assert.equal(timers.size, 0);

    now += 15_000;
    fakeDoc.hidden = false;
    fakeDoc.dispatch("visibilitychange");
    assert.equal(isAppVisible(), true);
    assert.deepEqual(changes, [false, true]);
    assert.equal(loads, 1, "returning after stale occlusion must trigger immediate refresh");
    assert.equal(timers.size, 1);

    stopPoll();
    unsub();
    assert.equal(timers.size, 0);
    assert.equal(docListeners.get("visibilitychange")?.size ?? 0, 0);
    assert.equal(winListeners.get(WINDOW_OCCLUSION_EVENT)?.size ?? 0, 0);
  } finally {
    globalThis.document = origDocument;
    globalThis.window = origWindow;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    Date.now = origNow;
  }
});

test("Phase B guards: 0-FPS paused town RAF, 30s lazy ground/water release, occlusion consumers, and bounded LRU caches", () => {
  const engine = readSource("../components/world/engine.ts");
  assert.ok(!engine.includes("PAUSED_FRAME_MS"), "engine.ts must not keep a 30fps paused RAF loop");
  assert.ok(engine.includes("SURFACE_RELEASE_MS = 30_000"), "engine.ts must release ground/water backings after 30s hidden");
  assert.ok(engine.includes("releaseWorldSurfaces"), "engine.ts must zero and null world.ground and world.waterFrames");
  assert.ok(engine.includes("ensureWorldSurfaces"), "engine.ts must lazily rebuild world.ground and world.waterFrames on draw");
  assert.ok(engine.includes("subscribeAppVisibility"), "engine.ts must subscribe to shared app-visibility");

  const thought = readSource("../components/world/thought-matrix.tsx");
  assert.ok(thought.includes("subscribeAppVisibility") && thought.includes("isAppVisible"), "ThoughtMatrix must pause on window occlusion");

  const devices = readSource("../components/world/desktop-devices.tsx");
  assert.ok(devices.includes("pollWhileVisible(load, 60_000)") && devices.includes("pollWhileVisible(loadRunners, 30_000)"));

  for (const rel of ["../components/world/embeds.tsx", "../components/world/chat.tsx", "../components/world/message-links.tsx"]) {
    const src = readSource(rel);
    assert.ok(src.includes("new LruCache"), `${rel} must use bounded LruCache for module-level caches`);
  }

  const r = rng(20260927);
  for (let i = 0; i < 37; i++) r();
  const snap = r.state();
  const original = Array.from({ length: 16 }, () => r());
  const replay = rng(snap);
  assert.deepEqual(Array.from({ length: 16 }, () => replay()), original);
});
