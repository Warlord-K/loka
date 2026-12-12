import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyLiveEvent,
  clearLiveRun,
  formatThoughtDuration,
  getLiveChatDraft,
  getLiveRun,
  markRunCompleted,
  resetLiveStore,
  settleCompletedRuns,
  stableMessageKey,
  stripControlBlocks,
  wasRunStreamed,
} from "./live-stream.ts";
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path) => readFileSync(join(root, path), "utf8");

function rustConst(file, name) {
  const found = read(file).match(new RegExp(`pub const ${name}: &str = "([^"]+)";`));
  assert.ok(found, `${name} in ${file}`);
  return found[1];
}

function rustKinds() {
  const list = read("shared/src/signals.rs").match(/pub const KINDS: \[&str; \d+\] = \[([^\]]+)\];/);
  assert.ok(list, "KINDS in shared/src/signals.rs");
  const consts = { "crate::typing::EVENT": rustConst("shared/src/typing.rs", "EVENT"), "crate::canvas::PRESENCE_EVENT": rustConst("shared/src/canvas.rs", "PRESENCE_EVENT") };
  return list[1].split(",").map((part) => part.trim()).filter(Boolean).map((part) => consts[part] ?? JSON.parse(part));
}

function listed(file, pattern) {
  const found = read(file).match(pattern);
  assert.ok(found, `live event list in ${file}`);
  return [...found[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("web and server agree on which events are live only", () => {
  const server = rustKinds().sort();
  assert.deepEqual(listed("frontend/lib/world.ts", /LIVE_EVENTS: ReadonlySet<string> = new Set\(\[([^\]]+)\]\)/).sort(), server);
  assert.ok(server.includes("agent.typing") && server.includes("presence.canvas"));
});

const TEMPLATE_HEADINGS = ["Quest folder:", "Workspace:", "Your brief:", "Focus especially on", "Address every finding", "[follow-up from", "pulled you aside", "Task: "];
const SOURCES = ["frontend/components", "frontend/app", "frontend/lib"];

function files(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(path);
    return [".ts", ".tsx", ".swift"].includes(extname(entry.name)) && !entry.name.includes(".test.") ? [path] : [];
  });
}

test("no client reads what was asked out of a run's prompt text", () => {
  const offenders = SOURCES.flatMap(files).flatMap((path) => {
    const text = read(path);
    return TEMPLATE_HEADINGS.filter((heading) => text.includes(heading) && /prompt/i.test(text.slice(Math.max(0, text.indexOf(heading) - 300), text.indexOf(heading) + 300))).map((heading) => `${relative(root, join(root, path))}: ${heading}`);
  });
  assert.deepEqual(offenders, []);
});

function rustSources(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return rustSources(path);
    return extname(entry.name) === ".rs" ? [path] : [];
  });
}

