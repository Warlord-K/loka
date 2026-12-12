import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo, readRepoText } from "./repo-files.mjs";

const fixturePath = join(repo, "shared", "tests", "fixtures", "dto_parity.json");
const bundle = JSON.parse(readFileSync(fixturePath, "utf8"));
const generatedTs = readRepoText(join(repo, "frontend", "lib", "generated", "world-contracts.ts"));
const worldTs = readRepoText(join(repo, "frontend", "lib", "world.ts"));
const reportsTs = readRepoText(join(repo, "frontend", "lib", "reports.ts"));

function requiredInterfaceFields(source, name) {
  const re = new RegExp(`export interface ${name}(?:\\s+extends\\s+[^{]+)?\\s*\\{([\\s\\S]*?)\\n\\}`, "m");
  const match = re.exec(source);
  assert.ok(match, `missing TypeScript interface ${name}`);
  const fields = [];
  for (const rawLine of match[1].split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("}") || line.startsWith("{")) continue;
    const field = /^([A-Za-z_][A-Za-z0-9_]*)(\?)?:/.exec(line);
    if (field && !field[2]) {
      fields.push(field[1]);
    }
  }
  return fields;
}

function allInterfaceFields(source, name) {
  const re = new RegExp(`export interface ${name}(?:\\s+extends\\s+[^{]+)?\\s*\\{([\\s\\S]*?)\\n\\}`, "m");
  const match = re.exec(source);
  assert.ok(match, `missing TypeScript interface ${name}`);
  const fields = new Set();
  for (const rawLine of match[1].split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("}") || line.startsWith("{")) continue;
    const field = /^([A-Za-z_][A-Za-z0-9_]*)(\?)?:/.exec(line);
    if (field) {
      fields.add(field[1]);
    }
  }
  return fields;
}

function assertExactContractMatch(obj, ifaceName, label) {
  assert.equal(typeof obj, "object", `${label} must be an object`);
  assert.ok(obj !== null, `${label} must not be null`);
  const required = requiredInterfaceFields(generatedTs, ifaceName);
  const declared = allInterfaceFields(generatedTs, ifaceName);
  for (const field of required) {
    assert.ok(field in obj, `${label} missing required TS field "${field}"`);
  }
  for (const key of Object.keys(obj)) {
    assert.ok(declared.has(key), `${label} has undeclared Rust wire key "${key}" not in ${ifaceName}`);
  }
}

test("world.ts and reports.ts re-export core contracts from generated world-contracts.ts", () => {
  assert.ok(worldTs.includes("./generated/world-contracts"), "world.ts must import generated contracts");
  assert.ok(reportsTs.includes("./generated/world-contracts"), "reports.ts must import generated contracts");
});

test("golden DTO parity fixture contains every core Rust-serialized DTO and live SSE event", () => {
  const expectedTopLevel = [
    "agent",
    "agent_job",
    "agent_schedule",
    "agent_watch",
    "canvas_mark",
    "channel_member",
    "channel_message",
    "channel_summary",
    "decision_summary",
    "event",
    "live_events",
    "mcp_server",
    "message",
    "milestone",
    "minimal",
    "quest_wait",
    "quick_brief",
    "readiness",
    "report_brief",
    "reviewer_choice",
    "run",
    "run_event",
    "runner",
    "runner_registration",
    "session_brief",
    "shell_run",
    "skill",
    "task",
    "todo",
    "todo_proposal",
    "transcript",
    "ui_card",
    "workspace",
    "world_item",
    "world_rule",
  ];
  for (const key of expectedTopLevel) {
    assert.ok(key in bundle, `missing golden fixture section: ${key}`);
  }
  for (const key of [
    "run_live",
    "run_live_payload",
    "agent_typing",
    "agent_typing_payload",
    "presence_canvas",
    "presence_canvas_payload",
  ]) {
    assert.ok(key in bundle.live_events, `missing live_events fixture section: ${key}`);
  }
});

