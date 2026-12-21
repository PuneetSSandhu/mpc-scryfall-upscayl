// Finds the security stamp in a card image and paints over it with the
// colours right around it.
//
// Scryfall's digital renders all print the stamp in the same place, but
// photographed cards, where foil stamps are applied separately, are off by up
// to a few millimetres. So the known outline is first lined up with the image:
// the best position is the one where the pixels just inside the outline differ
// most from those just outside, all the way round. When no position has such
// an edge the image shows no stamp, and it is left alone.
//
// All measurements are in card units: pixels of a 744-pixel-wide card scan.

import { securityStampOutline, STAMP_CARD_WIDTH } from "./security-stamp.mjs?v=11";

const SEARCH_AREA = { left: 312, top: 910, right: 432, bottom: 1010 };
// How far the stamp may be from its usual place, and how much its size may vary.
const MAX_SHIFT = { x: 14, y: 10 };
const SCALES = [0.94, 1, 1.06];
// Colour differences beyond this do not make an edge any clearer, so one
// glaring stretch cannot outweigh the rest of the outline.
const EDGE_CAP = 48;
// Share of the outline that must show an edge for a stamp to be present.
const EDGE_VISIBLE = 14;
const MIN_EDGE_SHARE = 0.8;
// The usual place is right unless another fits clearly better.
const SHIFT_PENALTY = 0.35;
// An oval foil over a printed triangle fits about as well as the triangle
// does; on a plain triangle an oval fits far worse (9 or more points).
const FOIL_MARGIN = 4;
// The fill covers this much beyond the outline (soft edges and the halo the
// upscaler draws), and takes its colours from just outside that.
const COVER = 1.6;
// Foils stuck on by hand run slightly larger than the printed outline.
const FOIL_COVER = 2.8;
// Distances beyond the cover at which the surrounding colours are read.
const RING = [1, 2];
const FEATHER = 0.8;

// Reduces the area to a small RGB grid at `density` cells per card unit, so
// detection costs the same at every print resolution.
function createSampler({ width, height, data }, unit, density = 2) {
  const step = unit / density;
  const columns = Math.max(1, Math.floor(width / step));
  const rows = Math.max(1, Math.floor(height / step));
  const grid = new Float32Array(columns * rows * 3);
  for (let row = 0; row < rows; row += 1) {
    const top = Math.floor(row * step);
    const bottom = Math.min(height, Math.max(top + 1, Math.floor((row + 1) * step)));
    for (let column = 0; column < columns; column += 1) {
      const left = Math.floor(column * step);
      const right = Math.min(width, Math.max(left + 1, Math.floor((column + 1) * step)));
      const cell = (row * columns + column) * 3;
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * width + x) * 4;
          for (let channel = 0; channel < 3; channel += 1) {
            grid[cell + channel] += data[offset + channel];
          }
        }
      }
      const count = (bottom - top) * (right - left);
      for (let channel = 0; channel < 3; channel += 1) grid[cell + channel] /= count;
    }
  }
  // Offset into `grid` of the cell at a position in card units.
  const cellAt = (x, y) => {
    const column = Math.min(columns - 1, Math.max(0, Math.floor(x * density)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(y * density)));
    return (row * columns + column) * 3;
  };
  return { grid, cellAt };
}

// How clearly the outline at this placement separates inside from outside.
function scorePlacement({ grid, cellAt }, outline, dx, dy, scale) {
  let total = 0;
  let visible = 0;
  for (const point of outline.points) {
    const x = outline.centerX + dx + point.x * scale;
    const y = outline.centerY + dy + point.y * scale;
    const inside = cellAt(x - point.nx * 1.5, y - point.ny * 1.5);
    const outside = cellAt(x + point.nx * 1.5, y + point.ny * 1.5);
    const difference = Math.max(
      Math.abs(grid[inside] - grid[outside]),
      Math.abs(grid[inside + 1] - grid[outside + 1]),
      Math.abs(grid[inside + 2] - grid[outside + 2]),
    );
    total += Math.min(EDGE_CAP, difference);
    if (difference >= EDGE_VISIBLE) visible += 1;
  }
  const count = outline.points.length;
  return { score: total / count, edgeShare: visible / count };
}

