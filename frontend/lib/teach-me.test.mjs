import { test } from "node:test";
import assert from "node:assert/strict";
import { TEACH_ME_FLOWS, teachMeItems } from "./teach-me.ts";

test("teachMeItems hides when dismissed or all capabilities are tried", () => {
  assert.deepEqual(teachMeItems(null), []);
  assert.deepEqual(
    teachMeItems({ tried: ["quest", "rules"], untried: ["schedules", "pages"], teach_me_dismissed: true, offers_seen: [] }),
    [],
  );
  assert.deepEqual(
    teachMeItems({ tried: ["quest", "rules", "schedules", "pages", "tools"], untried: [], teach_me_dismissed: false, offers_seen: [] }),
    [],
  );
});

test("teachMeItems picks up to four untried flows in catalog order with plain copy", () => {
  const picked = teachMeItems({
    tried: ["quest"],
    untried: ["tools", "rules", "schedules", "pages"],
    teach_me_dismissed: false,
    offers_seen: [],
  });
  assert.deepEqual(
    picked.map((item) => item.key),
    ["rules", "schedules", "pages", "tools"],
  );
  for (const flow of TEACH_ME_FLOWS) {
    assert.ok(!flow.title.includes("\u2014"));
    assert.ok(!flow.line.includes("\u2014"));
    assert.ok(!flow.prompt.includes("\u2014"));
  }
});