test("runs are copied only through clone_run, which always carries what was asked", () => {
  const copies = ["shared/src", "agent/src", "api/src"].flatMap(rustSources).filter((path) => !path.includes("/tests/")).flatMap((path) => {
    const text = read(path);
    const shipped = text.replace(/\n#\[cfg\(test\)\]\n(pub )?mod [\s\S]*?\n}\n/g, (block) => "\n".repeat(block.split("\n").length - 1));
    return [...shipped.matchAll(/INSERT INTO session_runs[^"]*?FROM session_runs/g)].map((m) => `${path}:${shipped.slice(0, m.index).split("\n").length}`);
  });
  assert.equal(copies.length, 1, `only clone_run may copy a run: ${copies.join(", ")}`);
  assert.match(copies[0], /^shared\/src\/world\/runs\.rs:/);
  const clone = read("shared/src/world/runs.rs").match(/pub async fn clone_run[\s\S]*?\n}\n/);
  assert.ok(clone && /request\)/.test(clone[0]) && /ELSE request END/.test(clone[0]), "clone_run copies request");
});

test("agent tools and voice calls read activity only through agent_feed, which drops quiet notes", () => {
  const readers = [...rustSources("agent/src/world"), "api/src/routes/voice.rs"].filter((path) => !path.includes("/tests/")).flatMap((path) => {
    const shipped = read(path).replace(/\n#\[cfg\(test\)\]\n(pub )?mod [\s\S]*?\n}\n/g, "\n");
    return /\.recent_events(_in|_of)?\(/.test(shipped) ? [path] : [];
  });
  assert.deepEqual(readers, []);
  assert.match(read("shared/src/world/messages.rs"), /pub async fn agent_feed[\s\S]*?payload->>'quiet', ''\) <> 'true'/);
});

function liveFrame(overrides = {}) {
  return {
    seq: 0,
    type: "run.live",
    agent_id: "agent-1",
    session_id: "sess-1",
    run_id: "run-1",
    task_id: null,
    payload: {
      kind: "text",
      run_kind: "turn",
      block_id: 1,
      seq: 1,
      delta: "Hello ",
      done: false,
      started_at_ms: 100,
      chat: true,
      chat_surface: "main",
    },
    created_at: "2026-12-09T00:00:00Z",
    ...overrides,
  };
}

test("applyLiveEvent coalesces deltas, deduplicates seq, reclassifies commentary, and strips control blocks", () => {
  resetLiveStore();
  applyLiveEvent(liveFrame());
  applyLiveEvent(liveFrame({ payload: { ...liveFrame().payload, seq: 1, delta: "DUP" } }));
  applyLiveEvent(liveFrame({ payload: { ...liveFrame().payload, seq: 2, delta: "world <!-- actions [{\"type\":\"status\"}] actions -->", done: true } }));

  let run = getLiveRun("run-1");
  assert.ok(run);
  assert.equal(run.blocks.length, 1);
  assert.equal(run.blocks[0].done, true);
  assert.equal(stripControlBlocks(run.blocks[0].text), "Hello world");
  assert.equal(wasRunStreamed("run-1"), true);

  applyLiveEvent(liveFrame({ payload: { ...liveFrame().payload, kind: "submessage", seq: 3, delta: "", done: true } }));
  run = getLiveRun("run-1");
  assert.equal(run?.blocks[0].kind, "submessage");
  assert.equal(getLiveChatDraft("agent-1", { surface: "main", persistedRunIds: new Set() }), null);
});

test("getLiveChatDraft routes main, aside, and quick strictly by chat_surface and ignores direct runs", () => {
  resetLiveStore();
  applyLiveEvent(liveFrame({ run_id: "run-direct", payload: { kind: "submessage", run_kind: "direct", block_id: 1, seq: 1, delta: "Folder work", done: false, started_at_ms: 5, chat: false } }));
  applyLiveEvent(liveFrame({ run_id: "run-talk", payload: { kind: "text", run_kind: "turn", block_id: 1, seq: 1, delta: "Main reply", done: false, started_at_ms: 10, chat: true, chat_surface: "main" } }));
  applyLiveEvent(liveFrame({ run_id: "run-aside", payload: { kind: "text", run_kind: "aside", block_id: 1, seq: 1, delta: "Side reply", done: false, started_at_ms: 10, chat: true, chat_surface: "aside" } }));
  applyLiveEvent(liveFrame({ run_id: "run-quick", payload: { kind: "text", run_kind: "quick", block_id: 1, seq: 1, delta: "Quick reply", done: false, started_at_ms: 10, chat: true, chat_surface: "quick", quick_session_id: "qs-1" } }));

  const talk = getLiveChatDraft("agent-1", { surface: "main", persistedRunIds: new Set() });
  assert.equal(talk?.runId, "run-talk");
  assert.equal(talk?.text, "Main reply");

  const aside = getLiveChatDraft("agent-1", { surface: "aside", persistedRunIds: new Set() });
  assert.equal(aside?.runId, "run-aside");
  assert.equal(aside?.text, "Side reply");

  assert.equal(getLiveChatDraft("agent-1", { surface: "quick", quickSessionId: null, persistedRunIds: new Set() }), null);
  const quick = getLiveChatDraft("agent-1", { surface: "quick", quickSessionId: "qs-1", persistedRunIds: new Set() });
  assert.equal(quick?.runId, "run-quick");
  assert.equal(quick?.text, "Quick reply");

  assert.equal(getLiveChatDraft("agent-1", { surface: "main", persistedRunIds: new Set(["run-talk"]) }), null);

  markRunCompleted("run-aside");
  assert.equal(getLiveChatDraft("agent-1", { surface: "aside", persistedRunIds: new Set() })?.runId, "run-aside");
  settleCompletedRuns("agent-1", { surface: "aside" });
  assert.equal(getLiveChatDraft("agent-1", { surface: "aside", persistedRunIds: new Set() }), null);
  assert.equal(getLiveChatDraft("agent-1", { surface: "main", persistedRunIds: new Set() })?.runId, "run-talk");

  clearLiveRun("run-talk");
  assert.equal(getLiveRun("run-talk"), null);
  assert.equal(wasRunStreamed("run-talk"), true);
});

test("stableMessageKey matches live run key for primary agent message only", () => {
  const seen = new Set();
  assert.equal(stableMessageKey({ id: "u1", author_kind: "user", run_id: "r1" }, seen), "u1");
  assert.equal(stableMessageKey({ id: "a1", author_kind: "agent", run_id: "r1" }, seen), "run:r1");
  assert.equal(stableMessageKey({ id: "a2", author_kind: "agent", run_id: "r1" }, seen), "a2");
  assert.equal(stableMessageKey({ id: "a3", author_kind: "agent", run_id: null }, seen), "a3");
  assert.equal(formatThoughtDuration({ durationMs: 420 }), "Thought for a moment");
  assert.equal(formatThoughtDuration({ durationMs: 4200 }), "Thought for 4s");
});