test("Rust DTO JSON matches generated TypeScript interfaces key-for-key across Web contracts", () => {
  const pairs = [
    [bundle.agent, "WorldAgent", "agent"],
    [bundle.agent_job, "AgentJob", "agent_job"],
    [bundle.reviewer_choice, "ReviewerChoice", "reviewer_choice"],
    [bundle.task, "TaskBrief", "task"],
    [bundle.decision_summary, "DecisionSummary", "decision_summary"],
    [bundle.quest_wait, "QuestWaitView", "quest_wait"],
    [bundle.milestone, "Milestone", "milestone"],
    [bundle.session_brief, "SessionBrief", "session_brief"],
    [bundle.run, "SessionRun", "run"],
    [bundle.run_event, "RunEvent", "run_event"],
    [bundle.message, "AgentMessage", "message"],
    [bundle.event, "WorldEvent", "event"],
    [bundle.runner, "RunnerView", "runner"],
    [bundle.runner_registration, "RunnerRegistration", "runner_registration"],
    [bundle.todo, "Todo", "todo"],
    [bundle.todo_proposal, "TodoProposal", "todo_proposal"],
    [bundle.world_item, "WorldItem", "world_item"],
    [bundle.world_rule, "WorldRule", "world_rule"],
    [bundle.durable_wait, "DurableWaitView", "durable_wait"],
    [bundle.agent_schedule, "AgentSchedule", "agent_schedule"],
    [bundle.mcp_server, "McpServer", "mcp_server"],
    [bundle.skill, "Skill", "skill"],
    [bundle.quick_brief, "QuickBrief", "quick_brief"],
    [bundle.shell_run, "ShellRun", "shell_run"],
    [bundle.channel_summary, "ChannelSummary", "channel_summary"],
    [bundle.channel_member, "ChannelMember", "channel_member"],
    [bundle.channel_message, "ChannelMessage", "channel_message"],
    [bundle.canvas_mark, "CanvasMark", "canvas_mark"],
    [bundle.report_brief, "ReportBrief", "report_brief"],
    [bundle.workspace, "Report", "workspace"],
    [bundle.transcript, "TranscriptResponse", "transcript"],
    [bundle.readiness, "Readiness", "readiness"],
    [bundle.agent_watch, "AgentWatch", "agent_watch"],
    [bundle.live_events.run_live, "WorldEvent", "live_events.run_live"],
    [bundle.live_events.run_live_payload, "RunLivePayload", "live_events.run_live_payload"],
    [bundle.live_events.agent_typing, "WorldEvent", "live_events.agent_typing"],
    [bundle.live_events.agent_typing_payload, "AgentTypingPayload", "live_events.agent_typing_payload"],
    [bundle.live_events.presence_canvas, "WorldEvent", "live_events.presence_canvas"],
    [bundle.live_events.presence_canvas_payload, "CanvasPresencePayload", "live_events.presence_canvas_payload"],
  ];
  for (const [obj, ifaceName, label] of pairs) {
    assertExactContractMatch(obj, ifaceName, label);
  }
  const minimalPairs = [
    [bundle.minimal.agent, "WorldAgent", "minimal.agent"],
    [bundle.minimal.task, "TaskBrief", "minimal.task"],
    [bundle.minimal.run, "SessionRun", "minimal.run"],
    [bundle.minimal.message, "AgentMessage", "minimal.message"],
    [bundle.minimal.event, "WorldEvent", "minimal.event"],
    [bundle.minimal.runner, "RunnerView", "minimal.runner"],
    [bundle.minimal.todo, "Todo", "minimal.todo"],
    [bundle.minimal.quest_wait, "QuestWaitView", "minimal.quest_wait"],
    [bundle.minimal.world_rule, "WorldRule", "minimal.world_rule"],
    [bundle.minimal.durable_wait, "DurableWaitView", "minimal.durable_wait"],
    [bundle.minimal.workspace, "Report", "minimal.workspace"],
    [bundle.minimal.run_live_payload, "RunLivePayload", "minimal.run_live_payload"],
    [bundle.minimal.agent_typing_payload, "AgentTypingPayload", "minimal.agent_typing_payload"],
    [bundle.minimal.presence_canvas_payload, "CanvasPresencePayload", "minimal.presence_canvas_payload"],
  ];
  for (const [obj, ifaceName, label] of minimalPairs) {
    assertExactContractMatch(obj, ifaceName, label);
  }
});

test("wire-skipped internal Rust fields never leak into serialized DTO JSON", () => {
  assert.equal("stable_head_fingerprint" in bundle.run, false);
  assert.equal("share_token" in bundle.workspace, false);
  assert.equal("quest_scope" in bundle.event, false);
  assert.equal("last_output_hash" in bundle.agent_watch, false);
});

test("UI card, workspace canvas, runner capabilities, quest wait, and live SSE payloads preserve nested shapes", () => {
  assert.equal(typeof bundle.ui_card.root, "string");
  assert.ok(bundle.ui_card.elements && typeof bundle.ui_card.elements === "object");
  assert.ok(bundle.ui_card.root in bundle.ui_card.elements);
  assert.equal(bundle.message.meta.kind, "ui");
  assert.deepEqual(bundle.message.meta.ui, bundle.ui_card);

  assert.equal(bundle.workspace.kind, "canvas");
  assert.ok(Array.isArray(bundle.workspace.canvas.items) && bundle.workspace.canvas.items.length === 1);
  assert.ok(Array.isArray(bundle.workspace.canvas.edges) && bundle.workspace.canvas.edges.length === 1);

  assert.equal(bundle.runner.status, "online");
  assert.ok(Array.isArray(bundle.runner.capabilities.clis));
  assert.equal(bundle.quest_wait.kind, "http");
  assert.equal(bundle.quest_wait.interval_secs, 60);
  assert.equal(bundle.quest_wait.last_signal_state, "ok");
  assert.equal(bundle.task.asking, "crew");
  assert.equal(bundle.todo.proposals.length, 1);

  assert.equal(bundle.live_events.run_live.seq, 0);
  assert.equal(bundle.live_events.run_live.type, "run.live");
  assert.equal(bundle.live_events.agent_typing.type, "agent.typing");
  assert.equal(bundle.live_events.presence_canvas.type, "presence.canvas");
});
