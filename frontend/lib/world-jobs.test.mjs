import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeAgentJobs } from "./world-jobs.ts";

test("dedupeAgentJobs collapses running and queued runs for the same quest into one running entry", () => {
  const jobs = dedupeAgentJobs([
    {
      run_id: "r-queued",
      session_id: "s-1",
      task_id: "t-1",
      kind: "followup",
      title: "Fix queue",
      activity: null,
      status: "queued",
      started_at: "2026-12-10T10:01:00Z",
    },
    {
      run_id: "r-running",
      session_id: "s-1",
      task_id: "t-1",
      kind: "task",
      title: "Fix queue",
      activity: "Editing world.rs",
      status: "running",
      started_at: "2026-12-10T10:00:00Z",
    },
    {
      run_id: "r-queued-2",
      session_id: "s-1",
      task_id: "t-1",
      kind: "followup",
      title: "Fix queue",
      activity: null,
      status: "queued",
      started_at: "2026-12-10T10:02:00Z",
    },
  ]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].run_id, "r-running");
  assert.equal(jobs[0].status, "running");
  assert.equal(jobs[0].activity, "Editing world.rs");
  assert.equal(jobs[0].started_at, "2026-12-10T10:00:00Z");
  assert.equal(jobs[0].queued_runs, 2);
});

test("dedupeAgentJobs collapses duplicate queued runs for one waiting quest and keeps distinct quests separate", () => {
  const jobs = dedupeAgentJobs([
    {
      run_id: "q-1",
      session_id: "s-a",
      task_id: "t-a",
      kind: "followup",
      title: "Quest A",
      activity: null,
      status: "queued",
      started_at: "2026-12-10T10:02:00Z",
    },
    {
      run_id: "q-2",
      session_id: "s-a",
      task_id: "t-a",
      kind: "task",
      title: "Quest A",
      activity: null,
      status: "queued",
      waiting: "disk",
      started_at: "2026-12-10T10:01:00Z",
    },
    {
      run_id: "r-b",
      session_id: "s-b",
      task_id: "t-b",
      kind: "review",
      title: "Quest B",
      activity: "Checking diff",
      status: "running",
      started_at: "2026-12-10T10:03:00Z",
    },
  ]);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].task_id, "t-b");
  assert.equal(jobs[0].status, "running");
  assert.equal(jobs[1].task_id, "t-a");
  assert.equal(jobs[1].run_id, "q-2");
  assert.equal(jobs[1].kind, "task");
  assert.equal(jobs[1].waiting, "disk");
  assert.equal(jobs[1].queued_runs, 1);
});

test("dedupeAgentJobs falls back to session_id then run_id when task_id is null", () => {
  const jobs = dedupeAgentJobs([
    {
      run_id: "d-1",
      session_id: "s-direct",
      task_id: null,
      kind: "direct",
      title: "Folder work",
      activity: "Running tests",
      status: "running",
      started_at: "2026-12-10T10:00:00Z",
    },
    {
      run_id: "d-2",
      session_id: "s-direct",
      task_id: null,
      kind: "direct",
      title: "Folder work",
      activity: null,
      status: "queued",
      started_at: "2026-12-10T10:01:00Z",
    },
    {
      run_id: "x-1",
      session_id: null,
      task_id: null,
      kind: "task",
      title: null,
      activity: null,
      status: "queued",
      started_at: "2026-12-10T10:02:00Z",
    },
  ]);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].run_id, "d-1");
  assert.equal(jobs[0].queued_runs, 1);
  assert.equal(jobs[1].run_id, "x-1");
});
