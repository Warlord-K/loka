import { test } from "node:test";
import assert from "node:assert/strict";
import { fixedRefresh } from "./fixed-refresh.ts";

function clock() {
  let next = 0;
  const timers = new Map();
  return {
    schedule(run, delay) {
      const id = ++next;
      timers.set(id, { run, delay });
      return id;
    },
    cancel(id) {
      timers.delete(id);
    },
    fire() {
      const entry = timers.entries().next().value;
      assert.ok(entry);
      const [id, timer] = entry;
      timers.delete(id);
      timer.run();
      return timer.delay;
    },
    size() {
      return timers.size;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("bursty refreshes use a fixed window and one request with one latest follow-up", async () => {
  const time = clock();
  const releases = [];
  let active = 0;
  let peak = 0;
  let reads = 0;
  const refresh = fixedRefresh(
    () => new Promise((resolve) => {
      reads++;
      active++;
      peak = Math.max(peak, active);
      releases.push(() => {
        active--;
        resolve();
      });
    }),
    90,
    time.schedule,
    time.cancel,
  );

  for (let editor = 0; editor < 30; editor++) {
    for (let update = 0; update < 10; update++) refresh.request();
  }
  assert.equal(time.size(), 1);
  assert.equal(time.fire(), 90);
  await settle();
  assert.equal(reads, 1);

  for (let editor = 0; editor < 30; editor++) {
    for (let update = 0; update < 10; update++) refresh.request();
  }
  assert.equal(time.size(), 0);
  releases.shift()();
  await settle();
  assert.equal(time.size(), 1);
  time.fire();
  await settle();
  assert.equal(reads, 2);
  assert.equal(peak, 1);

  releases.shift()();
  await settle();
  assert.equal(active, 0);
  assert.equal(time.size(), 0);
});
