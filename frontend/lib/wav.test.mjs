import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeWav, toBase64 } from "./wav.ts";

test("encodes 16 kHz mono 16-bit PCM wav with clamped samples", () => {
  const wav = encodeWav(new Float32Array([0, 1, -1, 2, -2, 0.5]), 16000);
  const view = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), "WAVE");
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 12);
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => view.getInt16(44 + i * 2, true)), [32767, -32768, 32767, -32768, 16383]);
});

test("base64 survives large buffers", () => {
  const bytes = new Uint8Array(100000).map((_, i) => i % 256);
  assert.deepEqual(new Uint8Array(Buffer.from(toBase64(bytes), "base64")), bytes);
});
