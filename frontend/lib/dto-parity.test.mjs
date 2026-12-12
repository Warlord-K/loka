import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo, readRepoText } from "./repo-files.mjs";

const fixturePath = join(repo, "shared", "tests", "fixtures", "dto_parity.json");
const bundle = JSON.parse(readFileSync(fixturePath, "utf8"));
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

function assertFieldsPresent(obj, fields, label, allowMissing = new Set()) {
  assert.equal(typeof obj, "object");
  assert.ok(obj !== null, `${label} must be an object`);
  for (const field of fields) {
    if (allowMissing.has(field)) continue;
    assert.ok(field in obj, `${label} missing required TS field "${field}"`);
  }
}

test("golden DTO parity fixture contains every core Rust-serialized DTO", () => {
  for (const key of ["agent", "task", "run", "message", "event", "runner", "ui_card", "workspace", "todo", "quest_wait"]) {
    assert.ok(key in bundle, `missing golden fixture section: ${key}`);
  }
});

test("Rust DTO JSON satisfies required TypeScript interface fields across Web contracts", () => {
  assertFieldsPresent(bundle.agent, requiredInterfaceFields(worldTs, "WorldAgent"), "WorldAgent", new Set(["cost_usd", "tokens"]));
  assertFieldsPresent(bundle.task, requiredInterfaceFields(worldTs, "TaskBrief"), "TaskBrief");
  assertFieldsPresent(bundle.run, requiredInterfaceFields(worldTs, "SessionRun"), "SessionRun");
  assertFieldsPresent(bundle.message, requiredInterfaceFields(worldTs, "AgentMessage"), "AgentMessage");
  assertFieldsPresent(bundle.event, requiredInterfaceFields(worldTs, "WorldEvent"), "WorldEvent");
  assertFieldsPresent(bundle.runner, requiredInterfaceFields(worldTs, "RunnerView"), "RunnerView");
  assertFieldsPresent(bundle.todo, requiredInterfaceFields(worldTs, "Todo"), "Todo");
  assertFieldsPresent(bundle.quest_wait, requiredInterfaceFields(worldTs, "QuestWaitView"), "QuestWaitView");

  const reportBase = requiredInterfaceFields(reportsTs, "ReportBrief").filter(
    (f) => !["excerpt", "size", "open_marks", "item_count", "link_shared"].includes(f),
  );
  const reportOwn = requiredInterfaceFields(reportsTs, "Report");
  assertFieldsPresent(bundle.workspace, [...reportBase, ...reportOwn], "Report(workspace)");
});

test("wire-skipped internal Rust fields never leak into serialized DTO JSON", () => {
  assert.equal("stable_head_fingerprint" in bundle.run, false);
  assert.equal("share_token" in bundle.workspace, false);
  assert.equal("quest_scope" in bundle.event, false);
});

test("UI card, workspace canvas, runner capabilities, and quest wait payloads preserve nested shapes", () => {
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
  assert.equal(bundle.todo.proposals.length, 1);
});
