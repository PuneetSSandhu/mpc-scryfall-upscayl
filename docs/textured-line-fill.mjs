// Removes a line of small print (such as a copyright notice) printed on a
// textured frame bar, where fillSolidRegion() refuses because the background
// is not plain.
//
// 1. Text is found by contrast: each pixel's luminance is compared with a
//    wide median of its surroundings, and pixels far lighter or far darker
//    than that (whichever the region has more of) are marks.
// 2. Only the lowest line of text in the region is taken, so an artist line
//    above it is kept, and marks much taller than that line (a power and
//    toughness, a frame edge) are left alone.
// 3. The marks are rebuilt in two layers: the colour is the mean of the clean
//    bar around them, and the grain (the bar minus its local mean) is copied
//    from a clean stretch of the bar just above or below, so the texture
//    continues instead of leaving a smooth stripe.
//
// `pixels` is ImageData-like and is changed in place; `region` is
// { x, y, width, height } in pixels. Give it a search area around the region
// of at least texturedLineMargin(region) on every side.

const MIN_ALPHA = 128;
// Smallest luminance difference from the local median that counts as text.
const MIN_CONTRAST = 28;
// A mark may cover at most this share of the region; more is artwork.
const MAX_MARK_SHARE = 0.35;
// Share of filled pixels that must find a clean grain source.
const MIN_GRAIN_SOURCED = 0.7;

const NEIGHBOURS = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1],
];

// Margin the caller should include around the region.
export function texturedLineMargin(region) {
  return Math.max(4, Math.round(region.height * 0.8));
}

// Median of `values` (0–255) in a square window, by a sliding histogram.
function medianFilter(values, width, height, radius) {
  const result = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  for (let y = 0; y < height; y += 1) {
    histogram.fill(0);
    const ya = Math.max(0, y - radius);
    const yb = Math.min(height - 1, y + radius);
    let count = 0;
    const addColumn = (x, sign) => {
      for (let yy = ya; yy <= yb; yy += 1) histogram[values[yy * width + x]] += sign;
      count += sign * (yb - ya + 1);
    };
    for (let x = 0; x <= Math.min(width - 1, radius); x += 1) addColumn(x, 1);
    for (let x = 0; x < width; x += 1) {
      if (x > 0) {
        if (x + radius < width) addColumn(x + radius, 1);
        if (x - radius - 1 >= 0) addColumn(x - radius - 1, -1);
      }
      const middle = count >> 1;
      let seen = 0;
      let value = 0;
      while (value < 255 && (seen += histogram[value]) <= middle) value += 1;
      result[y * width + x] = value;
    }
  }
  return result;
}

