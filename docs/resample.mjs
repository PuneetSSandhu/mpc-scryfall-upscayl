// Area-average ("box") resampling of RGBA pixels to an exact size. Each output
// pixel is the coverage-weighted mean of the source pixels under it, which is
// the correct filter for downscaling a super-resolved image to a print size
// and, unlike Canvas drawImage, gives the same result in every browser.

function axisWeights(sourceLength, targetLength) {
  const scale = sourceLength / targetLength;
  const starts = new Int32Array(targetLength);
  const counts = new Int32Array(targetLength);
  const weights = [];
  for (let target = 0; target < targetLength; target += 1) {
    const from = target * scale;
    const to = Math.min(sourceLength, from + scale);
    const first = Math.floor(from);
    const last = Math.min(sourceLength - 1, Math.ceil(to) - 1);
    starts[target] = first;
    counts[target] = last - first + 1;
    for (let source = first; source <= last; source += 1) {
      const covered = Math.min(to, source + 1) - Math.max(from, source);
      weights.push(covered / (to - from));
    }
  }
  return { starts, counts, weights: Float32Array.from(weights) };
}

export function resampleArea(source, width, height) {
  const { width: sourceWidth, height: sourceHeight, data } = source;
  if (!(width > 0 && height > 0 && sourceWidth > 0 && sourceHeight > 0)) {
    throw new Error("Cannot resample an empty image.");
  }
  const output = new Uint8ClampedArray(width * height * 4);
  const columns = axisWeights(sourceWidth, width);
  const rows = axisWeights(sourceHeight, height);
  const rowSum = new Float32Array(sourceWidth * 4);

  let rowWeightIndex = 0;
  for (let y = 0; y < height; y += 1) {
    rowSum.fill(0);
    for (let tap = 0; tap < rows.counts[y]; tap += 1) {
      const weight = rows.weights[rowWeightIndex + tap];
      const rowOffset = (rows.starts[y] + tap) * sourceWidth * 4;
      for (let index = 0; index < rowSum.length; index += 1) {
        rowSum[index] += data[rowOffset + index] * weight;
      }
    }
    rowWeightIndex += rows.counts[y];

    let columnWeightIndex = 0;
    for (let x = 0; x < width; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let tap = 0; tap < columns.counts[x]; tap += 1) {
        const weight = columns.weights[columnWeightIndex + tap];
        const offset = (columns.starts[x] + tap) * 4;
        red += rowSum[offset] * weight;
        green += rowSum[offset + 1] * weight;
        blue += rowSum[offset + 2] * weight;
        alpha += rowSum[offset + 3] * weight;
      }
      columnWeightIndex += columns.counts[x];
      const target = (y * width + x) * 4;
      output[target] = red;
      output[target + 1] = green;
      output[target + 2] = blue;
      output[target + 3] = alpha;
    }
  }
  return { width, height, data: output };
}
