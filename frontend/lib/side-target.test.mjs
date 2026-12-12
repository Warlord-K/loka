import { test } from "node:test";
import assert from "node:assert/strict";
import { channelSide, dmPeerId, formatDmTitle, reachableSideChannels, resolveQuoteTarget, sideQuoteTarget, sideTarget } from "./side-target.ts";
import { EMPTY_COMPANION, makeTab, makeViewTab, openBeside, openTab } from "./companion.ts";

test("a side target is an agent id or a channel", () => {
  assert.deepEqual(sideTarget("a1"), { kind: "agent", id: "a1" });
  assert.deepEqual(sideTarget(channelSide("c1")), { kind: "channel", id: "c1" });
  assert.equal(sideTarget("channel:"), null);
  assert.equal(sideTarget(null), null);
});

test("quotes follow the side chat to a channel, else to the agent or the main agent", () => {
  assert.equal(sideQuoteTarget("channel:c1", "main"), "channel:c1");
  assert.equal(sideQuoteTarget("a1", "main"), "agent:a1");
  assert.equal(sideQuoteTarget(null, "main"), "agent:main");
  assert.equal(sideQuoteTarget(null, null), null);
});

test("the picker keeps full reachable records ordered by kind and label", () => {
  const direct = { id: "d", name: "dm-x", kind: "dm", member: false, peers: "Ana, Raj", unread: 2 };
  const zeta = { id: "z", name: "zeta", kind: "channel", member: true, topic: "Z work" };
  const team = { id: "t", name: "builders", kind: "team", member: true, unread: 3 };
  const alpha = { id: "a", name: "alpha", kind: "channel", member: true, topic: "A work" };
  const room = { id: "r", name: "roadmap", kind: "room", member: true, topic: "Planning" };
  const outside = { id: "o", name: "outside", kind: "channel", member: false, unread: 9 };
  const reachable = reachableSideChannels([direct, zeta, team, alpha, room, outside]);

  assert.deepEqual(reachable, [alpha, zeta, team, room, direct]);
  assert.equal(reachable.includes(outside), false);
});

test("direct messages show only the other person's name and avatar id", () => {
  const detail = {
    id: "dm-channel-1",
    kind: "dm",
    members: [
      { member_kind: "user", member_id: "u-ben", name: "ben" },
      { member_kind: "user", member_id: "u-ana", name: "Ana Lima" },
    ],
  };
  const summaryBen = { id: "dm-channel-1", peers: "Ana Lima", peer_id: "u-ana" };
  const summaryAna = { id: "dm-channel-1", peers: "ben", peer_id: "u-ben" };

  assert.equal(formatDmTitle(summaryBen, detail, "u-ben"), "Ana Lima");
  assert.equal(formatDmTitle(summaryAna, detail, "u-ana"), "ben");
  assert.equal(dmPeerId(summaryBen, detail, "u-ben"), "u-ana");
  assert.equal(dmPeerId(summaryAna, detail, "u-ana"), "u-ben");

  const people = [
    { id: "u-ben", name: "ben", email: "ben@example.com" },
    { id: "u-ana", name: "Ana Lima", email: "ana@example.com" },
  ];
  assert.equal(dmPeerId({ id: "dm-channel-1", peers: "Ana Lima" }, null, "u-ben", people), "u-ana");
  assert.equal(dmPeerId({ id: "dm-channel-1", peers: "ben" }, null, "u-ana", people), "u-ben");
});
const MAIN = "00000000-0000-4000-8000-000000000001";
const FORGE = "00000000-0000-4000-8000-000000000002";
const PRIYA = "00000000-0000-4000-8000-000000000003";
const REPORT = "00000000-0000-4000-8000-000000000004";
const CHANNEL = "00000000-0000-4000-8000-000000000005";

function baseState(overrides = {}) {
  return {
    companion: EMPTY_COMPANION,
    companionHost: true,
    lastChatTabKey: null,
    chatViewTarget: null,
    roomChannels: {},
    openDialogAgentId: null,
    chatOpenTarget: null,
    sideHost: false,
    wide: true,
    mainAgentId: MAIN,
    ...overrides,
  };
}

test("quoting from a page split beside a non-main agent targets that open agent without switching", () => {
  const agentTab = makeTab("agent", FORGE, "Forge");
  const pageTab = makeTab("report", REPORT, "Design Doc");
  let companion = openTab(EMPTY_COMPANION, agentTab, 1);
  companion = openBeside(companion, pageTab, "right", 1);
  const resolved = resolveQuoteTarget(baseState({ companion }));
  assert.deepEqual(resolved, { quoteTarget: `agent:${FORGE}`, open: { kind: "none", pane: 1 } });
});

