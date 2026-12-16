// Bottom-border fill for full-art and extended-art cards whose mirrored bleed
// would otherwise show reflected artwork under a solid bottom border. It runs
// on the finished print image, so every size is relative to the card's
// position in that image (`card` = { x, y, width, height } in pixels, fractions
// allowed) and the curve has the same shape at every print resolution.

// The fill reaches the card's side edge this far above the card's bottom...
const SIDE_FILL_HEIGHT = 0.24;
// ...and starts this many bleed-widths higher at the outer edge of the bleed.
const CURVE_RISE_IN_BLEED_WIDTHS = 4;
// Supersampling per axis for antialiased edges.
const SAMPLES = 4;

// Per-channel median over a pixel rectangle, using 256-bin histograms so large
// print-resolution regions stay cheap. Returns null when no pixel qualifies.
export function medianColor({ width, height, data }, left, top, right, bottom, minAlpha = 0) {
  const x0 = Math.max(0, Math.round(left));
  const x1 = Math.min(width, Math.round(right));
  const y0 = Math.max(0, Math.round(top));
  const y1 = Math.min(height, Math.round(bottom));
  const histograms = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const offset = (y * width + x) * 4;
      if (data[offset + 3] < minAlpha) continue;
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

// Colour of the card's own bottom border: the median of its lowest 2% of rows,
// ignoring the outer 10% on each side.
export function bottomBorderColor(pixels, card) {
  const rows = Math.max(4, card.height * 0.02);
  const bottom = card.y + card.height;
  return medianColor(
    pixels,
    card.x + card.width * 0.1,
    bottom - rows,
    card.x + card.width * 0.9,
    bottom,
    128,
  ) || [0, 0, 0];
}

// Highest image row the fill can touch, for callers that pass only a band.
export function bottomBorderTop(card) {
  return card.y + card.height * (1 - SIDE_FILL_HEIGHT) - card.x * CURVE_RISE_IN_BLEED_WIDTHS;
}

// Fills the bottom bleed with `color`, and the side bleed below a curve that
// starts high at the outer edge and meets the card edge SIDE_FILL_HEIGHT above
// its bottom. Only the bleed changes; the card area is never touched.
// `pixels` may be a horizontal band of the image: give `card.y` relative to it.
export function fillBottomBorder({ width, height, data }, card, color) {
  const cardLeft = card.x;
  const cardRight = card.x + card.width;
  const cardBottom = card.y + card.height;
  const sideTop = cardBottom - card.height * SIDE_FILL_HEIGHT;
  const rise = cardLeft * CURVE_RISE_IN_BLEED_WIDTHS;
  const leftRun = Math.max(1e-6, cardLeft);
  const rightRun = Math.max(1e-6, width - cardRight);
  const curveY = (distance, run) => {
    const progress = Math.min(1, distance / run);
    return sideTop - rise + rise * progress * progress;
  };
  const isFilled = (x, y) => {
    if (y >= cardBottom) return true;
    if (x < cardLeft) return y >= curveY(x, leftRun);
    if (x >= cardRight) return y >= curveY(width - x, rightRun);
    return false;
  };
  const coverage = (x, y) => {
    let covered = 0;
    for (let sampleY = 0; sampleY < SAMPLES; sampleY += 1) {
      const subY = y + (sampleY + 0.5) / SAMPLES;
      for (let sampleX = 0; sampleX < SAMPLES; sampleX += 1) {
        if (isFilled(x + (sampleX + 0.5) / SAMPLES, subY)) covered += 1;
      }
    }
    return covered / (SAMPLES * SAMPLES);
  };
  const blend = (x, y, amount) => {
    if (amount === 0) return;
    const offset = (y * width + x) * 4;
    for (let channel = 0; channel < 3; channel += 1) {
      data[offset + channel] =
        data[offset + channel] * (1 - amount) + color[channel] * amount;
    }
    data[offset + 3] = data[offset + 3] * (1 - amount) + 255 * amount;
  };

  const leftColumns = Math.min(width, Math.ceil(cardLeft));
  const rightStart = Math.max(leftColumns, Math.floor(cardRight));
  const firstRow = Math.max(0, Math.floor(sideTop - rise));
  const solidRow = Math.max(firstRow, Math.ceil(cardBottom));
  for (let y = firstRow; y < Math.min(height, solidRow); y += 1) {
    // The row the card's bottom edge crosses is partly bleed all the way across.
    const crossesBottom = y + 1 > cardBottom;
    for (let x = 0; x < width; x += 1) {
      if (!crossesBottom && x >= leftColumns && x < rightStart) {
        x = rightStart - 1;
        continue;
      }
      blend(x, y, coverage(x, y));
    }
  }
  for (let y = solidRow; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) blend(x, y, 1);
  }
}
