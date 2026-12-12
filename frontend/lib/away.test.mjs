import { test } from "node:test";
import assert from "node:assert/strict";
import { AWAY_AFTER_MS, awayFor, awaySince, awayWorthShowing, questLine, routineLine, shortTodoAction, suggestedTodos } from "./away.ts";

test("the summary waits for a real gap", () => {
  const now = 1_000_000_000_000;
  assert.equal(awaySince(null, now), null);
  assert.equal(awaySince(now - AWAY_AFTER_MS + 1, now), null);
  assert.equal(awaySince(now - AWAY_AFTER_MS, now), now - AWAY_AFTER_MS);
  assert.equal(awaySince(now + 5, now), null);
});

test("an empty night shows nothing, anything that happened shows the card", () => {
  const empty = { since: null, quests: [], routines: [], reports: [], messages: [] };
  assert.equal(awayWorthShowing(empty, []), false);
  assert.equal(awayWorthShowing({ ...empty, routines: [{ agent_id: "a", name: "Standup", runs: 1, heartbeat: false }] }, []), true);
  assert.equal(awayWorthShowing(empty, [{ id: "t", text: "Reply to Ana", action: "Send the draft" }]), true);
});

test("lines read plainly", () => {
  assert.equal(questLine("done"), "finished");
  assert.equal(questLine("failed"), "needs a look");
  assert.equal(routineLine({ agent_id: "a", name: "Evening standup", runs: 2, heartbeat: false }, "Wren"), "Evening standup ran 2 times (Wren)");
  assert.equal(routineLine({ agent_id: "a", name: "Heartbeat", runs: 1, heartbeat: true }, "Wren"), "Wren checked in once");
  assert.equal(awayFor(8 * 3_600_000), "8 hours");
  assert.equal(awayFor(50 * 3_600_000), "2 days");
});

test("only open, undecided to-dos with a suggestion are offered", () => {
  const picked = suggestedTodos([
    { id: "1", text: "Reply to Ana", status: "open", proposals: [{ label: "Send the draft" }] },
    { id: "2", text: "Done one", status: "done", proposals: [{ label: "x" }] },
    { id: "3", text: "No idea yet", status: "open", proposals: [] },
    { id: "4", text: "Decided", status: "open", proposals: [{ label: "y" }], decision: { index: 0 } },
  ]);
  assert.deepEqual(picked, [{ id: "1", text: "Reply to Ana", action: "Send the draft" }]);
});

test("long suggested action labels shorten cleanly for compact buttons", () => {
  assert.equal(shortTodoAction("Reply in #design"), "Reply");
  assert.equal(shortTodoAction("Send the draft"), "Send");
  assert.equal(shortTodoAction("Post update to #engineering"), "Post update");
  assert.equal(shortTodoAction("Approve"), "Approve");
  assert.equal(shortTodoAction("Send email"), "Send email");
});
