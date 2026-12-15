import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isLocalKitUrl,
  kitDeepLink,
  kitSnapshotFilename,
  parseKitSnapshot,
  publishedToSnapshot,
} from "./kits.ts";

const TOKEN = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6";

test("kitDeepLink builds loka:// and lokapro:// deep links with validated source URLs", () => {
  assert.equal(kitDeepLink("loka", TOKEN), `loka://kit/${TOKEN}`);
  assert.equal(
    kitDeepLink("loka", TOKEN, `https://loka.ygpt.dev/kit/${TOKEN}?from=x`),
    `loka://kit/${TOKEN}?url=${encodeURIComponent(`https://loka.ygpt.dev/kit/${TOKEN}`)}`,
  );
  assert.equal(
    kitDeepLink("lokapro", TOKEN, `http://127.0.0.1:3000/kit/${TOKEN}`),
    `lokapro://kit/${TOKEN}?url=${encodeURIComponent(`http://127.0.0.1:3000/kit/${TOKEN}`)}`,
  );
  assert.equal(kitDeepLink("loka", TOKEN, `http://evil.example/kit/${TOKEN}`), `loka://kit/${TOKEN}`);
  assert.equal(kitDeepLink("loka", TOKEN, `https://user:pass@loka.ygpt.dev/kit/${TOKEN}`), `loka://kit/${TOKEN}`);
  assert.equal(kitDeepLink("loka", TOKEN, "https://loka.ygpt.dev/kit/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"), `loka://kit/${TOKEN}`);
});

test("isLocalKitUrl identifies loopback URLs and rejects public hosts", () => {
  assert.equal(isLocalKitUrl("http://127.0.0.1:4317/kit/abc"), true);
  assert.equal(isLocalKitUrl("http://localhost:3000/kit/abc"), true);
  assert.equal(isLocalKitUrl("http://[::1]:3000/kit/abc"), true);
  assert.equal(isLocalKitUrl("https://loka.ygpt.dev/kit/abc"), false);
  assert.equal(isLocalKitUrl("not a url"), false);
});

test("kitSnapshotFilename and parseKitSnapshot round-trip secret-free setup files", () => {
  assert.equal(kitSnapshotFilename("CI Scout / Triage!"), "ci-scout-triage.loka-kit.json");
  assert.equal(kitSnapshotFilename("   "), "loka-setup.loka-kit.json");

  const snap = publishedToSnapshot({
    id: "00000000-0000-0000-0000-000000000001",
    token: TOKEN,
    url: `https://loka.ygpt.dev/kit/${TOKEN}`,
    kind: "agent",
    title: "CI Scout",
    summary: "Watches builds",
    version: 2,
    manifest: {
      format: "loka.kit",
      version: 1,
      kind: "agent",
      agents: [{ id: "a1", slug: "scout", name: "Scout", avatar_emoji: "A", cli: "claude", model: "sonnet", role: "member", tags: [], skill_ids: [], mcp_server_ids: [] }],
      skills: [],
      mcp_servers: [],
      rules: [],
      schedules: [],
      watches: [],
    },
    needs: [],
    scan_report: { blocked: false, findings_count: 0, findings: [], stdio_commands: [], schedule_actions: [] },
    install_count: 0,
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
  });
  const parsed = parseKitSnapshot(JSON.stringify(snap));
  assert.ok(parsed);
  assert.equal(parsed.token, TOKEN);
  assert.equal(parsed.title, "CI Scout");
  assert.equal(parsed.manifest.agents.length, 1);

  assert.equal(parseKitSnapshot("{"), null);
  assert.equal(parseKitSnapshot(JSON.stringify({ ...snap, token: "short" })), null);
  assert.equal(parseKitSnapshot(JSON.stringify({ ...snap, manifest: { format: "other", version: 1, agents: [] } })), null);
});
