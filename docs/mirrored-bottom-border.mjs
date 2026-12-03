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

  for (let y = Math.max(0, sideBorderStartY - triangleHeight); y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sideDistance = x < pad
        ? x
        : x >= width - pad ? width - 1 - x : -1;
      const curveProgress = sideDistance < 0 ? 0 : sideDistance / triangleRun;
      const curvedRise = triangleRise * curveProgress * curveProgress;
      const inSideBorder = sideDistance >= 0 &&
        y >= Math.min(
          sideBorderStartY,
          sideBorderStartY - triangleHeight + 1 +
            Math.ceil(curvedRise),
        );
      const inBottomMargin = y > cardBottom;
      if (!inSideBorder && !inBottomMargin) continue;

      const offset = (y * width + x) * 4;
      result.data[offset] = fillColor[0];
      result.data[offset + 1] = fillColor[1];
      result.data[offset + 2] = fillColor[2];
      result.data[offset + 3] = 255;
    }
  }

  context.putImageData(result, 0, 0);
}
