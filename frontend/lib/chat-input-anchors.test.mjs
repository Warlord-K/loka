import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_RAIL_TICKS,
  RECENT_MESSAGE_LIMIT,
  anchorRelativeTime,
  anchorTagGroups,
  applyInputEventToMessages,
  applyInputsClearedToMessages,
  cleanAnchorLabel,
  computeAnchorRailTicks,
  cycleAnchor,
  dismissAllLabel,
  filterAnchorsByTag,
  isMessageInputOpen,
  mergeAnchorsWithMessages,
  messageApprovalChoice,
  resolveInputTag,
  sameAnchorRailTicks,
  sampleAnchorRailTicks,
  shortMessageRef,
  staleAnchorsOlderThan,
  trimRecentMessages,
} from "./chat-input-anchors.ts";
import {
  applyInputResolvedToNotifications,
  applyNotificationsSync,
  applyNotificationsSyncToChannels,
  dedupeHomeNeeds,
  unifiedChatUnread,
} from "./notifications-sync.ts";
import { buildPresencePayload, createPresenceEmitter, PRESENCE_THROTTLE_MS } from "./presence.ts";
const baseMessage = (overrides = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  agent_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  session_id: null,
  run_id: null,
  author_kind: "agent",
  author_user_id: null,
  author_agent_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  body: "Should we deploy to staging first?",
  created_at: "2026-12-11T10:00:00Z",
  session_role: "main",
  meta: null,
  edited_at: null,
  reply_to: null,
  needs_input: true,
  input_label: "Approve staging deploy",
  input_tag: "decision",
  input_resolved_at: null,
  input_resolution: null,
  ...overrides,
});

const baseAnchor = (overrides = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  agent_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  agent_name: "Abhi",
  author_kind: "agent",
  input_label: "Approve staging deploy",
  input_tag: "decision",
  excerpt: "Should we deploy to staging first?",
  kind: "chat",
  has_choices: false,
  has_drafts: false,
  task_id: null,
  ...overrides,
});

