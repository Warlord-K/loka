import { test } from "node:test";
import assert from "node:assert/strict";
import { filterNewTabChoices, SUGGESTED_TAB_VIEWS } from "./new-tab-menu.ts";

const sample = [
  { key: "top:agent:priya", group: "Suggested", label: "Priya", detail: "Main" },
  { key: "top:web", group: "Suggested", label: "Browser", detail: "Mac app" },
  { key: "top:terminal", group: "Suggested", label: "Terminal", detail: "MacBook Pro" },
  { key: "top:view:chat", group: "Suggested", label: "Chat" },
  { key: "top:view:pages", group: "Suggested", label: "Pages" },
  { key: "top:view:workspaces", group: "Suggested", label: "Workspaces" },
  { key: "top:view:workshop", group: "Suggested", label: "Workshop" },
  { key: "agent:olive", group: "Agents", label: "Olive" },
  { key: "channel:general", group: "Channels", label: "#general" },
  { key: "page:1", group: "Pages", label: "Roadmap" },
  { key: "workspace:1", group: "Workspaces", label: "Roadmap" },
  { key: "view:home", group: "Views", label: "Home" },
];

test("suggested tab views include Pages without duplicates", () => {
  assert.ok(SUGGESTED_TAB_VIEWS.has("view:pages"));
  assert.ok(SUGGESTED_TAB_VIEWS.has("view:chat"));
  assert.ok(SUGGESTED_TAB_VIEWS.has("view:workspaces"));
  assert.ok(SUGGESTED_TAB_VIEWS.has("view:workshop"));
});

test("search finds items in Suggested and deduplicates matching targets", () => {
  assert.deepEqual(
    filterNewTabChoices(sample, "priya").map((c) => c.key),
    ["top:agent:priya"],
  );
  assert.deepEqual(
    filterNewTabChoices(sample, "pages").map((c) => c.key),
    ["top:view:pages", "page:1"],
  );
  assert.deepEqual(
    filterNewTabChoices(sample, "macbook").map((c) => c.key),
    ["top:terminal"],
  );
  assert.deepEqual(
    filterNewTabChoices(sample, "roadmap").map((c) => c.key),
    ["page:1", "workspace:1"],
  );
  assert.deepEqual(
    filterNewTabChoices(sample, "homw").map((c) => c.key),
    ["view:home"],
  );
  assert.deepEqual(
    filterNewTabChoices(sample, "wrksapce").map((c) => c.key),
    ["top:view:workspaces", "workspace:1"],
  );
});
