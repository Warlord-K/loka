import { test } from "node:test";
import assert from "node:assert/strict";
import { collectRunEventPages, RUN_EVENT_PAGE } from "./run-event-pages.ts";

const rows = (from, count) => Array.from({ length: count }, (_, index) => ({ id: from + index, body: String(from + index) }));

test("live run events keep the existing single page behavior", async () => {
  const calls = [];
  const result = await collectRunEventPages(async (after) => {
    calls.push(after);
    return rows(1, RUN_EVENT_PAGE);
  }, undefined, false);
  assert.equal(result.length, RUN_EVENT_PAGE);
  assert.deepEqual(calls, [undefined]);
});

test("finished run events continue after a full page and stop on a short page", async () => {
  const calls = [];
  const result = await collectRunEventPages(async (after) => {
    calls.push(after);
    return after === undefined ? rows(1, RUN_EVENT_PAGE) : rows(RUN_EVENT_PAGE + 1, 3);
  }, undefined, true);
  assert.equal(result.length, RUN_EVENT_PAGE + 3);
  assert.deepEqual(result.slice(-3).map((row) => row.id), [2001, 2002, 2003]);
  assert.deepEqual(calls, [undefined, RUN_EVENT_PAGE]);
});

test("empty and short finished pages need no follow-up", async () => {
  let emptyCalls = 0;
  let shortCalls = 0;
  assert.deepEqual(await collectRunEventPages(async () => { emptyCalls++; return []; }, undefined, true), []);
  assert.deepEqual((await collectRunEventPages(async () => { shortCalls++; return rows(8, 2); }, 7, true)).map((row) => row.id), [8, 9]);
  assert.equal(emptyCalls, 1);
  assert.equal(shortCalls, 1);
});

test("malformed or stalled cursors cannot loop or disorder results", async () => {
  const calls = [];
  const first = rows(2, RUN_EVENT_PAGE).reverse();
  first[0] = { id: Number.NaN, body: "bad" };
  const result = await collectRunEventPages(async (after) => {
    calls.push(after);
    return calls.length === 1 ? first : Array.from({ length: RUN_EVENT_PAGE }, () => ({ id: after, body: "repeat" }));
  }, 1, true);
  assert.equal(calls.length, 2);
  assert.ok(result.every((row, index) => index === 0 || result[index - 1].id < row.id));
  assert.equal(result[0].id, 2);
  assert.equal(result.at(-1).id, RUN_EVENT_PAGE);
});
