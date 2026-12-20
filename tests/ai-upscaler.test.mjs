import assert from "node:assert/strict";
import test from "node:test";

import {
  AI_UPSCALERS,
  DEFAULT_UPSCALER,
  mergeArrayAliases,
  planTiles,
  upscaleTiled,
} from "../docs/ai-upscaler.mjs";

function image(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data.set([(index * 7) % 256, (index * 13) % 256, (index * 29) % 256, 255], index * 4);
  }
  return { width, height, data };
}

// A stand-in "model" whose output depends on each pixel's neighbours, so a
// tile assembled from the wrong region or without context would differ.
function neighbourModel(scale) {
  return async (input, width, height) => {
    const plane = width * height;
    const output = new Float32Array(plane * scale * scale * 3);
    for (let channel = 0; channel < 3; channel += 1) {
      for (let y = 0; y < height * scale; y += 1) {
        for (let x = 0; x < width * scale; x += 1) {
          const sx = Math.floor(x / scale);
          const sy = Math.floor(y / scale);
          const left = input[channel * plane + sy * width + Math.max(0, sx - 1)];
          const centre = input[channel * plane + sy * width + sx];
          output[channel * plane * scale * scale + y * width * scale + x] = (left + centre) / 2;
        }
      }
    }
    return output;
  };
}

test("covers the image exactly once with equally sized model inputs", () => {
  const plan = planTiles(822, 1122, { maxTileSize: 384, overlap: 16 });
  const covered = new Uint8Array(822 * 1122);
  for (const tile of plan.tiles) {
    assert.ok(tile.width + plan.overlap * 2 <= plan.inputWidth);
    assert.ok(tile.height + plan.overlap * 2 <= plan.inputHeight);
    for (let y = tile.y; y < tile.y + tile.height; y += 1) {
      for (let x = tile.x; x < tile.x + tile.width; x += 1) covered[y * 822 + x] += 1;
    }
  }
  assert.ok(covered.every((count) => count === 1));
  assert.ok(plan.inputWidth <= 384 && plan.inputHeight <= 384);
  assert.equal(plan.tiles.length, 12);
});

test("handles images smaller than the tile overlap", () => {
  const plan = planTiles(1, 3, { maxTileSize: 384, overlap: 16 });
  assert.deepEqual(plan.tiles, [{ x: 0, y: 0, width: 1, height: 3 }]);
});

test("tiled upscaling matches upscaling the whole image at once", async () => {
  const source = image(50, 37);
  const model = neighbourModel(2);
  const progress = [];
  const tiled = await upscaleTiled(source, model, {
    scale: 2, maxTileSize: 24, overlap: 4, onProgress: (step) => progress.push(step),
  });
  const whole = await upscaleTiled(source, model, { scale: 2, maxTileSize: 1000, overlap: 4 });
  assert.equal(tiled.width, 100);
  assert.equal(tiled.height, 74);
  assert.deepEqual(tiled.data, whole.data);
  assert.ok(progress.length > 2);
  assert.deepEqual(progress.at(-1), { completed: progress.at(-1).total, total: progress.at(-1).total });
});

test("lists the bundled Real-ESRGAN models", () => {
  assert.ok(AI_UPSCALERS[DEFAULT_UPSCALER]);
  for (const model of Object.values(AI_UPSCALERS)) assert.equal(model.scale, 4);
});

test("merges shader aliases of the same array type and leaves the rest alone", () => {
  const shader = (output) => [
    "alias input_value_t = f32;",
    "alias input_indices_t = array<u32, 6>;",
    "alias output_value_t = f32;",
    `alias output_indices_t = ${output};`,
    "alias other_indices_t = array<u32, 5>;",
    "var<private> a: array<u32, 6>;",
  ].join("\n");
  assert.equal(mergeArrayAliases(shader("array<u32,6>")), shader("input_indices_t"));
  const distinct = "alias a = vec4<u32>;\nalias b = vec4<u32>;";
  assert.equal(mergeArrayAliases(distinct), distinct);
});
