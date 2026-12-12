import { test } from "node:test";
import assert from "node:assert/strict";
import { computeActivityLanes, phaseForActivity } from "./activity-log.ts";

test("phaseForActivity classifies tools into Plan, Explore, Build, and Verify", () => {
  assert.equal(phaseForActivity("plan"), "Plan");
  assert.equal(phaseForActivity("read", "foo.ts"), "Explore");
  assert.equal(phaseForActivity("search", "grep"), "Explore");
  assert.equal(phaseForActivity("edit", "foo.ts"), "Build");
  assert.equal(phaseForActivity("command", "git status"), "Build");
  assert.equal(phaseForActivity("command", "npm test"), "Verify");
  assert.equal(phaseForActivity("command", "cargo clippy --workspace"), "Verify");
});

test("computeActivityLanes tracks continuous spine and helper fork/branch/merge shapes", () => {
  const items = [
    { kind: "read", preview: "a.ts" },
    { kind: "helper", preview: "audit rules" },
    { kind: "helper", preview: "check css" },
    { kind: "edit", preview: "b.ts" },
    { kind: "command", preview: "npm test" },
  ];
  const { hasHelperLane, rows } = computeActivityLanes(
    items,
    (x) => x.kind,
    (x) => x.preview,
  );

  assert.equal(hasHelperLane, true);
  assert.equal(rows.length, 5);
  assert.equal(rows[0].hasPrev, false);
  assert.equal(rows[0].hasNext, true);
  assert.equal(rows[0].phase, "Explore");
  assert.equal(rows[0].showPhase, true);

  assert.equal(rows[1].lane, 1);
  assert.equal(rows[1].shape, "fork");
  assert.equal(rows[2].lane, 1);
  assert.equal(rows[2].shape, "merge");
  assert.equal(rows[3].lane, 0);
  assert.equal(rows[3].shape, "main");
  assert.equal(rows[4].phase, "Verify");
  assert.equal(rows[4].showPhase, true);
  assert.equal(rows[4].hasNext, false);
});

test("single helper step uses fork-merge shape", () => {
  const { hasHelperLane, rows } = computeActivityLanes(
    [
      { kind: "read", preview: "a.ts" },
      { kind: "helper", preview: "single subagent" },
      { kind: "edit", preview: "a.ts" },
    ],
    (x) => x.kind,
    (x) => x.preview,
  );
  assert.equal(hasHelperLane, true);
  assert.equal(rows[1].shape, "fork-merge");
});
