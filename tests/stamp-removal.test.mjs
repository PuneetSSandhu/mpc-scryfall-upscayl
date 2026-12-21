import assert from "node:assert/strict";
import test from "node:test";

import { securityStampOutline } from "../docs/security-stamp.mjs";
import { removeSecurityStamp, stampSearchArea } from "../docs/stamp-removal.mjs";

const BORDER = [20, 16, 14];

// The area around the stamp of a card `unit` pixels per card unit in size,
// with `stamps` ({ kind, dx, dy, color }) drawn on a plain border.
function cardPatch(unit, stamps = [], background = () => BORDER) {
  const card = { x: 36 * unit, y: 36 * unit, width: 744 * unit, height: 1040 * unit };
  const area = stampSearchArea(card, 816 * unit, 1112 * unit);
  const data = new Uint8ClampedArray(area.width * area.height * 4);
  const cardBox = { ...card, x: card.x - area.x, y: card.y - area.y };
  const shapes = stamps.map((stamp) => ({ ...stamp, outline: securityStampOutline(stamp.kind) }));
  for (let py = 0; py < area.height; py += 1) {
    for (let px = 0; px < area.width; px += 1) {
      const x = (px + 0.5 - cardBox.x) / unit;
      const y = (py + 0.5 - cardBox.y) / unit;
      let color = background(x, y);
      for (const { outline, dx = 0, dy = 0, size = 1, color: fill = [190, 190, 185] } of shapes) {
        const inside = outline.hull.every((point) =>
          (x - outline.centerX - dx - point.x * size) * point.nx +
          (y - outline.centerY - dy - point.y * size) * point.ny <= 0);
        if (inside) color = fill;
      }
      data.set([...color, 255], (py * area.width + px) * 4);
    }
  }
  return { pixels: { width: area.width, height: area.height, data }, cardBox };
}

function largestDifference(actual, expected) {
  let largest = 0;
  for (let index = 0; index < actual.data.length; index += 1) {
    largest = Math.max(largest, Math.abs(actual.data[index] - expected.data[index]));
  }
  return largest;
}

for (const unit of [1, 2]) {
  for (const kind of ["oval", "triangle", "acorn", "circle"]) {
    for (const [dx, dy] of [[0, 0], [-8, -5], [5, 5]]) {
      test(`removes a whole ${kind} shifted by ${dx},${dy} at ${unit}x`, () => {
        const { pixels, cardBox } = cardPatch(unit, [{ kind, dx, dy }]);
        const painted = removeSecurityStamp(pixels, cardBox, kind);
        assert.deepEqual(painted.map(({ shape }) => shape), [kind]);
        assert.ok(largestDifference(pixels, cardPatch(unit).pixels) <= 1);
      });
    }
  }
}

test("leaves an image without a stamp unchanged", () => {
  // A frame line crossing the stamp's place, as on cards rendered without one.
  const background = (x, y) => (y < 955 ? [215, 205, 185] : y < 963 ? [30, 125, 160] : [0, 50, 80]);
  for (const kind of ["oval", "triangle", "acorn", "circle"]) {
    const { pixels, cardBox } = cardPatch(1, [], background);
    assert.deepEqual(removeSecurityStamp(pixels, cardBox, kind), []);
    assert.equal(largestDifference(pixels, cardPatch(1, [], background).pixels), 0);
  }
});

test("removes an oval foil stuck over a printed triangle", () => {
  const { pixels, cardBox } = cardPatch(1, [
    { kind: "triangle", color: [150, 150, 110] },
    { kind: "oval", dy: 6, color: [225, 235, 250] },
  ]);
  const painted = removeSecurityStamp(pixels, cardBox, "triangle");
  assert.deepEqual(painted.map(({ shape }) => shape), ["oval", "triangle"]);
  assert.ok(largestDifference(pixels, cardPatch(1).pixels) <= 1);
});

test("continues the colours around the stamp and ignores the frame line above", () => {
  // A colour change from left to right, under a bright line near the top.
  const background = (x, y) => (y < 948 ? [250, 250, 250] : [60 + (x - 312), 90, 120]);
  const { pixels, cardBox } = cardPatch(1, [{ kind: "oval" }], background);
  assert.equal(removeSecurityStamp(pixels, cardBox, "oval").length, 1);
  assert.ok(largestDifference(pixels, cardPatch(1, [], background).pixels) <= 24);
});

test("removes the acorn at its smaller printed size", () => {
  const { pixels, cardBox } = cardPatch(1, [{ kind: "acorn", size: 0.81, dy: 4 }]);
  assert.equal(removeSecurityStamp(pixels, cardBox, "acorn").length, 1);
  assert.ok(largestDifference(pixels, cardPatch(1).pixels) <= 1);
});

test("removes the oval of a card wrongly listed as having a circle", () => {
  const { pixels, cardBox } = cardPatch(1, [{ kind: "oval" }]);
  const painted = removeSecurityStamp(pixels, cardBox, "circle");
  assert.deepEqual(painted.map(({ shape }) => shape), ["oval"]);
  assert.ok(largestDifference(pixels, cardPatch(1).pixels) <= 1);
});
