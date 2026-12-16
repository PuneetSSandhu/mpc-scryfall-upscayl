import assert from "node:assert/strict";
import test from "node:test";

import {
  bleedPadding,
  DEFAULT_OUTPUT_DPI,
  OUTPUT_DPI_OPTIONS,
  outputSize,
} from "../docs/print-geometry.mjs";

const MPC_RATIO = 822 / 1122;

test("pads Scryfall's 744 x 1040 PNG to exactly 822 x 1122", () => {
  const pad = bleedPadding(744, 1040);
  assert.deepEqual(pad, { x: 39, y: 41 });
  assert.equal(744 + pad.x * 2, 822);
  assert.equal(1040 + pad.y * 2, 1122);
});

test("scales the bleed with the source resolution", () => {
  for (const [width, height] of [[745, 1040], [672, 936], [1490, 2080]]) {
    const pad = bleedPadding(width, height);
    const ratio = (width + pad.x * 2) / (height + pad.y * 2);
    assert.ok(Math.abs(ratio / MPC_RATIO - 1) < 0.003, `${width}x${height} ratio ${ratio}`);
  }
  assert.deepEqual(bleedPadding(1490, 2080), { x: 78, y: 83 });
});

test("sizes output files to MPC's template at each print resolution", () => {
  assert.deepEqual(outputSize(300), { width: 822, height: 1122 });
  assert.deepEqual(outputSize(600), { width: 1644, height: 2244 });
  assert.deepEqual(outputSize(800), { width: 2192, height: 2992 });
  assert.deepEqual(outputSize(1200), { width: 3288, height: 4488 });
  assert.deepEqual(OUTPUT_DPI_OPTIONS, [300, 600, 800, 1200]);
  assert.ok(OUTPUT_DPI_OPTIONS.includes(DEFAULT_OUTPUT_DPI));
  assert.throws(() => outputSize(0), /Invalid output resolution/);
});