export function fillTexturedLine(pixels, region, options = {}) {
  const { width, height, data } = pixels;
  const x0 = Math.max(0, Math.floor(region.x));
  const y0 = Math.max(0, Math.floor(region.y));
  const x1 = Math.min(width, Math.ceil(region.x + region.width));
  const y1 = Math.min(height, Math.ceil(region.y + region.height));
  if (x1 <= x0 || y1 <= y0) return { filled: false, reason: "outside-image" };
  const margin = options.margin ?? texturedLineMargin(region);
  const left = Math.max(0, x0 - margin);
  const top = Math.max(0, y0 - margin);
  const right = Math.min(width, x1 + margin);
  const bottom = Math.min(height, y1 + margin);
  const aw = right - left;
  const ah = bottom - top;
  const size = aw * ah;
  const offsetOf = (i) => ((top + Math.floor(i / aw)) * width + left + (i % aw)) * 4;

  // Luminance and contrast against a wide median.
  const luma = new Uint8Array(size);
  const opaque = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) {
    const o = offsetOf(i);
    luma[i] = Math.round(0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]);
    opaque[i] = data[o + 3] >= MIN_ALPHA ? 1 : 0;
  }
  const medianRadius = Math.max(3, Math.round((y1 - y0) * 0.5));
  const background = medianFilter(luma, aw, ah, medianRadius);
  const contrast = new Int16Array(size);
  for (let i = 0; i < size; i += 1) contrast[i] = luma[i] - background[i];

  // Threshold from the bar's own grain (median absolute contrast).
  const absHistogram = new Uint32Array(256);
  for (let i = 0; i < size; i += 1) if (opaque[i]) absHistogram[Math.min(255, Math.abs(contrast[i]))] += 1;
  let seen = 0;
  let mad = 0;
  while (mad < 255 && (seen += absHistogram[mad]) < size / 2) mad += 1;
  const threshold = Math.max(MIN_CONTRAST, mad * 5);

  const strong = new Uint8Array(size); // either polarity: never used as clean bar
  for (let i = 0; i < size; i += 1) {
    if (!opaque[i] || Math.abs(contrast[i]) > threshold * 0.6) strong[i] = 1;
  }
  const maxLine = options.maxLineHeight ?? Infinity;
  const minLine = Math.max(2, options.minLineHeight ?? 0);
  const regionWidth = x1 - x0;
  const gap = Math.max(1, Math.round((y1 - y0) * 0.05));

  // Rows of the search area, counted across the region's columns, with rows
  // that are nearly all ink (frame rules) dropped.
  const rowProfile = (isInk) => {
    const rows = new Float64Array(ah);
    for (let y = 0; y < ah; y += 1) {
      for (let x = x0 - left; x < x1 - left; x += 1) rows[y] += isInk(y * aw + x);
      if (rows[y] > regionWidth * 0.6) rows[y] = 0;
    }
    return rows;
  };
  const bandsOf = (rows, limit) => {
    const bands = [];
    for (let y = 0; y < ah; y += 1) {
      if (rows[y] <= limit) continue;
      const last = bands[bands.length - 1];
      if (last && y - last.bottom <= gap) { last.bottom = y; last.mass += rows[y]; }
      else bands.push({ top: y, bottom: y, mass: rows[y] });
    }
    return bands;
  };

  // The small-print line in one polarity (1: light text, -1: dark text).
  const findLine = (sign) => {
    const mark = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) if (opaque[i] && sign * contrast[i] > threshold) mark[i] = 1;
    const rows = rowProfile((i) => mark[i]);
    const peak = Math.max(...rows);
    if (peak < Math.max(3, regionWidth * 0.01)) return { reason: "no-text" };
    // The lowest run of rows that overlaps the region and holds a fair share
    // of the ink. When it is too tall, lines may have merged (soft upscaled
    // edges fill the gap between them), so the rows are cut again higher.
    let line = null;
    for (const level of [0.12, 0.2, 0.3, 0.4]) {
      const bands = bandsOf(rows, peak * level)
        .filter((band) => band.bottom >= y0 - top && band.top < y1 - top);
      if (bands.length === 0) break;
      const heaviest = Math.max(...bands.map((band) => band.mass));
      line = bands.reverse().find((band) => band.mass >= heaviest * 0.25);
      if (line.bottom - line.top + 1 <= maxLine) break;
    }
    if (!line) return { reason: "no-text" };
    const bandTop = line.top;
    const bandBottom = line.bottom;
    const bandHeight = bandBottom - bandTop + 1;
    // A taller line is an artist credit or other large text, never small
    // print; a thinner one is the edge of larger lettering (its shadow, say).
    if (bandHeight > maxLine) return { reason: "line-too-tall", bandHeight };
    if (bandHeight < minLine) return { reason: "line-too-thin", bandHeight };
    // Marks on the line: 8-connected groups in the band, no taller than
    // small print and clear of the search area's edge.
    const toFill = new Uint8Array(size);
    const seen = new Uint8Array(size);
    const slack = Math.ceil(bandHeight * 0.4);
    let filledPixels = 0;
    let tallOnLine = 0;
    for (let start = 0; start < size; start += 1) {
      if (!mark[start] || seen[start]) continue;
      const members = [start];
      seen[start] = 1;
      let minX = aw, maxX = 0, minY = ah, maxY = 0;
      for (let k = 0; k < members.length; k += 1) {
        const i = members[k];
        const x = i % aw;
        const y = Math.floor(i / aw);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        for (const [dx, dy] of NEIGHBOURS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= aw || ny >= ah) continue;
          const n = ny * aw + nx;
          if (mark[n] && !seen[n]) { seen[n] = 1; members.push(n); }
        }
      }
      const inRegion = maxX + left >= x0 && minX + left < x1 && maxY + top >= y0 && minY + top < y1;
      const touchesEdge = minX === 0 || minY === 0 || maxX === aw - 1 || maxY === ah - 1;
      const inBand = minY >= bandTop - slack && maxY <= bandBottom + slack;
      const small = maxY - minY + 1 <= bandHeight * 1.5;
      // Tall, letter-sized ink on the line is larger lettering, such as an
      // artist credit; wide shapes are frame or texture and do not count.
      if (inRegion && !small && maxX - minX + 1 <= bandHeight * 4 &&
          maxY >= bandTop && minY <= bandBottom) {
        tallOnLine += members.length;
      }
      if (!inRegion || touchesEdge || !inBand || !small) continue;
      for (const i of members) toFill[i] = 1;
      filledPixels += members.length;
    }
    if (filledPixels === 0) return { reason: "no-text", bandHeight };
    if (tallOnLine > filledPixels) return { reason: "line-too-tall", bandHeight };
    if (filledPixels > regionWidth * (y1 - y0) * MAX_MARK_SHARE) {
      return { reason: "region-not-text", bandHeight };
    }
    // Faint parts of the same letters (thin strokes, antialiasing) join the
    // marks they touch, within the line.
    const weak = threshold * 0.4;
    let frontier = [];
    for (let i = 0; i < size; i += 1) if (toFill[i]) frontier.push(i);
    while (frontier.length > 0) {
      const next = [];
      for (const i of frontier) {
        const x = i % aw;
        const y = Math.floor(i / aw);
        for (const [dx, dy] of NEIGHBOURS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 1 || nx >= aw - 1 || ny < bandTop - slack || ny > bandBottom + slack) continue;
          if (ny < 1 || ny >= ah - 1) continue;
          const n = ny * aw + nx;
          if (toFill[n] || !opaque[n] || sign * contrast[n] <= weak) continue;
          toFill[n] = 1;
          next.push(n);
        }
      }
      frontier = next;
    }
    // The notice is one run of text: marks split off from it by a wide gap
    // (a power and toughness, its shadow, a stray mark in the texture) are
    // dropped. Gaps between words are far narrower.
    const columns = new Uint32Array(aw);
    for (let i = 0; i < size; i += 1) if (toFill[i]) columns[i % aw] += 1;
    const runs = [];
    const wide = bandHeight * 3;
    for (let x = 0; x < aw; x += 1) {
      if (!columns[x]) continue;
      const last = runs[runs.length - 1];
      if (last && x - last.end <= wide) { last.end = x; last.mass += columns[x]; }
      else runs.push({ start: x, end: x, mass: columns[x] });
    }
    const notice = runs.reduce((best, run) => (run.mass > best.mass ? run : best));
    for (let i = 0; i < size; i += 1) {
      const x = i % aw;
      if (toFill[i] && (x < notice.start || x > notice.end)) toFill[i] = 0;
    }
    // Larger lettering crossing the line (a power and toughness, with its
    // light face and dark shadow) is protected in either polarity: nothing
    // inside its box, widened a little, is filled.
    const ink = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) if (opaque[i] && Math.abs(contrast[i]) > threshold) ink[i] = 1;
    const visited = new Uint8Array(size);
    const pad = Math.max(2, Math.round(bandHeight * 0.3));
    for (let start = 0; start < size; start += 1) {
      if (!ink[start] || visited[start]) continue;
      const members = [start];
      visited[start] = 1;
      let minX = aw, maxX = 0, minY = ah, maxY = 0;
      for (let k = 0; k < members.length; k += 1) {
        const i = members[k];
        const x = i % aw;
        const y = Math.floor(i / aw);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        for (const [dx, dy] of NEIGHBOURS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= aw || ny >= ah) continue;
          const n = ny * aw + nx;
          if (ink[n] && !visited[n]) { visited[n] = 1; members.push(n); }
        }
      }
      // Only shapes that reach into the line from above and keep much of
      // their ink above it: a power and toughness. An artist credit's letters
      // stop above the line; small print merged with texture lies mostly on
      // it.
      const tall = maxY - minY + 1 > bandHeight * 1.5;
      // (A shape ending just above the line counts: its drop shadow, a
      // separate mark, can sit on the line.)
      if (!tall || minY >= bandTop || maxY < bandTop - pad || maxX - minX + 1 > bandHeight * 6) continue;
      const above = members.filter((i) => Math.floor(i / aw) < bandTop).length;
      if (above < members.length * 0.4) continue;
      for (let y = Math.max(0, minY - pad); y <= Math.min(ah - 1, maxY + pad); y += 1) {
        for (let x = Math.max(0, minX - pad); x <= Math.min(aw - 1, maxX + pad); x += 1) {
          toFill[y * aw + x] = 0;
        }
      }
    }
    return { toFill, bandTop, bandBottom, bandHeight, mass: line.mass, sign };
  };

  // Try both polarities; the lower line wins (the notice is the bottom line).
  const found = [findLine(1), findLine(-1)];
  const valid = found.filter((candidate) => candidate.toFill);
  if (valid.length === 0) {
    const reported = found.find((candidate) => candidate.reason !== "no-text") ?? found[0];
    return { filled: false, reason: reported.reason, bandHeight: reported.bandHeight };
  }
  valid.sort((a, b) => b.bandBottom - a.bandBottom || b.mass - a.mass);
  const { toFill, bandTop: bandTopAbs, bandBottom: bandBottomAbs, bandHeight, sign } = valid[0];

  // Grow the marks to cover their soft edges.
  const grow = Math.max(1, Math.round(bandHeight * 0.15));
  let ring = [];
  for (let i = 0; i < size; i += 1) if (toFill[i]) ring.push(i);
  for (let step = 0; step < grow; step += 1) {
    const next = [];
    for (const i of ring) {
      const x = i % aw;
      const y = Math.floor(i / aw);
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 1 || ny < 1 || nx >= aw - 1 || ny >= ah - 1) continue;
        const n = ny * aw + nx;
        if (toFill[n] || !opaque[n]) continue;
        toFill[n] = 1;
        next.push(n);
      }
    }
    ring = next;
  }

  // Local mean of the clean bar, per channel, from summed-area tables.
  // The bar's typical background luminance along the line; pixels whose own
  // background is far from it (a frame rule, the border past the bar) are
  // never sampled.
  const lineBackground = [];
  for (let y = bandTopAbs; y <= bandBottomAbs; y += 1) {
    for (let x = x0 - left; x < x1 - left; x += 1) lineBackground.push(background[y * aw + x]);
  }
  lineBackground.sort((a, b) => a - b);
  const barLevel = lineBackground[lineBackground.length >> 1];
  const onBar = (i) => Math.abs(background[i] - barLevel) <= threshold * 1.5;
  const clean = (i) => opaque[i] && !strong[i] && !toFill[i] && onBar(i);
  const stride = aw + 1;
  const sums = new Float64Array(stride * (ah + 1) * 4);
  for (let y = 0; y < ah; y += 1) {
    const run = [0, 0, 0, 0];
    for (let x = 0; x < aw; x += 1) {
      const i = y * aw + x;
      if (clean(i)) {
        const o = offsetOf(i);
        run[0] += data[o]; run[1] += data[o + 1]; run[2] += data[o + 2]; run[3] += 1;
      }
      const cell = ((y + 1) * stride + x + 1) * 4;
      const above = (y * stride + x + 1) * 4;
      for (let c = 0; c < 4; c += 1) sums[cell + c] = sums[above + c] + run[c];
    }
  }
  const box = (x, y, r, c) => {
    const xa = Math.max(0, x - r), ya = Math.max(0, y - r);
    const xb = Math.min(aw, x + r + 1), yb = Math.min(ah, y + r + 1);
    return sums[(yb * stride + xb) * 4 + c] - sums[(ya * stride + xb) * 4 + c] -
      sums[(yb * stride + xa) * 4 + c] + sums[(ya * stride + xa) * 4 + c];
  };
  const meanRadius = Math.max(2, Math.round(bandHeight * 0.75));
  const widest = Math.max(aw, ah) * 2;
  const meanAt = (x, y) => {
    for (let r = meanRadius; r <= widest; r *= 2) {
      const count = box(x, y, r, 3);
      if (count > 0) return [0, 1, 2].map((c) => box(x, y, r, c) / count);
    }
    return null;
  };

  // Grain comes from the bar shifted straight up or down past the line.
  const shift = bandHeight + grow + 1;
  const shifts = [[0, -shift], [0, shift], [0, -2 * shift], [0, 2 * shift]];
  for (let k = 1; k <= 8; k += 1) shifts.push([k * shift, 0], [-k * shift, 0]);
  const fills = [];
  let sourced = 0;
  for (let i = 0; i < size; i += 1) {
    if (!toFill[i]) continue;
    const x = i % aw;
    const y = Math.floor(i / aw);
    const mean = meanAt(x, y);
    if (!mean) return { filled: false, reason: "region-not-text" };
    let grain = [0, 0, 0];
    for (const [sx0, sy0] of shifts) {
      const sx = x + sx0;
      const sy = y + sy0;
      if (sx < 0 || sx >= aw || sy < 0 || sy >= ah) continue;
      const source = sy * aw + sx;
      if (!clean(source)) continue;
      const sourceMean = meanAt(sx, sy);
      // Only the same part of the bar: not a frame rule or the area past it.
      if (!sourceMean || Math.max(...[0, 1, 2].map((c) => Math.abs(sourceMean[c] - mean[c]))) > threshold * 0.5) continue;
      const o = offsetOf(source);
      grain = [0, 1, 2].map((c) => data[o + c] - sourceMean[c]);
      sourced += 1;
      break;
    }
    fills.push([i, mean.map((m, c) => m + grain[c])]);
  }
  if (sourced < fills.length * MIN_GRAIN_SOURCED) {
    return { filled: false, reason: "no-texture-source" };
  }
  for (const [i, fill] of fills) {
    const o = offsetOf(i);
    data[o] = Math.max(0, Math.min(255, Math.round(fill[0])));
    data[o + 1] = Math.max(0, Math.min(255, Math.round(fill[1])));
    data[o + 2] = Math.max(0, Math.min(255, Math.round(fill[2])));
    data[o + 3] = 255;
  }
  return { filled: true, filledPixels: fills.length, polarity: sign > 0 ? "light" : "dark", bandHeight };
}
