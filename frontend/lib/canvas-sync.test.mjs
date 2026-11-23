import { test } from "node:test";
import assert from "node:assert/strict";
import { canvasVersion, heardCanvas, isNewer, releasedCanvas, savedCanvas } from "./canvas-sync.ts";

const T1 = "2026-11-30T12:00:00.1Z";
const T2 = "2026-11-30T12:00:00.123456Z";
const T3 = "2026-11-30T12:00:01Z";
const T4 = "2026-11-30T12:00:02+00:00";

test("versions compare by time, down to microseconds and across zone spellings", () => {
  assert.ok(canvasVersion(T2) > canvasVersion(T1));
  assert.ok(isNewer(T3, T2));
  assert.ok(!isNewer(T1, T1));
  assert.ok(isNewer("2026-11-30T13:00:00+01:00", "2026-11-30T11:59:59Z"));
  assert.ok(isNewer(T1, null));
});

test("a remote change applies at once when nothing is in flight", () => {
  const step = heardCanvas({ known: T1, pending: 0, held: null }, T2, "remote", false);
  assert.equal(step.apply, "remote");
  assert.equal(step.sync.known, T2);
});

test("an older or repeated refetch never snaps the board back", () => {
  assert.equal(heardCanvas({ known: T2, pending: 0, held: null }, T1, "old", false).apply, null);
  assert.equal(heardCanvas({ known: T2, pending: 0, held: null }, T2, "same", false).apply, null);
});

test("remote changes wait while a drag or a save is in flight, then the newest wins", () => {
  let sync = { known: T1, pending: 0, held: null };
  let step = heardCanvas(sync, T2, "remote", true);
  assert.equal(step.apply, null);
  sync = { ...step.sync, pending: 1 };
  step = savedCanvas(sync, { at: T3, canvas: "mine" }, false);
  assert.equal(step.apply, "mine");
  assert.equal(step.sync.held, null);
  assert.equal(step.sync.pending, 0);

  sync = { known: T1, pending: 1, held: null };
  step = heardCanvas(sync, T4, "later remote", false);
  assert.equal(step.apply, null);
  step = savedCanvas(step.sync, { at: T3, canvas: "mine" }, false);
  assert.equal(step.apply, "later remote");
  assert.equal(step.sync.known, T4);
});

test("an earlier save does not land while a later one is still in flight", () => {
  const step = savedCanvas({ known: T1, pending: 2, held: null }, { at: T2, canvas: "first" }, false);
  assert.equal(step.apply, null);
  assert.equal(step.sync.pending, 1);
  const last = savedCanvas(step.sync, { at: T3, canvas: "second" }, false);
  assert.equal(last.apply, "second");
});

test("a drag that moved nothing releases what arrived during it", () => {
  const held = heardCanvas({ known: T1, pending: 0, held: null }, T2, "remote", true);
  assert.equal(releasedCanvas(held.sync, false).apply, "remote");
  assert.equal(releasedCanvas({ known: T1, pending: 0, held: null }, false).apply, null);
});

test("a failed save keeps what is newest", () => {
  const step = savedCanvas({ known: T1, pending: 1, held: { at: T2, canvas: "remote" } }, null, false);
  assert.equal(step.apply, "remote");
  assert.equal(savedCanvas({ known: T1, pending: 1, held: null }, null, false).apply, null);
});
