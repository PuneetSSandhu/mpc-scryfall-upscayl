import assert from "node:assert/strict";
import test from "node:test";

import { extendMirroredBottomBorder } from "../docs/mirrored-bottom-border.mjs";

function fixture() {
  const pad = 4;
  const cardHeight = 20;
  const canvas = { width: 18, height: cardHeight + 2 * pad };
  const original = new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(100);
  const cardWidth = canvas.width - 2 * pad;
  const cardPixels = new Uint8ClampedArray(cardWidth * cardHeight * 4);
  for (let offset = 0; offset < cardPixels.length; offset += 4) {
    cardPixels.set([24, 56, 88, 255], offset);
  }
  let output;
  const context = {
    getImageData: () => ({ data: original }),
    createImageData: () => ({ data: new Uint8ClampedArray(original.length) }),
    putImageData: (image) => { output = image.data; },
  };
  const pixel = (x, y) => [...output.slice(
    (y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 4,
  )];
  return {
    pad,
    cardHeight,
    canvas,
    original,
    context,
    pixel,
    cardData: { width: cardWidth, height: cardHeight, data: cardPixels },
    output: () => output,
  };
}

test("curves both colored side tapers without changing the card or upper margins", () => {
  const { pad, cardHeight, canvas, cardData, context, pixel } = fixture();
  extendMirroredBottomBorder(context, canvas, pad, cardData, [1]);

  const border = [24, 56, 88, 255];
  const mirrored = [100, 100, 100, 100];
  const edge = [62, 78, 94, 178];
  const top = pad + cardHeight - Math.round(cardHeight * 0.24);
  const triangleHeight = pad * 4;
  for (const [outer, inner, step] of [[0, pad - 1, 1], [canvas.width - 1, canvas.width - pad, -1]]) {
    assert.deepEqual(pixel(outer, top - triangleHeight), mirrored);
    assert.deepEqual(pixel(outer, top - triangleHeight + 1), edge);
    assert.deepEqual(pixel(outer, top - triangleHeight + 3), border);
    assert.deepEqual(pixel(outer + step, top - triangleHeight + 1), mirrored);
    assert.deepEqual(pixel(outer + step, top - triangleHeight + 2), mirrored);
    assert.notDeepEqual(pixel(outer + step, top - triangleHeight + 3), border);
    assert.deepEqual(pixel(outer + step, top - triangleHeight + 7), border);
    assert.deepEqual(pixel(outer + step * 2, top - triangleHeight + 7), mirrored);
    assert.notDeepEqual(pixel(outer + step * 2, top - triangleHeight + 8), border);
    assert.deepEqual(pixel(inner, top - 1), mirrored);
    assert.deepEqual(pixel(inner, top), border);
    assert.deepEqual(pixel(inner, top + 1), border);
  }
  assert.deepEqual(pixel(pad, top), mirrored);
  assert.deepEqual(pixel(canvas.width - pad - 1, top), mirrored);
  assert.deepEqual(pixel(Math.floor(canvas.width / 2), pad + cardHeight), border);
  assert.deepEqual(pixel(0, 0), mirrored);
});

test("blends pixels along the curve boundary for a smooth edge", () => {
  const { canvas, cardData, context, output, pad, pixel } = fixture();
  extendMirroredBottomBorder(context, canvas, pad, cardData, [1]);

  const edgePixels = [];
  for (let x = 0; x < pad; x += 1) {
    for (let y = 0; y < canvas.height; y += 1) {
      const value = pixel(x, y);
      if (value[0] !== 24 && value[0] !== 100) edgePixels.push(value);
    }
  }

  assert.ok(edgePixels.length > 0, "expected antialiased pixels on the curved edge");
  assert.equal(output().length, canvas.width * canvas.height * 4);
});

test("does not alter mirrored bleed when no bottom border is detected", () => {
  const { pad, cardHeight, canvas, context, output } = fixture();
  extendMirroredBottomBorder(context, canvas, pad, { height: cardHeight }, null);
  assert.equal(output(), undefined);
});