function locate(sampler, outline) {
  let best = null;
  const scales = outline.sizes.flatMap((size) =>
    SCALES.map((stretch) => ({ scale: size * stretch, stretched: stretch !== 1 })));
  for (const { scale, stretched } of scales) {
    for (let dy = -MAX_SHIFT.y; dy <= MAX_SHIFT.y; dy += 1) {
      for (let dx = -MAX_SHIFT.x; dx <= MAX_SHIFT.x; dx += 1) {
        const fit = scorePlacement(sampler, outline, dx, dy, scale);
        const penalty = SHIFT_PENALTY * (Math.hypot(dx, dy) + (stretched ? 3 : 0));
        const rank = fit.score - penalty;
        if (!best || rank > best.rank) best = { ...fit, rank, dx, dy, scale };
      }
    }
  }
  return best;
}

// Paints over the outline at `placement`. Every pixel blends the colours
// found around the stamp, nearest first, so a gradient, texture or artwork
// behind the stamp continues through it.
function paintOver({ width, height, data }, unit, sampler, outline, placement, { foil, pocket }) {
  const cover = foil ? FOIL_COVER : COVER;
  const centerX = outline.centerX + placement.dx;
  const centerY = outline.centerY + placement.dy;
  // A foil cut short fits best a little too small; cover its full width.
  const scale = foil ? Math.max(placement.scale, outline.sizes[0]) : placement.scale;
  const points = (foil ? outline.foilHull : outline.hull).map((point) => ({
    x: centerX + point.x * scale,
    y: centerY + point.y * scale,
    nx: point.nx,
    ny: point.ny,
  }));
  let ring = points.map(({ x, y, nx, ny }) => {
    const color = [0, 0, 0];
    for (const gap of RING) {
      const distance = cover + gap;
      const cell = sampler.cellAt(x + nx * distance, y + ny * distance);
      for (let channel = 0; channel < 3; channel += 1) {
        color[channel] += sampler.grid[cell + channel] / RING.length;
      }
    }
    return { x: x + nx * (cover + RING[0]), y: y + ny * (cover + RING[0]), color };
  });
  // Where the stamp sits in a plain pocket, a frame line touching the ring
  // must not bleed into the fill.
  const typical = [0, 1, 2].map((channel) => {
    const values = ring.map(({ color }) => color[channel]).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  });
  const isTypical = ({ color }) =>
    color.every((value, channel) => Math.abs(value - typical[channel]) <= 24);
  if (ring.filter(isTypical).length >= ring.length * 0.5) {
    // Frame lines only come close to the stamp's upper half; a different
    // colour lower down is part of the background, such as a gradient.
    // In a pocket of the frame the line may be on any side.
    ring = ring.filter((sample) => (!pocket && sample.y >= centerY) || isTypical(sample));
  } else {
    // Over artwork, the frame line that arches above the stamp is the only
    // thing known not to belong there; use the sides and what is below.
    ring = ring.filter((sample, index) => points[index].ny > -0.1);
  }

  const reach = cover + FEATHER;
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const left = Math.max(0, Math.floor((Math.min(...xs) - reach) * unit));
  const right = Math.min(width, Math.ceil((Math.max(...xs) + reach) * unit));
  const top = Math.max(0, Math.floor((Math.min(...ys) - reach) * unit));
  const bottom = Math.min(height, Math.ceil((Math.max(...ys) + reach) * unit));
  for (let py = top; py < bottom; py += 1) {
    const y = (py + 0.5) / unit;
    for (let px = left; px < right; px += 1) {
      const x = (px + 0.5) / unit;
      // Distance outside the (convex) outline; negative inside.
      let distance = -Infinity;
      for (const point of points) {
        distance = Math.max(distance, (x - point.x) * point.nx + (y - point.y) * point.ny);
      }
      const opacity = Math.min(1, (reach - distance) / FEATHER);
      if (opacity <= 0) continue;
      let red = 0;
      let green = 0;
      let blue = 0;
      let weights = 0;
      for (const sample of ring) {
        const squared = (x - sample.x) ** 2 + (y - sample.y) ** 2 + 0.5;
        const weight = 1 / (squared * squared);
        red += sample.color[0] * weight;
        green += sample.color[1] * weight;
        blue += sample.color[2] * weight;
        weights += weight;
      }
      const offset = (py * width + px) * 4;
      data[offset] += (red / weights - data[offset]) * opacity;
      data[offset + 1] += (green / weights - data[offset + 1]) * opacity;
      data[offset + 2] += (blue / weights - data[offset + 2]) * opacity;
    }
  }
}

