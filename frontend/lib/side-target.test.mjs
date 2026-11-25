import { test } from "node:test";
import assert from "node:assert/strict";
import { channelSide, reachableSideChannels, sideQuoteTarget, sideTarget } from "./side-target.ts";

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
