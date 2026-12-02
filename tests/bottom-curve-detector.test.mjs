import assert from "node:assert/strict";
import test from "node:test";

import { detectBottomCurve } from "../docs/bottom-curve-detector.mjs";

function image(width = 100, height = 200) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data.set([240, 240, 240, 255], offset);
  }
  return { width, height, data };
}

function darken(source, xStart, xEnd, yStart, yEnd) {
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      source.data.set([20, 20, 20, 255], (y * source.width + x) * 4);
    }
  }
}

test("detects a curved border when its lower band is dark and sides rise", () => {
  const source = image();
  darken(source, 0, source.width, source.height - 12, source.height);
  darken(source, 0, 10, source.height - 20, source.height - 12);
  darken(source, 90, source.width, source.height - 20, source.height - 12);

  const boundary = detectBottomCurve(source);
  assert.ok(boundary);
  assert.equal(boundary.length, source.width);
});

test("does not mistake a shallow rectangular footer for a curved border", () => {
  const source = image();
  darken(source, 0, source.width, source.height - 12, source.height);

  assert.equal(detectBottomCurve(source), null);
});

test("does not classify a mostly dark rectangular frame as a curve", () => {
  const source = image();
  darken(source, 0, source.width, source.height - 15, source.height);

  assert.equal(detectBottomCurve(source), null);
});

test("requires dark inset side regions instead of relying on scan edges", () => {
  const source = image();
  darken(source, 0, source.width, source.height - 12, source.height);
  darken(source, 0, 2, source.height - 20, source.height - 12);
  darken(source, source.width - 2, source.width, source.height - 20, source.height - 12);

  assert.equal(detectBottomCurve(source), null);
});

test("retains detection for a predominantly dark bottom band", () => {
  const source = image(100, 1000);
  darken(source, 0, source.width, source.height - 79, source.height);

  assert.ok(detectBottomCurve(source));
});

test("detects a curved footer with lighter frame and rules detail", () => {
  const source = image(744, 1040);
  const bandStart = source.height - 104;
  const lowerBandStart = source.height - 62;
  darken(source, 0, source.width, lowerBandStart, source.height);
  darken(source, 0, 74, bandStart + 8, lowerBandStart);
  darken(source, source.width - 74, source.width, bandStart + 8, lowerBandStart);
  darken(source, 148, source.width - 148, bandStart + 18, lowerBandStart);

  assert.ok(detectBottomCurve(source));
});
