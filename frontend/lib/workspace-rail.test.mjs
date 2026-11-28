import { test } from "node:test";
import assert from "node:assert/strict";
import { boardConversation, decidedItems, roomReadOnly } from "./workspace-rail.ts";

const Q = "aaaaaaaa-0000-4000-8000-000000000001";
const C = "cccccccc-0000-4000-8000-000000000002";

test("a board talks in its quest room, else its room or channel, and asks for a room when it has none", () => {
  assert.deepEqual(boardConversation({ task_id: Q, channel_id: C }), { kind: "quest", taskId: Q });
  assert.deepEqual(boardConversation({ task_id: null, channel_id: C }), { kind: "channel", channelId: C });
  assert.deepEqual(boardConversation({ task_id: "", channel_id: "  " }), { kind: "main" });
  assert.deepEqual(boardConversation(null), { kind: "main" });
});

test("view members read the room", () => {
  assert.equal(roomReadOnly({ member_role: "view" }), true);
  assert.equal(roomReadOnly({ member_role: "edit" }), false);
  assert.equal(roomReadOnly(null), false);
});

test("locked items are the board's decisions", () => {
  const items = [
    { id: "a", kind: "note", x: 0, y: 0, w: 1, h: 1, text: "Go with Opus", locked: true },
    { id: "b", kind: "sticky", x: 0, y: 0, w: 1, h: 1, text: "maybe" },
    { id: "c", kind: "image", x: 0, y: 0, w: 1, h: 1, caption: "Hero shot", locked: true },
  ];
  const describe = (item) => ({ kind: item.kind, label: item.caption || item.text || "" });
  assert.deepEqual(decidedItems(items, describe).map((d) => [d.id, d.kind, d.label]), [["a", "note", "Go with Opus"], ["c", "image", "Hero shot"]]);
  assert.deepEqual(decidedItems(null, describe), []);
  assert.equal(decidedItems(items, describe, 1).length, 1);
});
