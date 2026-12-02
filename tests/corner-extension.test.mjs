import assert from "node:assert/strict";
import test from "node:test";

import { extendCardCorners } from "../docs/corner-extension.mjs";

globalThis.ImageData = class ImageData {
  constructor(data, width, height) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
};

function roundedCard() {
  const width = 12;
  const height = 16;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = Math.min(x, width - 1 - x);
      const dy = Math.min(y, height - 1 - y);
      const alpha = dx + dy < 2 ? 0 : dx + dy === 2 ? 128 : 255;
      const color = x < width / 2
        ? (y < height / 2 ? [180, 20, 10] : [10, 30, 180])
        : (y < height / 2 ? [20, 180, 30] : [160, 150, 20]);
      data.set([...color, alpha], (y * width + x) * 4);
    }
  }
  return new ImageData(data, width, height);
}

function pixel(image, x, y) {
  const offset = (y * image.width + x) * 4;
  return [...image.data.slice(offset, offset + 4)];
}

test("extends all four rounded corners using their local colors", () => {
  const source = roundedCard();
  source.data.set([40, 80, 120, 128], (source.width + 1) * 4);
  const original = new Uint8ClampedArray(source.data);
  const result = extendCardCorners(source);
  assert.deepEqual(pixel(result, 0, 0), [180, 20, 10, 255]);
  assert.deepEqual(pixel(result, 11, 0), [20, 180, 30, 255]);
  assert.deepEqual(pixel(result, 0, 15), [10, 30, 180, 255]);
  assert.deepEqual(pixel(result, 11, 15), [160, 150, 20, 255]);
  assert.deepEqual(pixel(result, 1, 1), [180, 20, 10, 255]);
  assert.deepEqual(source.data, original);
  assert.deepEqual(pixel(result, 6, 8), pixel(source, 6, 8));
  assert.deepEqual(pixel(result, 6, 0), pixel(source, 6, 0));
  assert.deepEqual(pixel(result, 0, 8), pixel(source, 0, 8));
});

test("softens only the first two opaque pixels beside each corner", () => {
  const source = roundedCard();
  const directions = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
  for (const [dx, dy] of directions) {
    const originX = dx === 1 ? 0 : source.width - 1;
    const originY = dy === 1 ? 0 : source.height - 1;
    for (const [x, y, color] of [
      [3, 0, 0], [4, 0, 100], [5, 0, 200],
      [0, 3, 0], [0, 4, 30], [0, 5, 60], [0, 6, 90],
    ]) {
      const offset = ((originY + y * dy) * source.width + originX + x * dx) * 4;
      source.data.set([color, color, color, 255], offset);
    }
  }
  const result = extendCardCorners(source);
  for (const [dx, dy] of directions) {
    const x = dx === 1 ? 0 : source.width - 1;
    const y = dy === 1 ? 0 : source.height - 1;
    assert.deepEqual(pixel(result, x, y), [105, 105, 105, 255]);
    assert.deepEqual(pixel(result, x + 3 * dx, y), [90, 90, 90, 255]);
    assert.deepEqual(pixel(result, x + 4 * dx, y), [112, 112, 112, 255]);
    assert.deepEqual(pixel(result, x + 5 * dx, y), [200, 200, 200, 255]);
    assert.deepEqual(pixel(result, x, y + 3 * dy), [36, 36, 36, 255]);
    assert.deepEqual(pixel(result, x, y + 4 * dy), [38, 38, 38, 255]);
    assert.deepEqual(pixel(result, x, y + 5 * dy), [60, 60, 60, 255]);
  }
});

test("leaves non-corner transparency and opaque images unchanged", () => {
  const source = roundedCard();
  source.data[(8 * source.width + 6) * 4 + 3] = 0;
  const result = extendCardCorners(source);
  assert.deepEqual(pixel(result, 6, 8), pixel(source, 6, 8));

  const opaque = new ImageData(new Uint8ClampedArray([10, 20, 30, 255]), 1, 1);
  assert.equal(extendCardCorners(opaque), opaque);
  assert.throws(
    () => extendCardCorners(new ImageData(new Uint8ClampedArray(4), 1, 1)),
    /no visible pixels/,
  );
});
