import assert from "node:assert/strict";
import test from "node:test";
import { shouldAutoFocusComposer } from "./focus-guard.ts";

const base = {
  isConnected: true,
  hasRects: true,
  targetContainsActive: false,
  isBodyOrCanvas: false,
  sameCompanionPane: false,
  differentCompanionPane: false,
  inOverlay: false,
  inFormControl: false,
};

test("never auto-focuses hidden or detached composers", () => {
  assert.equal(shouldAutoFocusComposer({ ...base, isConnected: false, isBodyOrCanvas: true }), false);
  assert.equal(shouldAutoFocusComposer({ ...base, hasRects: false, isBodyOrCanvas: true }), false);
});

test("never steals focus from another split pane", () => {
  assert.equal(shouldAutoFocusComposer({ ...base, differentCompanionPane: true, inFormControl: true }), false);
  assert.equal(shouldAutoFocusComposer({ ...base, differentCompanionPane: true, inFormControl: false }), false);
});

test("never steals focus from an open palette, menu, modal or external input", () => {
  assert.equal(shouldAutoFocusComposer({ ...base, inOverlay: true }), false);
  assert.equal(shouldAutoFocusComposer({ ...base, inFormControl: true }), false);
});

test("allows auto-focus from body, canvas, or non-input tab chrome in the active pane", () => {
  assert.equal(shouldAutoFocusComposer({ ...base, isBodyOrCanvas: true }), true);
  assert.equal(shouldAutoFocusComposer({ ...base, sameCompanionPane: true }), true);
  assert.equal(shouldAutoFocusComposer({ ...base, targetContainsActive: true }), true);
});
