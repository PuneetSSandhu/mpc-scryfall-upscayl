// Fills marks (such as a line of small print) that sit on a solid or nearly
// solid part of a card image, using the colour around them. A region over
// artwork or a textured frame is left untouched.
//
// `region` is where to look. Inside a search area (the region plus a margin)
// every pixel is either background, close to the area's dominant colour, or
// part of a mark. A mark is filled only when it overlaps the region and is
// surrounded by background within the search area. A mark that runs out of
// the search area belongs to something larger, such as a text box, a frame
// edge or artwork, and is kept. So the region may be generous, and may even
// overlap neighbouring elements, without damaging them.
//
// Filled pixels are inpainted from the background around them, layer by layer
// from the outside in, so gradients and tints continue through the fill.
//
// `pixels` is ImageData-like ({ width, height, data } with RGBA bytes) and is
// changed in place. `region` is { x, y, width, height } in pixels; fractions
// are allowed, and every pixel the rectangle touches is part of it.

// Largest per-channel difference from the background colour that still counts
// as background (the same allowance as the solid-edge test used for bleed).
const DEFAULT_TOLERANCE = 24;
// Share of the region that must be background. Small print covers far less;
// a region that is mostly something else is treated as artwork.
const DEFAULT_MIN_REGION_MATCH = 0.6;
// Background pixels must be smooth: 90% of them may differ from the
// background colour by at most this much per channel. Plain borders vary by a
// few levels; textured frames and artwork vary far more.
const DEFAULT_MAX_NOISE = 12;
// Default margin around the region, as a share of its shorter side.
const MARGIN_SHARE = 0.15;
// Default halo, as a share of the margin: background pixels this close to a
// filled mark are refilled too, so faint antialiased edges do not remain.
const HALO_SHARE = 0.2;
// Pixels more transparent than this (such as uncorrected round corners) are
// never background.
const MIN_ALPHA = 128;

const NEIGHBOURS = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1],
];

// Per-channel median of the rectangle, using 256-bin histograms.
function medianColor({ width, data }, left, top, right, bottom) {
  const histograms = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let count = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const offset = (y * width + x) * 4;
      if (data[offset + 3] < MIN_ALPHA) continue;
      histograms[0][data[offset]] += 1;
      histograms[1][data[offset + 1]] += 1;
      histograms[2][data[offset + 2]] += 1;
      count += 1;
    }
  }
  if (count === 0) return null;
  const middle = Math.floor(count / 2);
  return histograms.map((histogram) => {
    let seen = 0;
    for (let value = 0; value < 256; value += 1) {
      seen += histogram[value];
      if (seen > middle) return value;
    }
    return 255;
  });
}

// Largest per-channel difference from `color`, or Infinity when transparent.
function deviation(data, offset, color) {
  if (data[offset + 3] < MIN_ALPHA) return Infinity;
  return Math.max(
    Math.abs(data[offset] - color[0]),
    Math.abs(data[offset + 1] - color[1]),
    Math.abs(data[offset + 2] - color[2]),
  );
}

