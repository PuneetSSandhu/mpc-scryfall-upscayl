import assert from "node:assert/strict";
import test from "node:test";

import { resampleArea } from "../docs/resample.mjs";

function image(width, height, pixel) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) data.set(pixel(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

test("returns the same pixels when the size does not change", () => {
  const source = image(5, 3, (x, y) => [x * 40, y * 80, 7, 255]);
  assert.deepEqual(resampleArea(source, 5, 3).data, source.data);
});

test("averages each 2 x 2 block when halving", () => {
  const source = image(4, 2, (x) => (x % 2 === 0 ? [0, 100, 200, 255] : [100, 200, 0, 255]));
  const { width, height, data } = resampleArea(source, 2, 1);
  assert.equal(width, 2);
  assert.equal(height, 1);
  assert.deepEqual([...data], [50, 150, 100, 255, 50, 150, 100, 255]);
});

test("weights partial pixels for non-integer ratios and keeps the mean", () => {
  const source = image(3, 1, (x) => [[0, 90, 180][x], 0, 0, 255]);
  const { data } = resampleArea(source, 2, 1);
  // Output pixel 0 covers source 0..1.5: (0 * 1 + 90 * 0.5) / 1.5 = 30.
  assert.deepEqual([data[0], data[4]], [30, 150]);
  assert.equal((data[0] + data[4]) / 2, (0 + 90 + 180) / 3);
});

test("produces exact print sizes from a 4x super-resolved card", () => {
  const source = image(822 * 4 / 8, 1122 * 4 / 8, () => [10, 20, 30, 255]);
  const output = resampleArea(source, 1644 / 8, 2244 / 8);
  assert.equal(output.data.length, (1644 / 8) * (2244 / 8) * 4);
  assert.deepEqual([...output.data.subarray(0, 4)], [10, 20, 30, 255]);
});
