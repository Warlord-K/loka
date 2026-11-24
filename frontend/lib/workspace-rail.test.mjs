import { test } from "node:test";
import assert from "node:assert/strict";
import { boardConversation, chatPane, decidedItems, roomAudience, roomReadOnly } from "./workspace-rail.ts";

const Q = "aaaaaaaa-0000-4000-8000-000000000001";
const C = "cccccccc-0000-4000-8000-000000000002";

test("a board talks in its quest room, else its room or channel, and asks for a room when it has none", () => {
  assert.deepEqual(boardConversation({ task_id: Q, channel_id: C }), { kind: "quest", taskId: Q });
  assert.deepEqual(boardConversation({ task_id: null, channel_id: C }), { kind: "channel", channelId: C });
  assert.deepEqual(boardConversation({ task_id: "", channel_id: "  " }), { kind: "main" });
  assert.deepEqual(boardConversation(null), { kind: "main" });
});

test("the chat side opens on the room unless an agent chat was picked", () => {
  assert.equal(chatPane("chat"), "chat");
  for (const saved of ["room", "decisions", "people", null, undefined]) assert.equal(chatPane(saved), "room");
});

test("view members read the room", () => {
  assert.equal(roomReadOnly({ member_role: "view" }), true);
  assert.equal(roomReadOnly({ member_role: "edit" }), false);
  assert.equal(roomReadOnly(null), false);
});

test("every room says who sees it, in plain words", () => {
  const texts = [
    roomAudience({ kind: "quest", taskId: Q }),
    roomAudience({ kind: "channel", channelId: C }, { name: "launch", kind: "room" }),
    roomAudience({ kind: "channel", channelId: C }, { name: "design", kind: "channel" }),
    roomAudience({ kind: "channel", channelId: C }),
    roomAudience({ kind: "main" }),
  ];
  for (const text of texts) {
    assert.ok(text.length > 10);
    assert.ok(!text.includes("—"));
  }
  assert.match(texts[1], /this board/);
  assert.match(texts[2], /#design/);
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
