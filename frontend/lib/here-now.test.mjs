import { test } from "node:test";
import assert from "node:assert/strict";
import { activeAgents, AGENT_HERE_MS, forgetPerson, hearPresence, HERE_TTL_MS, hereLabel, newTabId, nextExpiry, presenceSignal, pruneRoster, rosterList, seedRoster } from "./here-now.ts";
import { sharedWithMe } from "./report-sharing.ts";

const REPORT = "r1";
const signal = (payload) => presenceSignal({ type: "presence.canvas", payload: { report_id: REPORT, ...payload } }, REPORT, "me");
const empty = new Map();

test("presence signals name the person and tab, never yourself or other boards", () => {
  assert.deepEqual(signal({ user_id: "u2", tab: "t-1", name: "Mei", here: true }), { userId: "u2", tab: "t-1", name: "Mei", image: null, leaving: false });
  assert.equal(signal({ user_id: "me", tab: "t-1" }), null);
  assert.equal(presenceSignal({ type: "presence.canvas", payload: { report_id: "other", user_id: "u2" } }, REPORT, "me"), null);
  assert.equal(presenceSignal({ type: "presence.canvas", replayed: true, payload: { report_id: REPORT, user_id: "u2" } }, REPORT, "me"), null);
  assert.equal(signal({ user_id: "u2", tab: "bad tab!" }).tab, "default");
  assert.equal(signal({ user_id: "u2", leaving: true }).leaving, true);
});

test("several tabs of one person count once, and closing one tab keeps them listed", () => {
  let r = hearPresence(empty, signal({ user_id: "u2", tab: "a", name: "Mei" }), 0);
  r = hearPresence(r, signal({ user_id: "u2", tab: "b", name: "Mei" }), 10);
  assert.equal(rosterList(r).length, 1);
  assert.equal(rosterList(r)[0].tabs, 2);
  r = hearPresence(r, signal({ user_id: "u2", tab: "a", leaving: true }), 20);
  assert.deepEqual(rosterList(r).map((p) => [p.userId, p.name, p.tabs]), [["u2", "Mei", 1]]);
  r = hearPresence(r, signal({ user_id: "u2", tab: "b", leaving: true }), 30);
  assert.equal(r.size, 0);
});

test("a leave for someone not listed changes nothing", () => {
  assert.equal(hearPresence(empty, signal({ user_id: "u2", tab: "a", leaving: true }), 0), empty);
});

test("people age out 45 s after their last heartbeat, tab by tab", () => {
  let r = hearPresence(empty, signal({ user_id: "u2", tab: "a", name: "Mei" }), 0);
  r = hearPresence(r, signal({ user_id: "u2", tab: "b", name: "Mei" }), 20_000);
  assert.equal(pruneRoster(r, HERE_TTL_MS - 1), r);
  assert.equal(nextExpiry(r, 1000), HERE_TTL_MS - 1000);
  const one = pruneRoster(r, HERE_TTL_MS);
  assert.equal(rosterList(one)[0].tabs, 1);
  assert.equal(pruneRoster(one, 20_000 + HERE_TTL_MS).size, 0);
  assert.equal(nextExpiry(empty, 0), null);
});

test("a heartbeat keeps a tab alive", () => {
  let r = hearPresence(empty, signal({ user_id: "u2", tab: "a" }), 0);
  r = hearPresence(r, signal({ user_id: "u2", tab: "a", here: true }), 40_000);
  assert.equal(pruneRoster(r, 60_000).size, 1);
});

test("the server list seeds the roster without yourself, and real tabs replace seeded ones", () => {
  const now = Date.parse("2026-11-30T12:00:30Z");
  let r = seedRoster(empty, [
    { user_id: "u2", name: "Mei", image: null, tabs: 2, last_seen: "2026-11-30T12:00:20Z" },
    { user_id: "me", name: "Me", tabs: 1, last_seen: "2026-11-30T12:00:29Z" },
    { user_id: "u3", name: "Ana", tabs: ["x1"], last_seen: "not a date" },
  ], "me", now);
  assert.deepEqual(rosterList(r).map((p) => [p.name, p.tabs]), [["Ana", 1], ["Mei", 2]]);
  assert.equal(nextExpiry(r, now), HERE_TTL_MS - 10_000);
  r = hearPresence(r, signal({ user_id: "u2", tab: "real" }), now);
  assert.equal(rosterList(r).find((p) => p.userId === "u2").tabs, 1);
  assert.equal(rosterList(r).find((p) => p.userId === "u2").name, "Mei");
  assert.equal(seedRoster(r, null, "me", now), r);
});

test("a removed member leaves the roster at once", () => {
  const r = hearPresence(empty, signal({ user_id: "u2", tab: "a" }), 0);
  assert.equal(forgetPerson(r, "u2").size, 0);
  assert.equal(forgetPerson(r, "u9"), r);
});

test("agents count as here for a while after their last edit", () => {
  const seen = new Map([["a1", 0], ["a2", 5000]]);
  assert.deepEqual(activeAgents(seen, 6000), ["a2", "a1"]);
  assert.deepEqual(activeAgents(seen, AGENT_HERE_MS + 1), ["a2"]);
});

test("labels and tab ids", () => {
  assert.equal(hereLabel([{ name: "A" }, { name: "B" }]), "Here now: A, B");
  assert.equal(hereLabel([{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }, { name: "E" }]), "Here now: A, B, C and 2 more");
  assert.match(newTabId(), /^[0-9a-f]{24}$/);
  assert.notEqual(newTabId(), newTabId());
});

test("a share event is for me only when it names me", () => {
  assert.ok(sharedWithMe({ user_id: "me" }, "me"));
  assert.ok(!sharedWithMe({ user_id: "u2", members: ["me", "u2"] }, "me"));
  assert.ok(sharedWithMe({ by_user_id: "o", owner_user_id: "o", members: ["me"] }, "me"));
  assert.ok(!sharedWithMe({ by_user_id: "me", owner_user_id: "me", members: ["u2"] }, "me"));
  assert.ok(!sharedWithMe({ members: ["me"] }, null));
});
