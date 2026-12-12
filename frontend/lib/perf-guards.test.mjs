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