describe("chat input anchors", () => {
  it("cleans anchor labels and strips em dashes", () => {
    assert.equal(cleanAnchorLabel("  Approve \u2014 staging   deploy "), "Approve - staging deploy");
    assert.equal(cleanAnchorLabel("   "), "Needs your input");
    assert.equal(shortMessageRef("11111111-2222-3333-4444-555555555555"), "msg:11111111");
  });

  it("checks open state strictly from database needs_input and input_resolved_at", () => {
    const open = baseMessage();
    assert.equal(isMessageInputOpen(open), true);
    assert.equal(isMessageInputOpen(baseMessage({ input_resolved_at: "2026-12-11T10:05:00Z" })), false);
    assert.equal(isMessageInputOpen(baseMessage({ needs_input: false })), false);
  });

  it("extracts one-click approval choices for drafts and ask cards", () => {
    assert.deepEqual(
      messageApprovalChoice(baseMessage({ meta: { kind: "ask", drafts: [{ to: "Sam", body: "Hi" }] } })),
      { label: "Approve draft", answer: "Approved." },
    );
    assert.deepEqual(
      messageApprovalChoice(baseMessage({ meta: { kind: "ask", drafts: [{ to: "A", body: "1" }, { to: "B", body: "2" }] } })),
      { label: "Approve 2 drafts", answer: "Approved all." },
    );
    assert.deepEqual(
      messageApprovalChoice(baseMessage({ meta: { kind: "ask", choices: ["Skip", "Approve deploy"] } })),
      { label: "Approve deploy", answer: "Approve deploy" },
    );
    assert.equal(messageApprovalChoice(baseMessage({ meta: { kind: "ask", choices: ["Option A", "Option B"] } })), null);
  });

  it("merges older remote anchors with loaded messages and drops resolved or dismissed items", () => {
    const olderAnchor = baseAnchor({ id: "00000000-0000-4000-8000-000000000000", created_at: "2026-12-11T08:00:00Z", input_label: "Earlier question" });
    const resolvedRemote = baseAnchor({ id: "22222222-2222-4222-8222-222222222222", created_at: "2026-12-11T09:00:00Z" });
    const dismissedRemote = baseAnchor({ id: "33333333-3333-4333-8333-333333333333", created_at: "2026-12-11T09:30:00Z" });
    const newerLoaded = baseMessage({ id: "44444444-4444-4444-8444-444444444444", created_at: "2026-12-11T10:30:00Z", input_label: "Pick domain" });

    const merged = mergeAnchorsWithMessages(
      [resolvedRemote, olderAnchor, dismissedRemote],
      [
        baseMessage({ id: resolvedRemote.id, input_resolved_at: "2026-12-11T09:15:00Z" }),
        newerLoaded,
      ],
      new Set([dismissedRemote.id]),
    );

    assert.deepEqual(
      merged.map((a) => a.id),
      [olderAnchor.id, newerLoaded.id],
    );
    assert.equal(merged[0].input_label, "Earlier question");
    assert.equal(merged[1].input_label, "Pick domain");
  });

  it("applies message.input_updated SSE events directly to loaded messages", () => {
    const open = baseMessage();
    const updated = applyInputEventToMessages([open], {
      seq: 12,
      type: "message.input_updated",
      agent_id: open.agent_id,
      task_id: null,
      payload: {
        message_id: open.id,
        needs_input: true,
        input_label: "Approve staging deploy",
        input_resolved_at: "2026-12-11T10:10:00Z",
        input_resolution: "dismissed",
      },
      created_at: "2026-12-11T10:10:00Z",
    });
    assert.ok(updated);
    assert.equal(updated[0].input_resolved_at, "2026-12-11T10:10:00Z");
    assert.equal(updated[0].input_resolution, "dismissed");
  });

  it("positions unloaded older anchors near the top and enforces minimum tick spacing", () => {
    const a1 = baseAnchor({ id: "a1", created_at: "2026-12-11T07:00:00Z" });
    const a2 = baseAnchor({ id: "a2", created_at: "2026-12-11T10:00:00Z" });
    const a3 = baseAnchor({ id: "a3", created_at: "2026-12-11T10:01:00Z" });
    const ticks = computeAnchorRailTicks(
      [a1, a2, a3],
      ["m0", "a2", "a3", "m3"],
      new Map([["a2", 500], ["a3", 505]]),
      1000,
    );
    assert.equal(ticks.length, 3);
    assert.equal(ticks[0].loaded, false);
    assert.equal(ticks[1].loaded, true);
    assert.equal(ticks[2].loaded, true);
    assert.ok(ticks[0].position < ticks[1].position);
    assert.ok(ticks[2].position - ticks[1].position >= 0.064);
  });

  it("resolves user tags, counts active tag buckets, and filters anchors cleanly", () => {
    const tags = [
      { id: "t1", owner_user_id: "u1", org_id: null, slug: "decision", label: "Decision", tone: "amber", position: 0, created_at: "2026-12-11T00:00:00Z" },
      { id: "t2", owner_user_id: "u1", org_id: null, slug: "draft", label: "Draft review", tone: "blue", position: 1, created_at: "2026-12-11T00:00:00Z" },
      { id: "t3", owner_user_id: "u1", org_id: null, slug: "reply", label: "Reply", tone: "green", position: 2, created_at: "2026-12-11T00:00:00Z" },
    ];
    assert.deepEqual(resolveInputTag("draft", tags), { slug: "draft", label: "Draft review", tone: "blue" });
    assert.deepEqual(resolveInputTag("custom-tag", tags), { slug: "custom-tag", label: "Custom Tag", tone: "ink" });
    assert.equal(resolveInputTag(null, tags), null);

    const list = [
      baseAnchor({ id: "a1", input_tag: "decision" }),
      baseAnchor({ id: "a2", input_tag: "draft" }),
      baseAnchor({ id: "a3", input_tag: "draft" }),
      baseAnchor({ id: "a4", input_tag: null }),
    ];
    const groups = anchorTagGroups(list, tags);
    assert.deepEqual(
      groups.map((g) => [g.tag.slug, g.tag.label, g.count]),
      [
        ["decision", "Decision", 1],
        ["draft", "Draft review", 2],
      ],
    );
    assert.deepEqual(filterAnchorsByTag(list, null).map((a) => a.id), ["a1", "a2", "a3", "a4"]);
    assert.deepEqual(filterAnchorsByTag(list, "draft").map((a) => a.id), ["a2", "a3"]);
  });

  it("cycles prev and next anchors with wrap-around and formats relative timestamps", () => {
    const anchors = [baseAnchor({ id: "a1" }), baseAnchor({ id: "a2" }), baseAnchor({ id: "a3" })];
    assert.equal(cycleAnchor(anchors, null, "next")?.id, "a1");
    assert.equal(cycleAnchor(anchors, null, "prev")?.id, "a3");
    assert.equal(cycleAnchor(anchors, "a1", "prev")?.id, "a3");
    assert.equal(cycleAnchor(anchors, "a3", "next")?.id, "a1");
    assert.equal(anchorRelativeTime("2026-12-11T10:00:00Z", Date.parse("2026-12-11T10:05:00Z")), "5m ago");
  });

  it("caps minimap ticks at MAX_RAIL_TICKS while keeping oldest, newest, and active anchor in order", () => {
    const many = Array.from({ length: 60 }, (_, idx) =>
      baseAnchor({
        id: `a${String(idx).padStart(2, "0")}`,
        created_at: `2026-12-11T10:${String(idx).padStart(2, "0")}:00Z`,
      }),
    );
    const sampled = sampleAnchorRailTicks(many, MAX_RAIL_TICKS, "a37");
    assert.equal(sampled.length, MAX_RAIL_TICKS);
    assert.equal(sampled[0].id, "a00");
    assert.equal(sampled[sampled.length - 1].id, "a59");
    assert.ok(sampled.some((a) => a.id === "a37"));
    for (let i = 1; i < sampled.length; i += 1) {
      assert.ok(sampled[i - 1].id < sampled[i].id);
    }
    const ticks = computeAnchorRailTicks(many, many.map((a) => a.id), undefined, undefined, MAX_RAIL_TICKS, "a37");
    assert.equal(ticks.length, MAX_RAIL_TICKS);
    assert.ok(ticks.some((t) => t.anchor.id === "a37"));
  });

  it("formats Dismiss all labels for all vs tag-scoped views and trims recent messages", () => {
    const tags = [
      { id: "t1", owner_user_id: "u1", org_id: null, slug: "draft", label: "Draft review", tone: "blue", position: 0, created_at: "2026-12-11T00:00:00Z" },
    ];
    assert.equal(dismissAllLabel(null, tags), "Dismiss all");
    assert.equal(dismissAllLabel("draft", tags), "Dismiss all Draft review");
    assert.equal(dismissAllLabel("custom-tag", tags), "Dismiss all Custom Tag");

    const short = Array.from({ length: 10 }, (_, i) => baseMessage({ id: `m${i}` }));
    assert.equal(trimRecentMessages(short, RECENT_MESSAGE_LIMIT), short);
    const long = Array.from({ length: RECENT_MESSAGE_LIMIT + 45 }, (_, i) => baseMessage({ id: `m${i}` }));
    const trimmed = trimRecentMessages(long, RECENT_MESSAGE_LIMIT);
    assert.equal(trimmed.length, RECENT_MESSAGE_LIMIT);
    assert.equal(trimmed[0].id, "m45");
    assert.equal(trimmed[trimmed.length - 1].id, `m${RECENT_MESSAGE_LIMIT + 44}`);
  });

  it("applies messages.input_cleared SSE events and local bulk-clear details cleanly", () => {
    const m1 = baseMessage({ id: "m1", input_tag: "decision" });
    const m2 = baseMessage({ id: "m2", input_tag: "draft" });
    const m3 = baseMessage({ id: "m3", agent_id: "other-agent", input_tag: "decision" });

    const fromSse = applyInputEventToMessages([m1, m2, m3], {
      seq: 20,
      type: "messages.input_cleared",
      agent_id: m1.agent_id,
      task_id: null,
      payload: {
        message_ids: ["m1"],
        input_resolved_at: "2026-12-12T00:00:00Z",
        input_resolution: "dismissed",
      },
      created_at: "2026-12-12T00:00:00Z",
    });
    assert.ok(fromSse);
    assert.equal(fromSse[0].input_resolution, "dismissed");
    assert.equal(fromSse[1].input_resolved_at, null);

    const byTag = applyInputsClearedToMessages([m1, m2, m3], { agentId: m1.agent_id, tag: "draft" }, "2026-12-12T00:01:00Z");
    assert.ok(byTag);
    assert.equal(byTag[0].input_resolved_at, null);
    assert.equal(byTag[1].input_resolution, "dismissed");
    assert.equal(byTag[2].input_resolved_at, null);

    const all = applyInputsClearedToMessages([m1, m2, m3], { all: true }, "2026-12-12T00:02:00Z");
    assert.ok(all);
    assert.ok(all.every((m) => m.input_resolution === "dismissed" && m.input_resolved_at === "2026-12-12T00:02:00Z"));
  });

  it("compares anchor rail ticks stably and keeps DOM measurements out of ChatAnchorMinimap render", () => {
    const a1 = baseAnchor({ id: "a1", created_at: "2026-12-11T09:00:00Z" });
    const a2 = baseAnchor({ id: "a2", created_at: "2026-12-11T10:00:00Z" });
    const ticks = computeAnchorRailTicks([a1, a2], ["a1", "a2"], new Map([["a1", 200], ["a2", 800]]), 1000);
    const nearEqual = ticks.map((t) => ({ ...t, position: t.position + 0.0001 }));
    const shifted = ticks.map((t, i) => (i === 1 ? { ...t, position: t.position + 0.05 } : t));
    assert.equal(sameAnchorRailTicks(ticks, nearEqual), true);
    assert.equal(sameAnchorRailTicks(ticks, shifted), false);
    assert.equal(sameAnchorRailTicks(ticks, ticks.slice(0, 1)), false);

    const minimapPath = join(dirname(fileURLToPath(import.meta.url)), "..", "components", "world", "chat-input-anchors.tsx");
    const src = readFileSync(minimapPath, "utf8");
    const minimapStart = src.indexOf("export const ChatAnchorMinimap");
    assert.ok(minimapStart !== -1);
    const minimapSrc = src.slice(minimapStart);
    const measureEffectStart = minimapSrc.indexOf("const runMeasure = () =>");
    assert.ok(measureEffectStart !== -1);
    const beforeMeasureEffect = minimapSrc.slice(0, measureEffectStart);
    assert.doesNotMatch(beforeMeasureEffect, /getBoundingClientRect|scrollHeight|querySelector/);
    assert.match(minimapSrc, /requestAnimationFrame\(runMeasure\)/);
    assert.match(minimapSrc, /ResizeObserver/);
  });

  it("identifies anchors older than 7 days while keeping fresh items intact", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const stale = baseAnchor({ id: "stale", created_at: "2026-12-07T11:00:00Z" });
    const fresh = baseAnchor({ id: "fresh", created_at: "2026-12-14T11:00:00Z" });
    const result = staleAnchorsOlderThan([stale, fresh], undefined, now);
    assert.deepEqual(result.map((a) => a.id), ["stale"]);
  });

  it("patches notifications and channel unreads immediately on notifications.sync and message.input_updated", () => {
    const notes = {
      items: [
        { id: 1, seq: 10, kind: "message", agent_id: "a1", created_at: "2026-12-15T10:00:00Z", cleared_at: null },
        { id: 2, seq: 11, kind: "ask", agent_id: "a1", created_at: "2026-12-15T10:01:00Z", cleared_at: null },
        { id: 3, seq: 12, kind: "mention", agent_id: null, created_at: "2026-12-15T10:02:00Z", cleared_at: null },
      ],
      events: [
        { seq: 10, type: "message.created", agent_id: "a1", task_id: null, payload: { message_id: "m1" }, created_at: "2026-12-15T10:00:00Z" },
        { seq: 11, type: "attention.requested", agent_id: "a1", task_id: null, payload: { message_id: "m2" }, created_at: "2026-12-15T10:01:00Z" },
        { seq: 12, type: "channel.message", agent_id: null, task_id: null, payload: { channel_id: "c1" }, created_at: "2026-12-15T10:02:00Z" },
      ],
      unread_seqs: [10, 11, 12],
      unread: 3,
      by_agent: { a1: 2 },
    };

    const agentSync = applyNotificationsSync(
      notes,
      {
        seq: 13,
        type: "notifications.sync",
        agent_id: "a1",
        task_id: null,
        payload: { owner_user_id: "u1", scope: "agent", scope_id: "a1", up_to_seq: 11, cleared_ids: [1] },
        created_at: "2026-12-15T10:03:00Z",
      },
      "u1",
    );
    assert.equal(agentSync.changed, true);
    assert.deepEqual(agentSync.next.items.map((i) => i.id), [2, 3]);
    assert.deepEqual(agentSync.next.by_agent, { a1: 1 });

    const autoResolved = applyInputResolvedToNotifications(agentSync.next, {
      seq: 14,
      type: "message.input_updated",
      agent_id: "a1",
      task_id: null,
      payload: { message_id: "m2", input_resolved_at: "2026-12-15T10:04:00Z", input_resolution: "auto_resolved" },
      created_at: "2026-12-15T10:04:00Z",
    });
    assert.deepEqual(autoResolved.items.map((i) => i.id), [3]);
    assert.deepEqual(autoResolved.by_agent, {});

    const channels = [
      { id: "c1", name: "launch", topic: "", kind: "channel", unread: 4, member: true, members: 2, agents: 1 },
      { id: "c2", name: "ops", topic: "", kind: "channel", unread: 2, member: true, members: 2, agents: 1 },
    ];
    const patchedChannels = applyNotificationsSyncToChannels(
      channels,
      {
        seq: 15,
        type: "notifications.sync",
        agent_id: null,
        task_id: null,
        payload: { owner_user_id: "u1", scope: "channel", scope_id: "c1", cleared_ids: [3] },
        created_at: "2026-12-15T10:05:00Z",
      },
      "u1",
    );
    assert.ok(patchedChannels);
    assert.equal(patchedChannels[0].unread, 0);
    assert.equal(patchedChannels[1].unread, 2);
  });

  it("unifies Chat unread counts across active agents and channels and dedupes Home Needs you by message_id", () => {
    const notes = {
      items: [
        { id: 1, seq: 20, kind: "ask", agent_id: "a1", created_at: "2026-12-15T10:00:00Z", cleared_at: null },
        { id: 2, seq: 21, kind: "message", agent_id: "a1", created_at: "2026-12-15T10:00:01Z", cleared_at: null },
        { id: 3, seq: 22, kind: "message", agent_id: "a1", created_at: "2026-12-15T10:01:00Z", cleared_at: null },
      ],
      events: [
        { seq: 20, type: "attention.requested", agent_id: "a1", task_id: null, payload: { message_id: "dup-msg" }, created_at: "2026-12-15T10:00:00Z" },
        { seq: 21, type: "message.created", agent_id: "a1", task_id: null, payload: { message_id: "dup-msg" }, created_at: "2026-12-15T10:00:01Z" },
        { seq: 22, type: "message.created", agent_id: "a1", task_id: null, payload: { message_id: "distinct-msg" }, created_at: "2026-12-15T10:01:00Z" },
      ],
      unread_seqs: [20, 21, 22],
      unread: 3,
      by_agent: { a1: 2, archived: 5 },
    };
    const agents = [
      { id: "a1", archived_at: null },
      { id: "archived", archived_at: "2026-12-10T00:00:00Z" },
    ];
    assert.deepEqual(unifiedChatUnread(notes, 3, agents), { agentUnread: 2, channelUnread: 3, total: 5 });

    const deduped = dedupeHomeNeeds(
      [baseAnchor({ id: "dup-msg" }), baseAnchor({ id: "dup-msg" })],
      notes,
      new Set(),
      new Set(),
    );
    assert.deepEqual(deduped.openInputAnchors.map((a) => a.id), ["dup-msg"]);
    assert.deepEqual(deduped.asks.map((e) => e.payload.message_id), ["distinct-msg"]);
  });

  it("throttles presence emissions to at most once per 15s and silently ignores send failures", () => {
    let clock = 100_000;
    const sent = [];
    let scheduled = null;
    const emitter = createPresenceEmitter({
      now: () => clock,
      minIntervalMs: PRESENCE_THROTTLE_MS,
      setTimer: (fn, ms) => {
        scheduled = { fn, ms };
        return 1;
      },
      clearTimer: () => {
        scheduled = null;
      },
      send: (payload) => {
        sent.push(payload);
        return Promise.reject(new Error("404 before PR 3"));
      },
    });

    emitter.emit(buildPresencePayload("web", true, "agent", "a1"));
    clock += 2_000;
    emitter.emit(buildPresencePayload("web", true, "channel", "c1"));
    clock += 3_000;
    emitter.emit(buildPresencePayload("web", false, "channel", "c1"));
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], { surface: "web", focused: true, scope_kind: "agent", scope_id: "a1" });
    assert.ok(scheduled);
    assert.equal(scheduled.ms, 13_000);

    clock += 10_000;
    scheduled.fn();
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1], { surface: "web", focused: false, scope_kind: "channel", scope_id: "c1" });
    emitter.dispose();
  });
});