// The part of the image removeSecurityStamp() needs, in whole pixels, for a
// card occupying `cardBox` ({ x, y, width, height }): room for every shape,
// wherever it may have shifted to.
export function stampSearchArea(cardBox, imageWidth, imageHeight) {
  const unit = cardBox.width / STAMP_CARD_WIDTH;
  const left = Math.max(0, Math.floor(cardBox.x + SEARCH_AREA.left * unit));
  const top = Math.max(0, Math.floor(cardBox.y + SEARCH_AREA.top * unit));
  const right = Math.min(imageWidth, Math.ceil(cardBox.x + SEARCH_AREA.right * unit));
  const bottom = Math.min(imageHeight, Math.ceil(cardBox.y + SEARCH_AREA.bottom * unit));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// Paints over the stamp of this `kind` (one of STAMP_KINDS). `pixels` is
// ImageData-like and changed in place; `cardBox` is the card's position in it
// and may extend beyond it. Returns the placements painted, none when the
// image shows no stamp.
export function removeSecurityStamp(pixels, cardBox, kind) {
  const unit = cardBox.width / STAMP_CARD_WIDTH;
  const toLocal = (outline) => ({
    ...outline,
    centerX: outline.centerX + cardBox.x / unit,
    centerY: outline.centerY + cardBox.y / unit,
  });
  const sampler = createSampler(pixels, unit);
  const find = (shape) => {
    const outline = toLocal(securityStampOutline(shape));
    const placement = locate(sampler, outline);
    return { shape, outline, placement, found: placement.edgeShare >= MIN_EDGE_SHARE };
  };
  const usual = find(kind);
  let stamps = usual.found ? [usual] : [];
  if (kind === "circle") {
    usual.foil = true;
    usual.pocket = true;
    // Scryfall lists a few prints with the usual oval as having a circle.
    const oval = find("oval");
    if (oval.found && (!usual.found || oval.placement.score > usual.placement.score)) {
      stamps = [oval];
    }
  }
  // The small acorn is a foil with plenty of room around it.
  if (kind === "acorn" && usual.placement.scale < 0.9) usual.foil = true;
  if (kind === "triangle") {
    // Some promos carry an oval foil stuck over the printed triangle, whose
    // top still shows. The triangle is print, so it is in its usual place.
    const oval = find("oval");
    if (oval.found && oval.placement.score >= usual.placement.score - FOIL_MARGIN) {
      stamps = [{ ...oval, foil: true }, { ...usual, placement: { dx: 0, dy: 0, scale: 1 } }];
    }
  }
  return stamps.map(({ shape, outline, placement, foil = false, pocket = false }, index) => {
    const colors = index === 0 ? sampler : createSampler(pixels, unit);
    paintOver(pixels, unit, colors, outline, placement, { foil, pocket });
    const { dx, dy, scale } = placement;
    return { shape, dx, dy, scale };
  });
}