test("quoting from a page with a non-main agent tab in the same pane targets that agent tab", () => {
  const agentTab = makeTab("agent", FORGE, "Forge");
  const pageTab = makeTab("report", REPORT, "Design Doc");
  let companion = openTab(EMPTY_COMPANION, agentTab, 1);
  companion = openTab(companion, pageTab, 1);
  const resolved = resolveQuoteTarget(baseState({ companion }));
  assert.deepEqual(resolved, {
    quoteTarget: `agent:${FORGE}`,
    open: { kind: "tab", tabKey: `agent:${FORGE}`, pane: 1, splitBeside: true },
  });
});

test("quoting prefers the most recently focused agent pane when multiple agent splits are open", () => {
  const mainTab = makeTab("agent", MAIN, "Main");
  const priyaTab = makeTab("agent", PRIYA, "Priya");
  const pageTab = makeTab("report", REPORT, "Notes");
  let companion = openTab(EMPTY_COMPANION, mainTab, 1);
  companion = openBeside(companion, priyaTab, "right", 1);
  companion = openBeside(companion, pageTab, "right", 2);
  const resolved = resolveQuoteTarget(baseState({ companion, lastChatTabKey: `agent:${PRIYA}` }));
  assert.deepEqual(resolved, { quoteTarget: `agent:${PRIYA}`, open: { kind: "none", pane: 2 } });
});

test("quoting targets an open channel or workspace room split beside a page", () => {
  const roomTab = makeTab("room", REPORT, "Board room");
  const pageTab = makeTab("report", REPORT, "Board");
  let companion = openTab(EMPTY_COMPANION, roomTab, 1);
  companion = openBeside(companion, pageTab, "right", 1);
  const resolved = resolveQuoteTarget(baseState({ companion, roomChannels: { [REPORT]: CHANNEL } }));
  assert.deepEqual(resolved, { quoteTarget: `channel:${CHANNEL}`, open: { kind: "none", pane: 1 } });
});

test("quoting targets the main agent when the main agent panel is open", () => {
  const mainTab = makeTab("agent", MAIN, "Main");
  const pageTab = makeTab("report", REPORT, "Spec");
  let companion = openTab(EMPTY_COMPANION, mainTab, 1);
  companion = openBeside(companion, pageTab, "right", 1);
  const resolved = resolveQuoteTarget(baseState({ companion }));
  assert.deepEqual(resolved, { quoteTarget: `agent:${MAIN}`, open: { kind: "none", pane: 1 } });
});

test("quoting targets an open standalone agent dialog without switching away", () => {
  const resolved = resolveQuoteTarget(baseState({ companionHost: false, openDialogAgentId: FORGE }));
  assert.deepEqual(resolved, { quoteTarget: `agent:${FORGE}`, open: { kind: "none" } });
});

test("quoting falls back to the main agent only when no agent or chat panel is open", () => {
  const pageTab = makeTab("report", REPORT, "Spec");
  const companion = openTab(EMPTY_COMPANION, pageTab, 1);
  assert.deepEqual(resolveQuoteTarget(baseState({ companion, wide: true })), {
    quoteTarget: `agent:${MAIN}`,
    open: { kind: "beside", sideTarget: MAIN },
  });
  assert.deepEqual(resolveQuoteTarget(baseState({ companion, wide: false })), {
    quoteTarget: `agent:${MAIN}`,
    open: { kind: "agent", agentId: MAIN },
  });
  assert.deepEqual(resolveQuoteTarget(baseState({ companionHost: false, sideHost: false, wide: true })), {
    quoteTarget: `agent:${MAIN}`,
    open: { kind: "agent", agentId: MAIN },
  });
  assert.equal(resolveQuoteTarget(baseState({ companion, mainAgentId: null })), null);
});

test("quoting targets the active chat view when Chat is open beside a page", () => {
  const chatTab = makeViewTab("chat", "Forge");
  const pageTab = makeTab("report", REPORT, "Spec");
  let companion = openTab(EMPTY_COMPANION, chatTab, 1);
  companion = openBeside(companion, pageTab, "right", 1);
  const resolved = resolveQuoteTarget(baseState({ companion, chatViewTarget: `agent:${FORGE}` }));
  assert.deepEqual(resolved, { quoteTarget: `agent:${FORGE}`, open: { kind: "none", pane: 1 } });
});
