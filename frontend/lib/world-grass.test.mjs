import { test } from "node:test";
import assert from "node:assert/strict";
import { paintGrass } from "../components/world/pixels.ts";

const tones = [
  [0x72, 0xbb, 0x60],
  [0x6a, 0xb4, 0x5a],
  [0x63, 0xad, 0x55],
];
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function originalGrass(w, h) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n =
        Math.sin(x * 0.041) + Math.cos(y * 0.047) + Math.sin((x + y) * 0.019) + Math.sin(x * 0.013 - y * 0.017) * 0.9;
      const v = n + ((bayer[(y & 3) * 4 + (x & 3)] - 7.5) / 16) * 0.7;
      const tone = tones[v > 1.1 ? 0 : v < -1.1 ? 2 : 1];
      const i = (y * w + x) * 4;
      d[i] = tone[0];
      d[i + 1] = tone[1];
      d[i + 2] = tone[2];
      d[i + 3] = 255;
    }
  }
  return d;
}

function optimizedGrass(w, h) {
  let pixels;
  paintGrass(
    {
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image) => {
        pixels = image.data;
      },
    },
    w,
    h,
  );
  return pixels;
}

test("grass optimization preserves every Home pixel", () => {
  assert.deepEqual(optimizedGrass(1280, 992), originalGrass(1280, 992));
});
