import { test } from "node:test";
import assert from "node:assert/strict";
import { homeComposerLayout } from "./home-composer.ts";

test("clears explicit height while collapsed or animating from zero width", () => {
  assert.deepEqual(homeComposerLayout({ fieldWidth: 0, scrollHeight: 800, boxHeight: 820, viewportHeight: 900 }), {
    height: null,
    maxHeight: null,
    short: false,
  });
  assert.deepEqual(homeComposerLayout({ fieldWidth: 40, scrollHeight: 420, boxHeight: 400, viewportHeight: 900 }), {
    height: null,
    maxHeight: null,
    short: true,
  });
});

test("sizes empty and multi-line prompts against the pane height across orientations", () => {
  assert.deepEqual(homeComposerLayout({ fieldWidth: 320, scrollHeight: 64, boxHeight: 820, viewportHeight: 900 }), {
    height: 64,
    maxHeight: 262,
    short: false,
  });
  assert.deepEqual(homeComposerLayout({ fieldWidth: 680, scrollHeight: 240, boxHeight: 320, viewportHeight: 900 }), {
    height: 102,
    maxHeight: 102,
    short: true,
  });
  assert.deepEqual(homeComposerLayout({ fieldWidth: 500, scrollHeight: 240, boxHeight: 180, viewportHeight: 390 }), {
    height: 72,
    maxHeight: 72,
    short: true,
  });
});
