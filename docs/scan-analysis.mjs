// Measures how clean a card scan's surface is: whether its flat areas (the
// border, the text box, skies and backgrounds) are smooth colour or covered
// in grain, speckle and print texture.
//
// This is not about resolution; AI upscaling handles that. It is about what
// upscaling cannot fix. Grain in the art and text box looks bad enlarged, and
// grain at the card's edge sits next to a smooth, extended bleed, leaving a
// visible seam between the bleed and the original card.
//
// Method: a 3×3 median filter keeps real edges (linework, lettering) and
// removes isolated specks, so the difference between the image and its
// median is the grain. It is averaged over flat pixels only, those with no
// real edge nearby, so busy artwork does not count as grain.

// A pixel is flat when its 5×5 neighbourhood in the median image spans less
// than this many levels.
const FLAT_RANGE = 12;
const MIN_ALPHA = 250;

// The band at the card's edge that meets the bleed, and the centre with the
// art and text box, as shares of the card's width and height.
const BORDER_X = 0.05;
const BORDER_Y = 0.04;
const CENTRE_INSET = 0.08;

// Where the bleed is a flat fill, grain at the card's edge meets perfectly
// smooth bleed and shows as a seam. Where it is a mirror of the card's own
// edge (full-art cards), the grain carries on into the bleed and no seam
// forms, so edge grain there does not count. `flatEdges` says which edges
// get a flat fill: "all", "bottom" (a mirrored card whose solid, curving
// bottom border is filled), or "none".
const LOWER_SIDE = 0.76;

// Calibrated on Scryfall PNGs (mean grain, 0-255 levels) and on cards judged
// by eye after preparing:
//   edges that meet a flat bleed: Sheoldred, the Apocalypse DMU #435 (bad:
//     speckled bottom edge against the bottom fill) 2.21; Arcane Signet
//     SLD #916 (fine) 1.35; every other sample 1.19 or less.
//   centre: cards printed from digital files 0.24-0.57; Flumph AFR (fine)
//     2.17; Arcane Signet SLD #916 (fine: busy art hides its grain) 5.08;
//     older print scans 2.98-6.75; Sheoldred DMU #435 (bad) 6.73.
export const GRAINY_BORDER = 2;
export const CLEAN_CENTRE = 1.2;
export const GRAINY_CENTRE = 6;

function toLuma({ data, width, height }) {
  const luma = new Float32Array(width * height);
  const opaque = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < luma.length; i += 1, p += 4) {
    luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    opaque[i] = data[p + 3] >= MIN_ALPHA ? 1 : 0;
  }
  return { luma, opaque };
}

function median3(luma, width, height) {
  const out = new Float32Array(luma);
  const window = new Float32Array(9);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const row = (y + dy) * width + x;
        window[k++] = luma[row - 1];
        window[k++] = luma[row];
        window[k++] = luma[row + 1];
      }
      for (let i = 1; i < 9; i += 1) {
        const v = window[i];
        let j = i - 1;
        while (j >= 0 && window[j] > v) {
          window[j + 1] = window[j];
          j -= 1;
        }
        window[j + 1] = v;
      }
      out[y * width + x] = window[4];
    }
  }
  return out;
}

function edgeOf(u, v) {
  if (v > 1 - BORDER_Y) return "bottom";
  if (v < BORDER_Y) return "top";
  if (u < BORDER_X || u > 1 - BORDER_X) return v > LOWER_SIDE ? "lowerSide" : "side";
  return null;
}

// Edges grouped as they meet the bleed. A seam along any one of them shows,
// so the grainiest group decides, not an average over all of them.
const FLAT_EDGES = {
  all: [["top"], ["bottom"], ["side", "lowerSide"]],
  // The fill meets the card along its bottom edge; up the sides it stays
  // close to the corners, where the card is the same solid border.
  bottom: [["bottom"]],
  none: [],
};

export function analyzeScan(image, { flatEdges = "all" } = {}) {
  const { width, height } = image;
  const { luma, opaque } = toLuma(image);
  const median = median3(luma, width, height);
  // Per region: [grain sum over flat pixels, flat pixels].
  const totals = {
    top: [0, 0],
    bottom: [0, 0],
    side: [0, 0],
    lowerSide: [0, 0],
    centre: [0, 0],
  };
  for (let y = 2; y < height - 2; y += 1) {
    const v = y / height;
    for (let x = 2; x < width - 2; x += 1) {
      const i = y * width + x;
      if (!opaque[i]) continue;
      const u = x / width;
      const edge = edgeOf(u, v);
      const inCentre =
        u > CENTRE_INSET && u < 1 - CENTRE_INSET && v > CENTRE_INSET && v < 1 - CENTRE_INSET;
      if (!edge && !inCentre) continue;
      let low = 255;
      let high = 0;
      for (let dy = -2; dy <= 2; dy += 2) {
        for (let dx = -2; dx <= 2; dx += 2) {
          const value = median[i + dy * width + dx];
          if (value < low) low = value;
          if (value > high) high = value;
        }
      }
      if (high - low >= FLAT_RANGE) continue;
      const total = edge ? totals[edge] : totals.centre;
      total[0] += Math.abs(luma[i] - median[i]);
      total[1] += 1;
    }
  }
  const mean = (names) => {
    let sum = 0;
    let count = 0;
    for (const name of names) {
      sum += totals[name][0];
      count += totals[name][1];
    }
    return count ? sum / count : 0;
  };
  const grainiest = (groups) => Math.max(0, ...groups.map(mean));
  return {
    // Grain on the grainiest edge that meets a flat bleed: what decides a seam.
    borderGrain: grainiest(FLAT_EDGES[flatEdges] || FLAT_EDGES.all),
    // The same over all four edges, whatever the bleed; for information.
    edgeGrain: grainiest(FLAT_EDGES.all),
    centreGrain: mean(["centre"]),
    flatEdges,
  };
}

// "clean", "light" (a little grain, fine to print), or "grainy"; and whether
// the edge is grainy enough to show a seam against the bleed.
export function rateScan({ borderGrain, centreGrain }) {
  const grainyEdges = borderGrain >= GRAINY_BORDER;
  const rating = centreGrain >= GRAINY_CENTRE || grainyEdges
    ? "grainy"
    : centreGrain >= CLEAN_CENTRE
      ? "light"
      : "clean";
  return { rating, grainyEdges };
}

// One number for comparing printings: lower is cleaner. Edge grain counts
// double, since a seam against the bleed is the more visible flaw.
export function grainScore({ borderGrain, centreGrain }) {
  return centreGrain + 2 * borderGrain;
}
