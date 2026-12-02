const DARK_LUMINANCE = 72;
const BLACK_BOTTOM_MIN_RATIO = 0.75;
const BLACK_SIDE_MIN_RATIO = 0.18;
const UNIFORM_BOTTOM_MIN_RATIO = 0.78;
const SCAN_EDGE_INSET_RATIO = 0.02;

function pixelIsDark(data, offset) {
  if (data[offset + 3] === 0) return false;
  const luminance =
    data[offset] * 0.299 +
    data[offset + 1] * 0.587 +
    data[offset + 2] * 0.114;
  return luminance < DARK_LUMINANCE;
}

function darkRatio(data, width, startY, endY, startX = 0, endX = width) {
  let dark = 0;
  let visible = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const offset = (y * width + x) * 4;
      if (data[offset + 3] === 0) continue;
      visible += 1;
      if (pixelIsDark(data, offset)) dark += 1;
    }
  }
  return visible === 0 ? 0 : dark / visible;
}

function buildBoundaryByX(data, width, height, bandHeight) {
  const boundaryByX = new Int32Array(width);
  for (let x = 0; x < width; x += 1) {
    let boundary = height - 1;
    for (let y = height - 1; y >= height - bandHeight; y -= 1) {
      const offset = (y * width + x) * 4;
      if (pixelIsDark(data, offset)) boundary = y;
    }
    boundaryByX[x] = boundary;
  }
  return boundaryByX;
}

export function detectBottomCurve(imageData) {
  const { width, height, data } = imageData;
  const bandHeight = Math.max(12, Math.round(height * 0.10));
  const lowerBandHeight = Math.max(12, Math.round(height * 0.06));
  const transitionStart = height - bandHeight;
  const lowerBandStart = height - lowerBandHeight;
  const edgeWidth = Math.max(1, Math.round(width * 0.1));
  const scanEdgeInset = Math.max(1, Math.round(width * SCAN_EDGE_INSET_RATIO));
  const scanStart = scanEdgeInset;
  const scanEnd = width - scanEdgeInset;
  const centerStart = edgeWidth * 2;
  const centerEnd = width - edgeWidth * 2;

  if (
    darkRatio(data, width, lowerBandStart, height, scanStart, scanEnd) <
      BLACK_BOTTOM_MIN_RATIO
  ) {
    return null;
  }

  const leftRatio = darkRatio(
    data,
    width,
    transitionStart,
    lowerBandStart,
    scanStart,
    scanStart + edgeWidth,
  );
  const rightRatio = darkRatio(
    data,
    width,
    transitionStart,
    lowerBandStart,
    scanEnd - edgeWidth,
    scanEnd,
  );
  if (
    leftRatio < BLACK_SIDE_MIN_RATIO ||
    rightRatio < BLACK_SIDE_MIN_RATIO
  ) {
    return null;
  }

  const fullBandRatio = darkRatio(
    data, width, transitionStart, height, scanStart, scanEnd,
  );
  if (fullBandRatio >= UNIFORM_BOTTOM_MIN_RATIO) {
    return buildBoundaryByX(data, width, height, bandHeight);
  }

  const centerRatio = darkRatio(
    data,
    width,
    transitionStart,
    lowerBandStart,
    centerStart,
    centerEnd,
  );
  const strongestSideContrast =
    Math.max(leftRatio, rightRatio) - centerRatio;
  if (strongestSideContrast < 0.2) {
    return null;
  }

  return buildBoundaryByX(data, width, height, bandHeight);
}
