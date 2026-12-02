function firstVisibleInLine(data, start, step, length) {
  let visible = -1;
  for (let index = 0; index < length; index += 1) {
    const alpha = data[start + index * step + 3];
    if (alpha === 255) return index;
    if (alpha > 0 && visible < 0) visible = index;
  }
  return visible;
}

function sampleInsideEdge(data, start, step, edge, limit, colors, target) {
  let count = 0;
  for (let distance = 1; distance <= 3 && edge + distance < limit; distance += 1) {
    const offset = start + (edge + distance) * step;
    if (data[offset + 3] !== 255) continue;
    for (let channel = 0; channel < 3; channel += 1) {
      colors[target + channel] += data[offset + channel];
    }
    count += 1;
  }
  if (count === 0) {
    const offset = start + edge * step;
    for (let channel = 0; channel < 3; channel += 1) {
      colors[target + channel] = data[offset + channel];
    }
    return;
  }
  for (let channel = 0; channel < 3; channel += 1) {
    colors[target + channel] /= count;
  }
}

function edgeBlendWeight(distance) {
  return distance === 0 ? 0.6 : distance === 1 ? 0.25 : 0;
}

export function extendCardCorners(imageData) {
  const { width, height, data } = imageData;
  let hasVisiblePixels = false;
  let hasTransparency = false;
  for (let offset = 3; offset < data.length; offset += 4) {
    if (data[offset] > 0) hasVisiblePixels = true;
    if (data[offset] < 255) hasTransparency = true;
  }
  if (!hasVisiblePixels) {
    throw new Error("Cannot extend corners of an image with no visible pixels.");
  }
  if (!hasTransparency) return imageData;

  const result = new ImageData(new Uint8ClampedArray(data), width, height);
  for (const top of [true, false]) {
    for (const left of [true, false]) {
      const edgeY = top ? 0 : height - 1;
      const edgeX = left ? 0 : width - 1;
      const xStep = left ? 1 : -1;
      const yStep = top ? 1 : -1;
      const rowEdge = firstVisibleInLine(
        data, (edgeY * width + edgeX) * 4, xStep * 4, width,
      );
      const columnEdge = firstVisibleInLine(
        data, (edgeY * width + edgeX) * 4, yStep * width * 4, height,
      );
      if (rowEdge < 0 || columnEdge < 0) continue;

      const fillWidth = Math.min(rowEdge + 1, Math.ceil(width / 2));
      const fillHeight = Math.min(columnEdge + 1, Math.ceil(height / 2));
      const cornerWidth = Math.min(fillWidth + 2, Math.ceil(width / 2));
      const cornerHeight = Math.min(fillHeight + 2, Math.ceil(height / 2));
      const rowSamples = new Int32Array(cornerHeight);
      const columnSamples = new Int32Array(cornerWidth);
      const rowColors = new Float32Array(cornerHeight * 3);
      const columnColors = new Float32Array(cornerWidth * 3);
      for (let y = 0; y < cornerHeight; y += 1) {
        const start = ((edgeY + y * yStep) * width + edgeX) * 4;
        rowSamples[y] = firstVisibleInLine(
          data, start, xStep * 4, width,
        );
        if (rowSamples[y] >= 0) {
          sampleInsideEdge(
            data, start, xStep * 4, rowSamples[y], Math.ceil(width / 2),
            rowColors, y * 3,
          );
        }
      }
      for (let x = 0; x < cornerWidth; x += 1) {
        const start = (edgeY * width + edgeX + x * xStep) * 4;
        columnSamples[x] = firstVisibleInLine(
          data, start, yStep * width * 4, height,
        );
        if (columnSamples[x] >= 0) {
          sampleInsideEdge(
            data, start, yStep * width * 4, columnSamples[x], Math.ceil(height / 2),
            columnColors, x * 3,
          );
        }
      }

      for (let y = 0; y < cornerHeight; y += 1) {
        for (let x = 0; x < cornerWidth; x += 1) {
          const target = ((edgeY + y * yStep) * width + edgeX + x * xStep) * 4;
          const row = rowSamples[y];
          const column = columnSamples[x];
          const opaque = data[target + 3] === 255;
          if (!opaque && (x >= fillWidth || y >= fillHeight)) continue;
          const rowDistance = x - row;
          const columnDistance = y - column;
          const rowWeight = opaque
            ? (row > 0 ? edgeBlendWeight(rowDistance) : 0)
            : (row < 0 ? 0 : 1 / (Math.abs(rowDistance) + 1));
          const columnWeight = opaque
            ? (column > 0 ? edgeBlendWeight(columnDistance) : 0)
            : (column < 0 ? 0 : 1 / (Math.abs(columnDistance) + 1));
          const totalWeight = rowWeight + columnWeight;
          if (totalWeight === 0) continue;
          const blend = opaque ? Math.max(rowWeight, columnWeight) : 1;
          for (let channel = 0; channel < 3; channel += 1) {
            const rowColor = rowColors[y * 3 + channel];
            const columnColor = columnColors[x * 3 + channel];
            const extension =
              (rowColor * rowWeight + columnColor * columnWeight) / totalWeight;
            result.data[target + channel] =
              data[target + channel] * (1 - blend) + extension * blend;
          }
          result.data[target + 3] = 255;
        }
      }
    }
  }
  return result;
}
