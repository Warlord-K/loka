import { test } from "node:test";
import assert from "node:assert/strict";
import { avatarCropRect, AVATAR_BACKDROPS, FIRST_PARTY_AVATARS, MAX_AVATAR_BYTES } from "./avatars.ts";

test("avatar crop centers wide and tall images cleanly and clamps panning", () => {
  assert.deepEqual(avatarCropRect(400, 200, 1, 0, 0), { sx: 100, sy: 0, size: 200 });
  assert.deepEqual(avatarCropRect(200, 400, 1, 0, 0), { sx: 0, sy: 100, size: 200 });
  assert.deepEqual(avatarCropRect(400, 200, 2, 0, 0), { sx: 150, sy: 50, size: 100 });
  assert.deepEqual(avatarCropRect(400, 200, 2, 5, -5), { sx: 0, sy: 100, size: 100 });
});

test("first-party avatar catalog has unique ids, human looks, and backdrops", () => {
  const ids = new Set(FIRST_PARTY_AVATARS.map((a) => a.id));
  assert.equal(ids.size, FIRST_PARTY_AVATARS.length);
  assert.ok(FIRST_PARTY_AVATARS.length >= 8);
  for (const preset of FIRST_PARTY_AVATARS) {
    assert.ok(!preset.look.body || preset.look.body === "human" || preset.look.body === "businessman");
  }
  assert.ok(AVATAR_BACKDROPS.length >= 6);
  assert.equal(MAX_AVATAR_BYTES, 512 * 1024);
});
