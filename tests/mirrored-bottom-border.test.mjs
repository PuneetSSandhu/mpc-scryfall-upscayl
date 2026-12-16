import assert from "node:assert/strict";
import test from "node:test";

import {
  bottomBorderColor,
  bottomBorderTop,
  fillBottomBorder,
  medianColor,
} from "../docs/mirrored-bottom-border.mjs";

const BLEED = [100, 100, 100, 255];
const BORDER = [24, 56, 88, 255];

// A print image at `scale`: the card (border-coloured) centred in mirrored
// bleed, with the proportions of MPC's template at 300 DPI.
function fixture(scale = 1) {
  const width = 82 * scale;
  const height = 112 * scale;
  const card = { x: 4 * scale, y: 4 * scale, width: 74 * scale, height: 104 * scale };
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inCard = x >= card.x && x < card.x + card.width &&
        y >= card.y && y < card.y + card.height;
      data.set(inCard ? BORDER : BLEED, (y * width + x) * 4);
    }
  }
  const pixels = { width, height, data };
  const pixel = (x, y) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
  return { pixels, card, pixel, before: data.slice() };
}

test("fills the bottom bleed and a curved side band without touching the card", () => {
  const { pixels, card, pixel, before } = fixture();
  fillBottomBorder(pixels, card, BORDER.slice(0, 3));
  const { width, height, data } = pixels;
  const cardBottom = card.y + card.height;
  const sideTop = cardBottom - card.height * 0.24;

  for (let y = card.y; y < cardBottom; y += 1) {
    for (let x = card.x; x < card.x + card.width; x += 1) {
      const offset = (y * width + x) * 4;
      assert.deepEqual([...data.slice(offset, offset + 4)], [...before.slice(offset, offset + 4)]);
    }
  }
  for (let y = cardBottom; y < height; y += 1) {
    for (const x of [0, card.x, Math.floor(width / 2), width - 1]) {
      assert.deepEqual(pixel(x, y), BORDER, `bottom bleed ${x},${y}`);
    }
  }
  // Above the curve nothing changes.
  for (let y = 0; y < Math.floor(bottomBorderTop(card)); y += 1) {
    assert.deepEqual(pixel(0, y), BLEED);
    assert.deepEqual(pixel(width - 1, y), BLEED);
  }
  // The outer edge fills from near the curve's top; the inner bleed column
  // only from where the fill meets the card edge.
  assert.deepEqual(pixel(0, Math.ceil(bottomBorderTop(card)) + 2), BORDER);
  // The curve reaches the inner column's left edge (bleed distance x - 1) here.
  const rise = card.x * 4;
  const innerColumnTop = sideTop - rise + rise * ((card.x - 1) / card.x) ** 2;
  assert.deepEqual(pixel(card.x - 1, Math.floor(innerColumnTop) - 1), BLEED);
  assert.deepEqual(pixel(card.x - 1, Math.ceil(sideTop) + 1), BORDER);
  // Mirror-symmetric.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < card.x; x += 1) {
      assert.deepEqual(pixel(x, y), pixel(width - 1 - x, y), `symmetry ${x},${y}`);
    }
  }
});

test("antialiases the curved edge", () => {
  const { pixels, card, pixel } = fixture();
  fillBottomBorder(pixels, card, BORDER.slice(0, 3));
  const blended = [];
  for (let y = 0; y < pixels.height; y += 1) {
    for (let x = 0; x < card.x; x += 1) {
      const [red] = pixel(x, y);
      if (red !== BORDER[0] && red !== BLEED[0]) blended.push(red);
    }
  }
  assert.ok(blended.length > 0, "expected partly covered pixels along the curve");
});

test("draws the same curve at every print resolution", () => {
  // Coverage maps: transparent image, opaque fill, alpha = coverage.
  const coverage = (scale) => {
    const width = 82 * scale;
    const height = 112 * scale;
    const pixels = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    const card = { x: 4 * scale, y: 4 * scale, width: 74 * scale, height: 104 * scale };
    fillBottomBorder(pixels, card, [255, 255, 255]);
    return pixels;
  };
  const low = coverage(1);
  for (const scale of [2, 4]) {
    const high = coverage(scale);
    let totalDifference = 0;
    let worst = 0;
    for (let y = 0; y < low.height; y += 1) {
      for (let x = 0; x < low.width; x += 1) {
        let sum = 0;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) {
            sum += high.data[((y * scale + dy) * high.width + x * scale + dx) * 4 + 3];
          }
        }
        const difference = Math.abs(sum / (scale * scale) - low.data[(y * low.width + x) * 4 + 3]) / 255;
        totalDifference += difference;
        worst = Math.max(worst, difference);
      }
    }
    assert.ok(worst < 0.2, `${scale}x worst pixel differs by ${worst.toFixed(3)}`);
    assert.ok(totalDifference / (low.width * low.height) < 0.002, `${scale}x mean difference`);
  }
});

test("works on a band cut from the bottom of the image", () => {
  const whole = fixture();
  fillBottomBorder(whole.pixels, whole.card, BORDER.slice(0, 3));

  const { pixels, card } = fixture();
  const top = Math.floor(bottomBorderTop(card)) - 1;
  const band = {
    width: pixels.width,
    height: pixels.height - top,
    data: pixels.data.slice(top * pixels.width * 4),
  };
  fillBottomBorder(band, { ...card, y: card.y - top }, BORDER.slice(0, 3));
  assert.deepEqual(band.data, whole.pixels.data.slice(top * pixels.width * 4));
});

test("medianColor takes per-channel medians and can skip transparent pixels", () => {
  const data = new Uint8ClampedArray([
    10, 200, 0, 255,
    20, 100, 0, 255,
    30, 150, 0, 255,
    250, 250, 250, 0,
  ]);
  const pixels = { width: 4, height: 1, data };
  assert.deepEqual(medianColor(pixels, 0, 0, 4, 1, 128), [20, 150, 0]);
  assert.deepEqual(medianColor(pixels, 0, 0, 1, 1), [10, 200, 0]);
  assert.equal(medianColor(pixels, 3, 0, 4, 1, 128), null);
});

test("bottomBorderColor samples the card's own bottom rows", () => {
  const { pixels, card } = fixture(2);
  assert.deepEqual(bottomBorderColor(pixels, card), BORDER.slice(0, 3));
});
