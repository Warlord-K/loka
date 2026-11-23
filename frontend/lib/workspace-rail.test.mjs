import { test } from "node:test";
import assert from "node:assert/strict";
import { boardConversation, canAttachChannel, railTab, railTabLabel, railTabs, roomAudience, roomReadOnly, sharedConversation } from "./workspace-rail.ts";

const Q = "aaaaaaaa-0000-4000-8000-000000000001";
const C = "cccccccc-0000-4000-8000-000000000002";

test("a board shows its quest room first, then its channel, then the viewer's main chat", () => {
  assert.deepEqual(boardConversation({ task_id: Q, channel_id: C }), { kind: "quest", taskId: Q });
  assert.deepEqual(boardConversation({ task_id: null, channel_id: C }), { kind: "channel", channelId: C });
  assert.deepEqual(boardConversation({ task_id: "", channel_id: "  " }), { kind: "main" });
  assert.deepEqual(boardConversation({}), { kind: "main" });
  assert.deepEqual(boardConversation(null), { kind: "main" });
  assert.equal(sharedConversation({ kind: "quest", taskId: Q }), true);
  assert.equal(sharedConversation({ kind: "channel", channelId: C }), true);
  assert.equal(sharedConversation({ kind: "main" }), false);
});

test("quest boards get decisions and people, and the private chat is a tab only beside a shared room", () => {
  assert.deepEqual(railTabs({ kind: "quest", taskId: Q }, true), ["room", "decisions", "people", "chat"]);
  assert.deepEqual(railTabs({ kind: "quest", taskId: Q }, false), ["room", "decisions", "people"]);
  assert.deepEqual(railTabs({ kind: "channel", channelId: C }, true), ["room", "chat"]);
  assert.deepEqual(railTabs({ kind: "main" }, true), ["room"]);
});

test("a remembered tab is kept only while the board still has it", () => {
  const quest = railTabs({ kind: "quest", taskId: Q }, true);
  assert.equal(railTab("decisions", quest), "decisions");
  assert.equal(railTab("chat", quest), "chat");
  assert.equal(railTab("decisions", railTabs({ kind: "channel", channelId: C }, true)), "room");
  assert.equal(railTab("chat", railTabs({ kind: "main" }, true)), "room");
  assert.equal(railTab(null, quest), "room");
  assert.equal(railTab(undefined, []), "room");
});

test("view members read the room, and only owners and admins attach a channel", () => {
  assert.equal(roomReadOnly({ member_role: "view" }), true);
  assert.equal(roomReadOnly({ member_role: "edit" }), false);
  assert.equal(roomReadOnly({ access: "owner", member_role: null }), false);
  assert.equal(roomReadOnly(null), false);
  assert.equal(canAttachChannel({ can_manage: true }), true);
  assert.equal(canAttachChannel({ can_manage: false, member_role: "edit" }), false);
  assert.equal(canAttachChannel({}), false);
});

test("every conversation says who can see it, in plain words", () => {
  for (const text of [roomAudience({ kind: "quest", taskId: Q }), roomAudience({ kind: "channel", channelId: C }, "design"), roomAudience({ kind: "channel", channelId: C }), roomAudience({ kind: "main" })]) {
    assert.ok(text.length > 10);
    assert.ok(!text.includes("—"));
  }
  assert.match(roomAudience({ kind: "channel", channelId: C }, "design"), /#design/);
  assert.match(roomAudience({ kind: "main" }), /Only you/);
  assert.equal(railTabLabel("chat"), "My chat");
});
