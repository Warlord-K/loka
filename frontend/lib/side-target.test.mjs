import { test } from "node:test";
import assert from "node:assert/strict";
import { channelSide, sideChannelOptions, sideQuoteTarget, sideTarget } from "./side-target.ts";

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

test("the picker lists joined channels, then teams, then direct messages by who is in them", () => {
  const options = sideChannelOptions([
    { id: "d", name: "dm-x", kind: "dm", member: false, peers: "Ana, Raj" },
    { id: "z", name: "zeta", kind: "channel", member: true },
    { id: "t", name: "builders", kind: "team", member: true },
    { id: "a", name: "alpha", kind: "channel", member: true },
    { id: "o", name: "outside", kind: "channel", member: false },
  ]);
  assert.deepEqual(
    options.map((o) => [o.value, o.label, o.hint]),
    [
      ["channel:a", "#alpha", undefined],
      ["channel:z", "#zeta", undefined],
      ["channel:t", "#builders", "team"],
      ["channel:d", "Ana, Raj", "direct"],
    ],
  );
});
