import assert from "node:assert/strict";
import test from "node:test";

import { fillSolidRegion } from "../docs/solid-region-fill.mjs";

const BORDER = [22, 20, 26];
const INK = [235, 235, 235];
const REGION = { x: 40, y: 20, width: 40, height: 16 };

// Deterministic pseudo-random numbers, so "artwork" and scan grain repeat.
function random(seed = 1) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function image(width, height, colorAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data.set([...colorAt(x, y), 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

function pixel({ width, data }, x, y) {
  const offset = (y * width + x) * 4;
  return [...data.slice(offset, offset + 4)];
}

function setPixel(pixels, x, y, color) {
  pixels.data.set([...color, 255], (y * pixels.width + x) * 4);
}

// Light "text" strokes inside the region: every third column of its middle rows.
function drawText(pixels, region = REGION) {
  for (let y = region.y + 4; y < region.y + region.height - 4; y += 1) {
    for (let x = region.x + 3; x < region.x + region.width - 3; x += 3) {
      setPixel(pixels, x, y, INK);
    }
  }
}

function inRegion(x, y, region = REGION) {
  return x >= region.x && x < region.x + region.width &&
    y >= region.y && y < region.y + region.height;
}

function assertNear(actual, expected, allowance, message) {
  for (let channel = 0; channel < 3; channel += 1) {
    assert.ok(
      Math.abs(actual[channel] - expected[channel]) <= allowance,
      `${message}: got ${actual}, expected about ${expected}`,
    );
  }
}

function assertUnchanged(pixels, before, include, message) {
  for (let y = 0; y < pixels.height; y += 1) {
    for (let x = 0; x < pixels.width; x += 1) {
      if (!include(x, y)) continue;
      const offset = (y * pixels.width + x) * 4;
      assert.deepEqual(
        pixel(pixels, x, y),
        [...before.slice(offset, offset + 4)],
        `${message} ${x},${y}`,
      );
    }
  }
}

test("fills text on a solid border with the border colour", () => {
  const pixels = image(120, 60, () => BORDER);
  drawText(pixels);
  const before = pixels.data.slice();

  const result = fillSolidRegion(pixels, REGION);

  assert.equal(result.filled, true);
  assert.deepEqual(result.color, BORDER);
  for (let y = REGION.y; y < REGION.y + REGION.height; y += 1) {
    for (let x = REGION.x; x < REGION.x + REGION.width; x += 1) {
      assert.deepEqual(pixel(pixels, x, y), [...BORDER, 255], `filled ${x},${y}`);
    }
  }
  assertUnchanged(pixels, before, (x, y) => !inRegion(x, y), "outside");
});

test("removes faint antialiased edges around the text", () => {
  const pixels = image(120, 60, () => BORDER);
  drawText(pixels);
  // A faint halo, within the colour tolerance, beside each stroke.
  for (let y = REGION.y + 4; y < REGION.y + REGION.height - 4; y += 1) {
    for (let x = REGION.x + 3; x < REGION.x + REGION.width - 3; x += 3) {
      setPixel(pixels, x + 1, y, BORDER.map((value) => value + 15));
    }
  }

  assert.equal(fillSolidRegion(pixels, REGION).filled, true);
  for (let y = REGION.y; y < REGION.y + REGION.height; y += 1) {
    for (let x = REGION.x; x < REGION.x + REGION.width; x += 1) {
      assert.deepEqual(pixel(pixels, x, y), [...BORDER, 255], `filled ${x},${y}`);
    }
  }
});

test("tolerates scan grain on a nearly solid border", () => {
  const next = random(7);
  const pixels = image(120, 60, () => BORDER.map((value) => value + Math.round(next() * 12 - 6)));
  drawText(pixels);

  assert.equal(fillSolidRegion(pixels, REGION).filled, true);
  for (let y = REGION.y; y < REGION.y + REGION.height; y += 1) {
    for (let x = REGION.x; x < REGION.x + REGION.width; x += 1) {
      assertNear(pixel(pixels, x, y), BORDER, 6, `filled ${x},${y}`);
    }
  }
});

test("carries a gentle gradient through the fill", () => {
  // Brightness rises 20 levels across the image.
  const shade = (x) => 30 + Math.round((x / 119) * 20);
  const pixels = image(120, 60, (x) => [shade(x), shade(x), shade(x)]);
  drawText(pixels);

  assert.equal(fillSolidRegion(pixels, REGION).filled, true);
  for (let y = REGION.y; y < REGION.y + REGION.height; y += 1) {
    for (let x = REGION.x; x < REGION.x + REGION.width; x += 1) {
      const expected = shade(x);
      assertNear(pixel(pixels, x, y), [expected, expected, expected], 1, `gradient ${x},${y}`);
    }
  }
});

test("leaves a region over artwork untouched", () => {
  const next = random(3);
  const pixels = image(120, 60, () => [next() * 255, next() * 255, next() * 255]);
  const before = pixels.data.slice();

  assert.deepEqual(fillSolidRegion(pixels, REGION), {
    filled: false,
    reason: "region-not-solid",
  });
  assert.deepEqual(pixels.data, before);
});

test("leaves a textured background untouched even when its colour is close", () => {
  const next = random(11);
  // Every pixel is within the colour tolerance, but the surface is mottled
  // like a marbled frame rather than a plain border.
  const pixels = image(120, 60, () => BORDER.map((value) => value + Math.round(next() * 44 - 22)));
  drawText(pixels);
  const before = pixels.data.slice();

  assert.equal(fillSolidRegion(pixels, REGION).reason, "region-not-solid");
  assert.deepEqual(pixels.data, before);
});

test("refuses a region that is mostly not the background colour", () => {
  const next = random(9);
  // A small picture framed by a solid border.
  const pixels = image(120, 60, (x, y) =>
    inRegion(x, y) ? [180 + next() * 60, 40 + next() * 60, 40] : BORDER,
  );
  const before = pixels.data.slice();

  assert.equal(fillSolidRegion(pixels, REGION).reason, "region-not-solid");
  assert.deepEqual(pixels.data, before);
});

test("keeps neighbouring artwork and larger features that overlap the region", () => {
  const next = random(5);
  // Artwork left of the region, and a light panel whose lower edge reaches
  // two rows into the region (like a text box above a card's small print).
  const panelBottom = REGION.y + 2;
  const pixels = image(120, 60, (x, y) => {
    if (x < REGION.x - 1) return [next() * 255, next() * 255, next() * 255];
    if (y < panelBottom) return [215, 215, 205];
    return BORDER;
  });
  drawText(pixels);
  const before = pixels.data.slice();
  const isText = (x, y) => inRegion(x, y) && y >= REGION.y + 4 &&
    y < REGION.y + REGION.height - 4 && (x - REGION.x - 3) % 3 === 0 &&
    x < REGION.x + REGION.width - 3;

  assert.equal(fillSolidRegion(pixels, REGION).filled, true);
  for (let y = 0; y < 60; y += 1) {
    for (let x = 0; x < 120; x += 1) {
      if (isText(x, y)) {
        assert.deepEqual(pixel(pixels, x, y), [...BORDER, 255], `text ${x},${y}`);
      }
    }
  }
  assertUnchanged(pixels, before, (x, y) => x < REGION.x - 1 || y < panelBottom, "kept");
});

test("fills a mark that crosses the region's edge as a whole", () => {
  const pixels = image(120, 60, () => BORDER);
  // A short horizontal stroke starting inside the region and ending outside.
  for (let x = REGION.x + REGION.width - 3; x < REGION.x + REGION.width + 1; x += 1) {
    setPixel(pixels, x, REGION.y + 8, INK);
  }

  assert.equal(fillSolidRegion(pixels, REGION).filled, true);
  assert.deepEqual(pixel(pixels, REGION.x + REGION.width, REGION.y + 8), [...BORDER, 255]);
});

test("fills a region touching the image edge", () => {
  const pixels = image(120, 60, () => BORDER);
  const region = { x: 40, y: 44, width: 40, height: 16 };
  drawText(pixels, region);

  assert.equal(fillSolidRegion(pixels, region).filled, true);
  for (let y = region.y; y < 60; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      assert.deepEqual(pixel(pixels, x, y), [...BORDER, 255], `filled ${x},${y}`);
    }
  }
});

test("covers every pixel a fractional region touches", () => {
  const pixels = image(120, 60, () => BORDER);
  setPixel(pixels, 40, 20, INK);
  setPixel(pixels, 79, 35, INK);

  fillSolidRegion(pixels, { x: 40.6, y: 20.4, width: 38.8, height: 15.2 });

  assert.deepEqual(pixel(pixels, 40, 20), [...BORDER, 255]);
  assert.deepEqual(pixel(pixels, 79, 35), [...BORDER, 255]);
});

test("reports regions with nothing to do", () => {
  const pixels = image(20, 10, () => BORDER);
  assert.deepEqual(
    fillSolidRegion(pixels, { x: 30, y: 0, width: 5, height: 5 }),
    { filled: false, reason: "outside-image" },
  );
  assert.deepEqual(
    fillSolidRegion(pixels, { x: 2, y: 2, width: 10, height: 5 }),
    { filled: false, reason: "nothing-to-fill" },
  );
});
