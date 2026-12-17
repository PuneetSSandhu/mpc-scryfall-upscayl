import assert from "node:assert/strict";
import test from "node:test";

import { fillTexturedLine } from "../docs/textured-line-fill.mjs";

function random(seed = 7) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// A grainy brown bar, 300 × 80, like the stone bar of a 1997 frame.
function texturedBar() {
  const next = random();
  const width = 300;
  const height = 80;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const grain = (next() - 0.5) * 30;
    data.set([130 + grain, 70 + grain, 50 + grain, 255], i * 4);
  }
  return { width, height, data };
}

// Light glyph-like blocks: `height` tall, 3 wide, 2 apart, from x 20 to 220.
function drawLine(pixels, top, height) {
  for (let x = 20; x < 220; x += 5) {
    for (let y = top; y < top + height; y += 1) {
      for (let dx = 0; dx < 3; dx += 1) {
        pixels.data.set([240, 235, 225, 255], (y * pixels.width + x + dx) * 4);
      }
    }
  }
}

function lightPixels(pixels, top, bottom) {
  let count = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = 0; x < pixels.width; x += 1) {
      if (pixels.data[(y * pixels.width + x) * 4 + 1] > 180) count += 1;
    }
  }
  return count;
}

const REGION = { x: 10, y: 20, width: 260, height: 40 };

test("removes the small-print line and keeps the larger line above it", () => {
  const pixels = texturedBar();
  drawLine(pixels, 24, 14); // artist credit: taller
  drawLine(pixels, 46, 7); // copyright: small print
  const result = fillTexturedLine(pixels, REGION, { maxLineHeight: 10 });
  assert.equal(result.filled, true);
  assert.equal(result.polarity, "light");
  assert.equal(lightPixels(pixels, 44, 56), 0);
  assert.ok(lightPixels(pixels, 24, 38) > 1000);
});

test("refuses when the lowest line is too tall to be small print", () => {
  const pixels = texturedBar();
  drawLine(pixels, 40, 14);
  const before = pixels.data.slice();
  const result = fillTexturedLine(pixels, REGION, { maxLineHeight: 10 });
  assert.equal(result.filled, false);
  assert.equal(result.reason, "line-too-tall");
  assert.deepEqual(pixels.data, before);
});

test("does nothing on a bar with no text", () => {
  const pixels = texturedBar();
  const result = fillTexturedLine(pixels, REGION, { maxLineHeight: 10 });
  assert.equal(result.filled, false);
  assert.equal(result.reason, "no-text");
});
