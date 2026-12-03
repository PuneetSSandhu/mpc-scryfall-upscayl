function bottomBorderColor(imageData) {
  const { width, height, data } = imageData;
  if (!width || !height || !data) return [0, 0, 0];

  const rowCount = Math.min(height, Math.max(4, Math.round(height * 0.02)));
  const startX = Math.round(width * 0.1);
  const endX = Math.max(startX + 1, width - startX);
  const channels = [[], [], []];
  for (let y = height - rowCount; y < height; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const offset = (y * width + x) * 4;
      if (data[offset + 3] < 128) continue;
      channels[0].push(data[offset]);
      channels[1].push(data[offset + 1]);
      channels[2].push(data[offset + 2]);
    }
  }
  if (channels[0].length === 0) return [0, 0, 0];
  return channels.map((values) => {
    values.sort((left, right) => left - right);
    return values[Math.floor(values.length / 2)];
  });
}

export function extendMirroredBottomBorder(context, canvas, pad, imageData, boundaryByX) {
  if (!boundaryByX) return;

  const { width, height } = canvas;
  const cardBottom = pad + imageData.height - 1;
  const fillColor = bottomBorderColor(imageData);
  const image = context.getImageData(0, 0, width, height);
  const result = context.createImageData(image);
  result.data.set(image.data);

  const sideBorderStartY =
    pad + imageData.height - Math.round(imageData.height * 0.24);
  const triangleHeight = pad * 4;
  const triangleRise = triangleHeight - 1;
  const triangleRun = Math.max(1, pad - 1);
  const subpixelSamples = 4;

  const sideBorderCoverage = (x, y) => {
    let covered = 0;
    for (let sampleY = 0; sampleY < subpixelSamples; sampleY += 1) {
      const subpixelY = y + (sampleY + 0.5) / subpixelSamples;
      for (let sampleX = 0; sampleX < subpixelSamples; sampleX += 1) {
        const subpixelX = x + (sampleX + 0.5) / subpixelSamples;
        const sideDistance = subpixelX < pad
          ? subpixelX
          : subpixelX >= width - pad
            ? width - subpixelX
            : -1;
        if (sideDistance < 0) continue;

        const curveProgress = Math.min(1, sideDistance / triangleRun);
        const curveY =
          sideBorderStartY - triangleHeight + 1 +
          triangleRise * curveProgress * curveProgress;
        if (subpixelY >= curveY) covered += 1;
      }
    }
    return covered / (subpixelSamples * subpixelSamples);
  };

  for (let y = Math.max(0, sideBorderStartY - triangleHeight); y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inBottomMargin = y > cardBottom;
      if (!inBottomMargin && x >= pad && x < width - pad) continue;
      const coverage = inBottomMargin ? 1 : sideBorderCoverage(x, y);
      if (coverage === 0) continue;

      const offset = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        result.data[offset + channel] =
          result.data[offset + channel] * (1 - coverage) +
          fillColor[channel] * coverage;
      }
      result.data[offset + 3] =
        result.data[offset + 3] * (1 - coverage) + 255 * coverage;
    }
  }

  context.putImageData(result, 0, 0);
}