// Fills the marks in `region` that sit on a solid background. Returns
// { filled: true, color, filledPixels } with the background colour, or leaves
// the image unchanged and returns { filled: false, reason }, where reason is
// "outside-image", "region-not-solid" (artwork, texture or another colour)
// or "nothing-to-fill" (the region is already plain background).
//
// Options: `tolerance` (per-channel, 0–255), `minRegionMatch` (share, 0–1),
// `maxNoise` (per-channel, 0–255), `margin` (pixels searched around the
// region; defaults to 15% of its shorter side, at least 2) and `halo`
// (pixels refilled around each mark; defaults to 20% of the margin, at
// least 1). Scale `margin` and `halo` with the image when calling at a
// different resolution.
export function fillSolidRegion(pixels, region, options = {}) {
  const { width, height, data } = pixels;
  const {
    tolerance = DEFAULT_TOLERANCE,
    minRegionMatch = DEFAULT_MIN_REGION_MATCH,
    maxNoise = DEFAULT_MAX_NOISE,
  } = options;
  const x0 = Math.max(0, Math.floor(region.x));
  const y0 = Math.max(0, Math.floor(region.y));
  const x1 = Math.min(width, Math.ceil(region.x + region.width));
  const y1 = Math.min(height, Math.ceil(region.y + region.height));
  if (x1 <= x0 || y1 <= y0) return { filled: false, reason: "outside-image" };

  const margin = Math.max(1, Math.round(
    options.margin ?? Math.max(2, Math.min(x1 - x0, y1 - y0) * MARGIN_SHARE),
  ));
  const halo = Math.max(0, Math.round(options.halo ?? Math.max(1, margin * HALO_SHARE)));
  // The search area, and helpers to address it.
  const left = Math.max(0, x0 - margin);
  const top = Math.max(0, y0 - margin);
  const right = Math.min(width, x1 + margin);
  const bottom = Math.min(height, y1 + margin);
  const areaWidth = right - left;
  const areaHeight = bottom - top;
  const areaSize = areaWidth * areaHeight;
  const imageOffset = (index) =>
    ((top + Math.floor(index / areaWidth)) * width + left + (index % areaWidth)) * 4;
  const inRegion = (index) => {
    const x = left + (index % areaWidth);
    const y = top + Math.floor(index / areaWidth);
    return x >= x0 && x < x1 && y >= y0 && y < y1;
  };

  const color = medianColor(pixels, left, top, right, bottom);
  if (!color) return { filled: false, reason: "region-not-solid" };

  // Classify the search area and test the region against the background.
  const isBackground = new Uint8Array(areaSize);
  const differences = new Uint8Array(areaSize);
  let regionBackground = 0;
  for (let index = 0; index < areaSize; index += 1) {
    const difference = deviation(data, imageOffset(index), color);
    if (difference > tolerance) continue;
    isBackground[index] = 1;
    differences[index] = difference;
    if (inRegion(index)) regionBackground += 1;
  }
  if (regionBackground / ((x1 - x0) * (y1 - y0)) < minRegionMatch) {
    return { filled: false, reason: "region-not-solid" };
  }
  // Grain is measured on background well clear of any mark, so neither the
  // antialiased edges of small print nor the halo an upscaler draws around it
  // make a plain border look textured. `distance` counts steps from the
  // nearest mark, up to the margin.
  const distance = new Uint16Array(areaSize).fill(margin + 1);
  let frontier = [];
  for (let index = 0; index < areaSize; index += 1) {
    if (!isBackground[index]) {
      distance[index] = 0;
      frontier.push(index);
    }
  }
  for (let step = 1; step <= margin && frontier.length > 0; step += 1) {
    const next = [];
    for (const index of frontier) {
      const x = index % areaWidth;
      const y = Math.floor(index / areaWidth);
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= areaWidth || ny >= areaHeight) continue;
        const neighbour = ny * areaWidth + nx;
        if (distance[neighbour] <= step) continue;
        distance[neighbour] = step;
        next.push(neighbour);
      }
    }
    frontier = next;
  }
  const grainAt = (minimumDistance) => {
    const histogram = new Uint32Array(tolerance + 1);
    let sampled = 0;
    for (let index = 0; index < areaSize; index += 1) {
      if (!isBackground[index] || distance[index] < minimumDistance) continue;
      histogram[differences[index]] += 1;
      sampled += 1;
    }
    if (sampled === 0) return null;
    let seen = 0;
    let level = 0;
    while (level < tolerance && (seen += histogram[level]) < sampled * 0.9) level += 1;
    return level;
  };
  // Dense marks may leave no background that far away; then use what is
  // clear of the marks' immediate edges.
  const noise = grainAt(margin + 1) ?? grainAt(2) ?? 0;
  if (noise > maxNoise) return { filled: false, reason: "region-not-solid" };

  // Group the other pixels into 8-connected marks; keep the ones that overlap
  // the region and stay clear of the search area's edge.
  const toFill = new Uint8Array(areaSize);
  const component = new Int32Array(areaSize).fill(-1);
  const stack = [];
  let filledPixels = 0;
  for (let start = 0; start < areaSize; start += 1) {
    if (isBackground[start] || component[start] !== -1) continue;
    const members = [];
    let touchesEdge = false;
    let overlapsRegion = false;
    component[start] = start;
    stack.push(start);
    while (stack.length > 0) {
      const index = stack.pop();
      members.push(index);
      const x = index % areaWidth;
      const y = Math.floor(index / areaWidth);
      if (x === 0 || y === 0 || x === areaWidth - 1 || y === areaHeight - 1) touchesEdge = true;
      if (!overlapsRegion && inRegion(index)) overlapsRegion = true;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= areaWidth || ny >= areaHeight) continue;
        const next = ny * areaWidth + nx;
        if (isBackground[next] || component[next] !== -1) continue;
        component[next] = start;
        stack.push(next);
      }
    }
    if (overlapsRegion && !touchesEdge) {
      for (const index of members) toFill[index] = 1;
      filledPixels += members.length;
    }
  }
  if (filledPixels === 0) return { filled: false, reason: "nothing-to-fill" };

  // Grow each filled mark into the background: always by `halo` pixels, then
  // up to the margin through pixels that stand out from the background's own
  // grain, such as compression ringing around small print. On a clean border
  // the growth stops right after the halo.
  const haloLimit = Math.max(halo, margin);
  let ring = [];
  for (let index = 0; index < areaSize; index += 1) if (toFill[index]) ring.push(index);
  for (let step = 0; step < haloLimit && ring.length > 0; step += 1) {
    const grown = [];
    for (const index of ring) {
      const x = index % areaWidth;
      const y = Math.floor(index / areaWidth);
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx <= 0 || ny <= 0 || nx >= areaWidth - 1 || ny >= areaHeight - 1) continue;
        const next = ny * areaWidth + nx;
        if (!isBackground[next] || toFill[next]) continue;
        if (step >= halo && differences[next] <= noise) continue;
        toFill[next] = 1;
        grown.push(next);
      }
    }
    filledPixels += grown.length;
    ring = grown;
  }

  // Each filled pixel takes the mean of the untouched background within
  // `margin` pixels (widening the window if none is that close). Averaging a
  // whole neighbourhood follows gentle gradients without copying the faint
  // artefacts right next to each mark. Summed-area tables keep it linear.
  const stride = areaWidth + 1;
  const sums = new Float64Array(stride * (areaHeight + 1) * 4);
  for (let y = 0; y < areaHeight; y += 1) {
    let red = 0;
    let green = 0;
    let blue = 0;
    let count = 0;
    for (let x = 0; x < areaWidth; x += 1) {
      const index = y * areaWidth + x;
      if (isBackground[index] && !toFill[index]) {
        const offset = imageOffset(index);
        red += data[offset];
        green += data[offset + 1];
        blue += data[offset + 2];
        count += 1;
      }
      const cell = ((y + 1) * stride + x + 1) * 4;
      const above = (y * stride + x + 1) * 4;
      sums[cell] = sums[above] + red;
      sums[cell + 1] = sums[above + 1] + green;
      sums[cell + 2] = sums[above + 2] + blue;
      sums[cell + 3] = sums[above + 3] + count;
    }
  }
  const windowTotal = (x, y, radius, channel) => {
    const xa = Math.max(0, x - radius);
    const ya = Math.max(0, y - radius);
    const xb = Math.min(areaWidth, x + radius + 1);
    const yb = Math.min(areaHeight, y + radius + 1);
    return sums[(yb * stride + xb) * 4 + channel] - sums[(ya * stride + xb) * 4 + channel] -
      sums[(yb * stride + xa) * 4 + channel] + sums[(ya * stride + xa) * 4 + channel];
  };
  const widest = Math.max(areaWidth, areaHeight);
  const fills = [];
  for (let index = 0; index < areaSize; index += 1) {
    if (!toFill[index]) continue;
    const x = index % areaWidth;
    const y = Math.floor(index / areaWidth);
    let fill = color;
    for (let radius = margin; radius <= widest * 2; radius *= 2) {
      const count = windowTotal(x, y, radius, 3);
      if (count === 0) continue;
      fill = [0, 1, 2].map((channel) => windowTotal(x, y, radius, channel) / count);
      break;
    }
    fills.push([index, fill]);
  }
  for (const [index, fill] of fills) {
    const offset = imageOffset(index);
    data[offset] = Math.round(fill[0]);
    data[offset + 1] = Math.round(fill[1]);
    data[offset + 2] = Math.round(fill[2]);
    data[offset + 3] = 255;
  }
  return { filled: true, color, filledPixels };
}
