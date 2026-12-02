export function extendMirroredBottomBorder(context, canvas, pad, imageData, boundaryByX) {
  if (!boundaryByX) return;

  const { width, height } = canvas;
  const cardBottom = pad + imageData.height - 1;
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
      result.data[offset] = 0;
      result.data[offset + 1] = 0;
      result.data[offset + 2] = 0;
      result.data[offset + 3] = 255;
    }
  }

  context.putImageData(result, 0, 0);
}
