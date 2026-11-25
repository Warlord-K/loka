import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAgentTabCommand } from "./agent-tabs.ts";

const OWNER = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG = "bbbbbbbb-0000-4000-8000-000000000002";
const base = { owner_user_id: OWNER, org_id: ORG, quiet: true };

test("tab commands are owner and organization scoped", () => {
  assert.equal(parseAgentTabCommand({ ...base, owner_user_id: "other", action: "list" }, OWNER, ORG), null);
  assert.equal(parseAgentTabCommand({ ...base, org_id: "other", action: "list" }, OWNER, ORG), null);
  assert.equal(parseAgentTabCommand({ ...base, quiet: false, action: "list" }, OWNER, ORG), null);
  assert.deepEqual(parseAgentTabCommand({ ...base, action: "list" }, OWNER, ORG), { action: "list" });
});

test("tab targets and placements reject malformed values", () => {
  assert.deepEqual(parseAgentTabCommand({ ...base, action: "open", placement: "left", target: { kind: "report", id: OWNER, title: "Notes" } }, OWNER, ORG), { action: "open", placement: "left", target: { kind: "report", id: OWNER, title: "Notes" } });
  assert.equal(parseAgentTabCommand({ ...base, action: "open", placement: "somewhere", target: { kind: "report", id: OWNER } }, OWNER, ORG), null);
  assert.equal(parseAgentTabCommand({ ...base, action: "open", target: { kind: "web", url: "https://user:secret@example.com" } }, OWNER, ORG), null);
  assert.deepEqual(parseAgentTabCommand({ ...base, action: "open", target: { kind: "patch", id: OWNER } }, OWNER, ORG), { action: "open", placement: "center", target: { kind: "patch", id: OWNER } });
  assert.equal(parseAgentTabCommand({ ...base, action: "move", target: { kind: "tab", id: "report:abc123" } }, OWNER, ORG), null);
  assert.deepEqual(parseAgentTabCommand({ ...base, action: "move", placement: "right", target: { kind: "tab", id: "report:abc123" } }, OWNER, ORG), { action: "move", placement: "right", target: { kind: "tab", id: "report:abc123" } });
});
