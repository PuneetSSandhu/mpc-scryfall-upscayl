import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeScan,
  grainScore,
  rateScan,
} from "../docs/scan-analysis.mjs";
import {
  cleanerPrintingCandidates,
  measuredQuality,
  scanQuality,
} from "../docs/image-quality.mjs";

function makeRandom(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) >>> 0;
    return state / 2 ** 32;
  };
}

// A card-shaped test image: a flat border, a flat text box and flat "art"
// panels with hard edges between them, optionally with speckle grain in the
// border and/or centre.
function card({ borderGrain = 0, centreGrain = 0, width = 240, height = 336, seed = 5 } = {}) {
  const random = makeRandom(seed);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const u = x / width;
      const v = y / height;
      const border = u < 0.05 || u > 0.95 || v < 0.04 || v > 0.96;
      let value = border ? 30 : v > 0.6 ? 225 : 60 + 40 * Math.floor(u * 6) + 20 * Math.floor(v * 5);
      const amount = border ? borderGrain : centreGrain;
      if (amount && random() < 0.3) value += (random() < 0.5 ? -1 : 1) * amount;
      const p = (y * width + x) * 4;
      data[p] = data[p + 1] = data[p + 2] = value;
      data[p + 3] = 255;
    }
  }
  return { data, width, height };
}

test("a smooth card measures almost no grain and rates clean", () => {
  const analysis = analyzeScan(card());
  assert.ok(analysis.borderGrain < 0.2, `border ${analysis.borderGrain}`);
  assert.ok(analysis.centreGrain < 0.2, `centre ${analysis.centreGrain}`);
  assert.deepEqual(rateScan(analysis), { rating: "clean", grainyEdges: false });
});

test("grain in the art and text box rates the scan grainy", () => {
  const analysis = analyzeScan(card({ centreGrain: 40 }));
  assert.ok(analysis.centreGrain > 4.5, `centre ${analysis.centreGrain}`);
  assert.ok(analysis.borderGrain < 0.5, `border ${analysis.borderGrain}`);
  assert.deepEqual(rateScan(analysis), { rating: "grainy", grainyEdges: false });
});

test("grain at the card's edge is flagged even when the centre is clean", () => {
  const analysis = analyzeScan(card({ borderGrain: 30 }));
  assert.ok(analysis.centreGrain < 0.5, `centre ${analysis.centreGrain}`);
  assert.deepEqual(rateScan(analysis), { rating: "grainy", grainyEdges: true });
});

test("edge grain only counts on edges that get a flat-fill bleed", () => {
  const grainyEdges = card({ borderGrain: 30 });
  // Flat fill all round (a normal bordered card): the seam shows.
  assert.equal(rateScan(analyzeScan(grainyEdges, { flatEdges: "all" })).grainyEdges, true);
  // Mirrored bleed (full art): the grain carries on into the bleed.
  const mirrored = analyzeScan(grainyEdges, { flatEdges: "none" });
  assert.equal(mirrored.borderGrain, 0);
  assert.ok(mirrored.edgeGrain > 2, `edge ${mirrored.edgeGrain}`);
  assert.deepEqual(rateScan(mirrored), { rating: "clean", grainyEdges: false });
  // Mirrored with a filled bottom border: only the bottom counts.
  assert.equal(rateScan(analyzeScan(grainyEdges, { flatEdges: "bottom" })).grainyEdges, true);
});

test("a grainy top edge does not matter when only the bottom is flat-filled", () => {
  const width = 240;
  const height = 336;
  const image = card({ width, height });
  let state = 9;
  for (let y = 0; y < Math.floor(height * 0.04); y += 1) {
    for (let x = 0; x < width; x += 1) {
      state = (state * 1103515245 + 12345) >>> 0;
      if (state % 10 < 3) image.data[(y * width + x) * 4] = image.data[(y * width + x) * 4 + 1] = image.data[(y * width + x) * 4 + 2] = 60;
    }
  }
  assert.equal(rateScan(analyzeScan(image, { flatEdges: "bottom" })).grainyEdges, false);
  assert.equal(rateScan(analyzeScan(image, { flatEdges: "all" })).grainyEdges, true);
});

test("rates on the calibrated thresholds", () => {
  // Flumph AFR: clean to the eye, a little grain in the art.
  assert.equal(rateScan({ borderGrain: 0.36, centreGrain: 2.17 }).rating, "light");
  // Arcane Signet SLD #916: full art, grain hidden by busy art; its bottom
  // edge is clean enough for the bottom fill.
  assert.deepEqual(rateScan({ borderGrain: 1.35, centreGrain: 5.08 }), {
    rating: "light",
    grainyEdges: false,
  });
  // Sheoldred, the Apocalypse DMU #435: speckled everywhere.
  assert.deepEqual(rateScan({ borderGrain: 2.21, centreGrain: 6.73 }), {
    rating: "grainy",
    grainyEdges: true,
  });
  assert.equal(rateScan({ borderGrain: 0.07, centreGrain: 0.32 }).rating, "clean");
  assert.ok(grainScore({ borderGrain: 1, centreGrain: 1 }) > grainScore({ borderGrain: 0, centreGrain: 2.5 }));
});

test("badges ignore resolution and only distrust placeholders before checking", () => {
  assert.equal(scanQuality({ image_status: "lowres" }).level, "pending");
  assert.equal(scanQuality({ image_status: "placeholder" }).level, "none");
  const grainyEdges = measuredQuality(
    { image_status: "highres_scan" },
    { rating: "grainy", grainyEdges: true },
    { borderGrain: 3.37, centreGrain: 6.73 },
  );
  assert.equal(grainyEdges.label, "Grainy edges");
  assert.match(grainyEdges.hint, /edge 3\.4, centre 6\.7/);
  assert.match(grainyEdges.hint, /flat fill/);
  assert.match(
    measuredQuality({}, { rating: "clean", grainyEdges: false }, {
      borderGrain: 0,
      edgeGrain: 3,
      centreGrain: 0.3,
      flatEdges: "none",
    }).hint,
    /mirrors the art, so edge grain carries on/,
  );
  assert.equal(
    measuredQuality({}, { rating: "light", grainyEdges: false }, { borderGrain: 0.4, centreGrain: 2.2 }).level,
    "high",
  );
});

test("checks same-language printings first and skips unusable images", () => {
  const current = { id: "a", lang: "en" };
  const printings = [
    current,
    { id: "b", lang: "ja" },
    { id: "c", lang: "en", image_status: "placeholder" },
    { id: "d", lang: "en" },
    { id: "e", lang: "en" },
  ];
  assert.deepEqual(
    cleanerPrintingCandidates(current, printings).map(({ id }) => id),
    ["d", "e", "b"],
  );
  assert.equal(cleanerPrintingCandidates(current, printings, 1).length, 1);
});
