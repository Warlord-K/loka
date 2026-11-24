import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSpeedscopeProfile } from "./profile-data.ts";

function profile(overrides = {}) {
  return {
    $schema: "https://www.speedscope.app/file-format-schema.json",
    shared: {
      frames: [
        { name: "main()" },
        { name: "render <script>alert('no')</script>" },
        { name: "parse & commit" },
      ],
    },
    profiles: [
      {
        type: "sampled",
        name: "CPU sample",
        unit: "microseconds",
        startValue: 0,
        endValue: 10,
        samples: [[0, 1], [0, 2], [0, 1]],
        weights: [5, 3, 2],
        ...overrides,
      },
    ],
  };
}

test("sampled Speedscope stacks retain measured weights and frame names", () => {
  const parsed = parseSpeedscopeProfile(profile());
  assert.equal(parsed.name, "CPU sample");
  assert.equal(parsed.unit, "microseconds");
  assert.equal(parsed.sampleCount, 3);
  assert.equal(parsed.total, 10);
  assert.equal(parsed.root.children[0].name, "main()");
  assert.deepEqual(parsed.root.children[0].children.map((node) => [node.name, node.value]), [
    ["render <script>alert('no')</script>", 7],
    ["parse & commit", 3],
  ]);
  assert.deepEqual(parsed.functions.map((item) => [item.name, item.self]), [
    ["render <script>alert('no')</script>", 7],
    ["parse & commit", 3],
  ]);
});

test("evented and malformed sampled profiles are refused", () => {
  const evented = profile();
  evented.profiles[0].type = "evented";
  assert.throws(() => parseSpeedscopeProfile(evented), /not a supported sampled Speedscope profile/);
  assert.throws(() => parseSpeedscopeProfile(profile({ weights: [1] })), /not a supported sampled Speedscope profile/);
  assert.throws(() => parseSpeedscopeProfile(profile({ samples: [[99]], weights: [1] })), /not a supported sampled Speedscope profile/);
  assert.throws(() => parseSpeedscopeProfile(profile({ weights: [5, Number.POSITIVE_INFINITY, 2] })), /not a supported sampled Speedscope profile/);
});

test("an empty sampled stack remains a measured profile with no function rows", () => {
  const parsed = parseSpeedscopeProfile(profile({ samples: [[]], weights: [12] }));
  assert.equal(parsed.total, 12);
  assert.equal(parsed.root.self, 12);
  assert.deepEqual(parsed.functions, []);
});
