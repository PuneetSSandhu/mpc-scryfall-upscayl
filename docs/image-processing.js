const PADDING = 40;
const SCALE = 2;

function createCanvas(width, height) {
  const canvas =
    typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(width, height)
      : document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function median(values) {
  if (values.length === 0) return 0;
  values.sort((left, right) => left - right);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 0
    ? (values[middle - 1] + values[middle]) / 2
    : values[middle];
}

function borderColor(imageData) {
  const { width, height, data } = imageData;
  const channels = [[], [], []];
  const yStart = Math.max(0, height - 32);
  const xStart = Math.min(200, Math.floor(width / 4));
  const xEnd = Math.max(xStart + 1, width - 200);

  for (let y = yStart; y < height; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const offset = (y * width + x) * 4;
      channels[0].push(data[offset]);
      channels[1].push(data[offset + 1]);
      channels[2].push(data[offset + 2]);
    }
  }

  return channels.map((channel) => median(channel));
}

function solidEdgeColor(imageData) {
  const { width, height, data } = imageData;
  const band = Math.max(1, Math.round(Math.min(width, height) * 0.01));
  const edges = Array.from({ length: 4 }, () => []);
  const addPixel = (edge, x, y) => {
    const offset = (y * width + x) * 4;
    if (data[offset + 3] < 250) return;
    edges[edge].push([data[offset], data[offset + 1], data[offset + 2]]);
  };

  for (let distance = 0; distance < band; distance += 1) {
    for (let position = 0; position < height; position += 1) {
      addPixel(0, distance, position);
      addPixel(1, width - 1 - distance, position);
    }
    for (let position = 0; position < width; position += 1) {
      addPixel(2, position, distance);
      addPixel(3, position, height - 1 - distance);
    }
  }

  if (edges.some((edge) => edge.length === 0)) return null;
  const color = [0, 1, 2].map((channel) =>
    median(edges.flatMap((edge) => edge.map((pixel) => pixel[channel]))),
  );
  const hasSolidColor = edges.every((edge) => {
    const matchingPixels = edge.filter((pixel) =>
      pixel.every((channel, index) => Math.abs(channel - color[index]) <= 24),
    ).length;
    return matchingPixels / edge.length >= 0.85;
  });
  return hasSolidColor ? color : null;
}

function visibleColumns(imageData, y) {
  const columns = [];
  for (let x = 0; x < imageData.width; x += 1) {
    if (imageData.data[(y * imageData.width + x) * 4 + 3] > 0) columns.push(x);
  }
  return columns;
}

function visibleRows(imageData, x) {
  const rows = [];
  for (let y = 0; y < imageData.height; y += 1) {
    if (imageData.data[(y * imageData.width + x) * 4 + 3] > 0) rows.push(y);
  }
  return rows;
}

function sampleMedianColor(imageData, xStart, yStart, width, height, alpha) {
  const channels = [[], [], []];
  const { data, width: imageWidth } = imageData;
  for (let y = yStart; y < yStart + height; y += 1) {
    for (let x = xStart; x < xStart + width; x += 1) {
      const pixel = y * imageWidth + x;
      const offset = pixel * 4;
      const red = data[offset];
      const green = data[offset + 1];
      const blue = data[offset + 2];
      if (alpha[pixel] > 0 && (red + green + blue) / 3 > 24) {
        channels[0].push(red);
        channels[1].push(green);
        channels[2].push(blue);
      }
    }
  }
  return channels.map((channel) => median(channel));
}

function extendTransparentCorners(imageData) {
  const { width, height, data } = imageData;
  const pixelCount = width * height;
  const rgb = new Float32Array(pixelCount * 3);
  const alpha = new Float32Array(pixelCount);
  let hasTransparency = false;

  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const sourceOffset = pixel * 4;
    const targetOffset = pixel * 3;
    rgb[targetOffset] = data[sourceOffset];
    rgb[targetOffset + 1] = data[sourceOffset + 1];
    rgb[targetOffset + 2] = data[sourceOffset + 2];
    alpha[pixel] = data[sourceOffset + 3] / 255;
    if (data[sourceOffset + 3] < 255) hasTransparency = true;
  }
  if (!hasTransparency) return imageData;

  const visibleBottomRows = [];
  for (let row = 0; row < height; row += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alpha[row * width + x] > 0) {
        visibleBottomRows.push(row);
        break;
      }
    }
  }
  if (visibleBottomRows.length === 0) {
    throw new Error("Cannot extend corners of an image with no visible pixels.");
  }

  const bottomY = visibleBottomRows[visibleBottomRows.length - 1];
  const bottomColumns = visibleColumns(imageData, bottomY);
  const bottomColor = [[], [], []];
  for (const x of bottomColumns) {
    const offset = (bottomY * width + x) * 3;
    bottomColor[0].push(rgb[offset]);
    bottomColor[1].push(rgb[offset + 1]);
    bottomColor[2].push(rgb[offset + 2]);
  }
  const bottomEdgeColor = bottomColor.map((channel) => median(channel));
  const extended = new Float32Array(rgb);
  const corners = [
    { top: true, left: true },
    { top: true, left: false },
    { top: false, left: true },
    { top: false, left: false },
  ];

  for (const { top, left } of corners) {
    const edgeY = top ? 0 : height - 1;
    const edgeX = left ? 0 : width - 1;
    const rowColumns = visibleColumns(imageData, edgeY);
    const columnRows = visibleRows(imageData, edgeX);
    if (rowColumns.length === 0 || columnRows.length === 0) continue;

    const xGap = left ? rowColumns[0] : width - 1 - rowColumns[rowColumns.length - 1];
    const yGap = top ? columnRows[0] : height - 1 - columnRows[columnRows.length - 1];
    if (xGap === 0 && yGap === 0) continue;

    const offsetX = Math.min(xGap, Math.floor(width / 2));
    const offsetY = Math.min(yGap, Math.floor(height / 2));
    if (offsetX === 0 || offsetY === 0) continue;

    const destinationX = left ? 0 : width - offsetX;
    const destinationY = top ? 0 : height - offsetY;
    if (!top) {
      for (let y = 0; y < offsetY; y += 1) {
        for (let x = 0; x < offsetX; x += 1) {
          const target = ((destinationY + y) * width + destinationX + x) * 3;
          extended.set(bottomEdgeColor, target);
        }
      }
      continue;
    }

    const sourceStartY = Math.max(offsetY - 12, 0);
    const sourceStartX = Math.max(offsetX - 12, 0);
    const sampleHeight = Math.min(Math.max(2 * offsetY, 20), 24, height);
    const sampleWidth = Math.min(Math.max(2 * offsetX, 20), 24, width);
    const sampleX = left ? 0 : width - sampleWidth;
    const sampleY = top ? 0 : height - sampleHeight;
    let fallbackColor = sampleMedianColor(
      imageData,
      sampleX,
      sampleY,
      sampleWidth,
      sampleHeight,
      alpha,
    );
    if (fallbackColor.every((channel) => channel === 0)) {
      fallbackColor = bottomEdgeColor;
    }
    if (fallbackColor.reduce((sum, channel) => sum + channel, 0) / 3 <= 24) {
      fallbackColor = [32, 32, 32];
    }

    for (let y = 0; y < offsetY; y += 1) {
      for (let x = 0; x < offsetX; x += 1) {
        const sourceY = top ? sourceStartY + y : height - sourceStartY - offsetY + y;
        const sourceX = left ? sourceStartX + x : width - sourceStartX - offsetX + x;
        const sourcePixel = sourceY * width + sourceX;
        const sourceOffset = sourcePixel * 3;
        const targetOffset = ((destinationY + y) * width + destinationX + x) * 3;
        const sourceAlpha = alpha[sourcePixel];
        const color = [0, 1, 2].map(
          (channel) =>
            rgb[sourceOffset + channel] * sourceAlpha +
            fallbackColor[channel] * (1 - sourceAlpha),
        );
        if (color.reduce((sum, channel) => sum + channel, 0) / 3 <= 24) {
          color.splice(0, 3, ...fallbackColor);
        }
        extended.set(color, targetOffset);
      }
    }
  }

  const flattened = new ImageData(width, height);
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const sourceOffset = pixel * 3;
    const targetOffset = pixel * 4;
    const sourceAlpha = alpha[pixel];
    for (let channel = 0; channel < 3; channel += 1) {
      flattened.data[targetOffset + channel] =
        rgb[sourceOffset + channel] * sourceAlpha +
        extended[sourceOffset + channel] * (1 - sourceAlpha);
    }
    flattened.data[targetOffset + 3] = 255;
  }
  return flattened;
}

function firstOpaquePixelInRow(imageData, y, fromLeft) {
  const { width, data } = imageData;
  const start = fromLeft ? 0 : width - 1;
  const step = fromLeft ? 1 : -1;
  let firstVisible = -1;
  for (let x = start; x >= 0 && x < width; x += step) {
    const alpha = data[(y * width + x) * 4 + 3];
    if (alpha === 255) return x;
    if (alpha > 0 && firstVisible === -1) firstVisible = x;
  }
  return firstVisible;
}

function firstOpaquePixelInColumn(imageData, x, fromTop) {
  const { width, height, data } = imageData;
  const start = fromTop ? 0 : height - 1;
  const step = fromTop ? 1 : -1;
  let firstVisible = -1;
  for (let y = start; y >= 0 && y < height; y += step) {
    const alpha = data[(y * width + x) * 4 + 3];
    if (alpha === 255) return y;
    if (alpha > 0 && firstVisible === -1) firstVisible = y;
  }
  return firstVisible;
}

function extendStandardCardCorners(imageData, fallbackColor) {
  const { width, height, data } = imageData;
  let hasTransparency = false;
  let hasVisiblePixels = false;
  for (let offset = 3; offset < data.length; offset += 4) {
    if (data[offset] < 255) hasTransparency = true;
    if (data[offset] > 0) hasVisiblePixels = true;
  }
  if (!hasVisiblePixels) {
    throw new Error("Cannot extend corners of an image with no visible pixels.");
  }
  if (!hasTransparency) return imageData;

  const flattened = new ImageData(width, height);
  flattened.data.set(data);
  for (let offset = 3; offset < flattened.data.length; offset += 4) {
    flattened.data[offset] = 255;
  }
  const corners = [
    { top: true, left: true },
    { top: true, left: false },
    { top: false, left: true },
    { top: false, left: false },
  ];

  for (const { top, left } of corners) {
    const edgeY = top ? 0 : height - 1;
    const edgeX = left ? 0 : width - 1;
    const rowEdge = firstOpaquePixelInRow(imageData, edgeY, left);
    const columnEdge = firstOpaquePixelInColumn(imageData, edgeX, top);
    if (rowEdge < 0 || columnEdge < 0) continue;

    const xGap = left ? rowEdge : width - 1 - rowEdge;
    const yGap = top ? columnEdge : height - 1 - columnEdge;
    const offsetX = Math.min(xGap, Math.floor(width / 2));
    const offsetY = Math.min(yGap, Math.floor(height / 2));
    if (offsetX === 0 || offsetY === 0) continue;

    const rowSamples = new Int32Array(offsetY);
    const columnSamples = new Int32Array(offsetX);
    for (let yOffset = 0; yOffset < offsetY; yOffset += 1) {
      const y = top ? yOffset : height - 1 - yOffset;
      rowSamples[yOffset] = firstOpaquePixelInRow(imageData, y, left);
    }
    for (let xOffset = 0; xOffset < offsetX; xOffset += 1) {
      const x = left ? xOffset : width - 1 - xOffset;
      columnSamples[xOffset] = firstOpaquePixelInColumn(imageData, x, top);
    }

    for (let yOffset = 0; yOffset < offsetY; yOffset += 1) {
      const y = top ? yOffset : height - 1 - yOffset;
      const rowX = rowSamples[yOffset];
      for (let xOffset = 0; xOffset < offsetX; xOffset += 1) {
        const x = left ? xOffset : width - 1 - xOffset;
        const targetOffset = (y * width + x) * 4;
        const alpha = data[targetOffset + 3] / 255;
        if (alpha === 1) continue;

        const columnY = columnSamples[xOffset];
        const horizontalDistance = rowX < 0 ? Infinity : Math.abs(rowX - x);
        const verticalDistance = columnY < 0 ? Infinity : Math.abs(columnY - y);
        // Blend nearby edge samples to avoid flat gray wedges at the rounded corners.
        const horizontalWeight = Number.isFinite(horizontalDistance)
          ? 1 / (horizontalDistance + 1)
          : 0;
        const verticalWeight = Number.isFinite(verticalDistance)
          ? 1 / (verticalDistance + 1)
          : 0;
        const weightTotal = horizontalWeight + verticalWeight;
        const sampleColor = [0, 1, 2].map((channel) => {
          if (weightTotal === 0) return fallbackColor[channel];
          const rowOffset = rowX < 0 ? 0 : (y * width + rowX) * 4 + channel;
          const columnOffset =
            columnY < 0 ? 0 : (columnY * width + x) * 4 + channel;
          const rowColor =
            rowX < 0 ? fallbackColor[channel] : data[rowOffset];
          const columnColor =
            columnY < 0 ? fallbackColor[channel] : data[columnOffset];
          return (
            (rowColor * horizontalWeight + columnColor * verticalWeight) /
            weightTotal
          );
        });

        for (let channel = 0; channel < 3; channel += 1) {
          flattened.data[targetOffset + channel] =
            data[targetOffset + channel] * alpha +
            sampleColor[channel] * (1 - alpha);
        }
        flattened.data[targetOffset + 3] = 255;
      }
    }
  }

  return flattened;
}

function reflectIndex(index, length) {
  while (index < 0 || index >= length) {
    index = index < 0 ? -index : 2 * length - 2 - index;
  }
  return index;
}

function readRgb(imageData, x, y) {
  const offset = (y * imageData.width + x) * 4;
  return [
    imageData.data[offset],
    imageData.data[offset + 1],
    imageData.data[offset + 2],
  ];
}

function drawCornerBlend(context, padded, pad, left, bottom) {
  const totalWidth = padded.width;
  const totalHeight = padded.height;
  let topEdge = new Float32Array(pad * 3);
  const sideEdge = new Float32Array(pad * 3);
  const sideX = left ? pad : totalWidth - pad - 1;
  const edgeY = bottom ? totalHeight - pad - 1 : pad;

  for (let index = 0; index < pad; index += 1) {
    const topX = left ? index : totalWidth - pad + index;
    const sideY = bottom ? totalHeight - 1 - index : index;
    const topColor = readRgb(padded, topX, edgeY);
    const sideColor = readRgb(padded, sideX, sideY);
    topEdge.set(topColor, index * 3);
    sideEdge.set(sideColor, index * 3);
  }
  if (!left) {
    const reversed = new Float32Array(topEdge.length);
    for (let index = 0; index < pad; index += 1) {
      reversed.set(topEdge.subarray((pad - 1 - index) * 3, (pad - index) * 3), index * 3);
    }
    topEdge = reversed;
  }

  const topProfile = topEdge;
  const sideProfile = sideEdge;
  const patchCanvas = createCanvas(pad, pad);
  const patchContext = patchCanvas.getContext("2d");
  const patch = patchContext.createImageData(pad, pad);

  for (let y = 0; y < pad; y += 1) {
    for (let x = 0; x < pad; x += 1) {
      const sourceX = left ? x : pad - 1 - x;
      const sideDistance = pad - 1 - sourceX;
      const topDistance = pad - 1 - y;
      const distanceSum = sideDistance + topDistance;
      const topWeight = distanceSum > 0 ? sideDistance / distanceSum : 0.5;
      const target = (y * pad + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        patch.data[target + channel] =
          topProfile[sourceX * 3 + channel] * topWeight +
          sideProfile[y * 3 + channel] * (1 - topWeight);
      }
      patch.data[target + 3] = 255;
    }
  }
  patchContext.putImageData(patch, 0, 0);

  const centerX = left ? pad : totalWidth - pad - 1;
  const centerY = bottom ? totalHeight - pad - 1 : pad;
  context.save();
  if (bottom) {
    context.beginPath();
    context.rect(0, centerY + 1, totalWidth, totalHeight - centerY - 1);
    context.clip();
  }
  context.translate(centerX, centerY);
  context.rotate(left !== bottom ? Math.PI / 4 : -Math.PI / 4);
  if (bottom) context.scale(1, -1);
  context.drawImage(patchCanvas, -pad / 2, -pad / 2);
  context.restore();
}

function mirrorPad(imageData, pad) {
  const { width, height } = imageData;
  const canvas = createCanvas(width + pad * 2, height + pad * 2);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const padded = context.createImageData(canvas.width, canvas.height);

  for (let y = 0; y < canvas.height; y += 1) {
    const sourceY = reflectIndex(y - pad, height);
    for (let x = 0; x < canvas.width; x += 1) {
      const sourceX = reflectIndex(x - pad, width);
      const sourceOffset = (sourceY * width + sourceX) * 4;
      const targetOffset = (y * canvas.width + x) * 4;
      padded.data[targetOffset] = imageData.data[sourceOffset];
      padded.data[targetOffset + 1] = imageData.data[sourceOffset + 1];
      padded.data[targetOffset + 2] = imageData.data[sourceOffset + 2];
      padded.data[targetOffset + 3] = imageData.data[sourceOffset + 3];
    }
  }

  context.putImageData(padded, 0, 0);
  drawCornerBlend(context, padded, pad, true, false);
  drawCornerBlend(context, padded, pad, false, false);
  drawCornerBlend(context, padded, pad, true, true);
  drawCornerBlend(context, padded, pad, false, true);
  return canvas;
}

function standardPad(imageData, pad, color) {
  const { width, height } = imageData;
  const canvas = createCanvas(width + pad * 2, height + pad * 2);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.putImageData(imageData, pad, pad);

  const colorString = `rgb(${color.map((channel) => Math.round(channel)).join(" ")})`;
  const fillSize = pad;
  context.fillStyle = colorString;
  context.fillRect(0, 0, fillSize, canvas.height);
  context.fillRect(canvas.width - fillSize, 0, fillSize, canvas.height);
  context.fillRect(0, 0, canvas.width, fillSize);
  context.fillRect(0, canvas.height - fillSize, canvas.width, fillSize);
  return canvas;
}

function removeSecurityStamp(canvas, card, color, stampOptions) {
  const stamp = card.security_stamp;
  const isRareOrMythic = ["rare", "mythic"].includes(card.rarity);
  const isUniversesBeyondStamp =
    ["oval", "triangle"].includes(stamp) &&
    card.promo_types?.includes("universesbeyond");
  const isUniversesBeyondTriangle =
    stamp === "triangle" && card.promo_types?.includes("universesbeyond");
  const hasSupportedStamp =
    (isRareOrMythic && ["oval", "triangle"].includes(stamp)) ||
    isUniversesBeyondTriangle;
  if (
    !hasSupportedStamp ||
    (stamp === "oval" && !stampOptions.oval) ||
    (stamp === "triangle" && !stampOptions.triangle) ||
    card.frame !== "2015" ||
    (card.full_art && !isUniversesBeyondStamp) ||
    card.card_faces?.some((face) => Object.hasOwn(face, "loyalty"))
  ) {
    return;
  }

  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  context.fillStyle = `rgb(${color.map((channel) => Math.round(channel)).join(" ")})`;

  if (stamp === "oval") {
    context.beginPath();
    context.ellipse(
      Math.trunc(width * 0.5),
      Math.trunc(height * 0.9),
      Math.trunc(width * 0.045),
      Math.trunc(height * 0.018),
      0,
      0,
      Math.PI * 2,
    );
    context.fill();
    return;
  }

  const triangleWidth = Math.trunc(width * 0.11);
  const triangleHeight = Math.trunc(height * 0.048);
  const centerX = Math.trunc(width * 0.5);
  const centerY = Math.trunc(height * 0.905);
  context.beginPath();
  context.moveTo(centerX, centerY + Math.floor(triangleHeight / 2));
  context.lineTo(
    centerX - Math.floor(triangleWidth / 2),
    centerY - Math.floor(triangleHeight / 2),
  );
  context.lineTo(
    centerX + Math.floor(triangleWidth / 2),
    centerY - Math.floor(triangleHeight / 2),
  );
  context.closePath();
  context.fill();
}

function upscale(canvas, scale) {
  const output = createCanvas(canvas.width * scale, canvas.height * scale);
  const context = output.getContext("2d");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(canvas, 0, 0, output.width, output.height);
  return output;
}

export async function extendAndUpscale(
  imageUrl,
  card,
  {
    signal,
    stampOptions = { enabled: false, oval: false, triangle: false },
  } = {},
) {
  const response = await fetch(imageUrl, { mode: "cors", signal });
  if (!response.ok) {
    throw new Error(`Could not load original card image (${response.status}).`);
  }

  const bitmap = await createImageBitmap(await response.blob());
  try {
    const sourceCanvas = createCanvas(bitmap.width, bitmap.height);
    const sourceContext = sourceCanvas.getContext("2d", { willReadFrequently: true });
    sourceContext.drawImage(bitmap, 0, 0);
    const original = sourceContext.getImageData(0, 0, bitmap.width, bitmap.height);
    const stampColor = borderColor(original);
    const solidColor = solidEdgeColor(original);
    const paddingColor = solidColor || stampColor;
    const isBorderless = card.border_color === "borderless" && !solidColor;
    const flattened = isBorderless
      ? extendTransparentCorners(original)
      : extendStandardCardCorners(original, paddingColor);
    const padded = isBorderless
      ? mirrorPad(flattened, PADDING)
      : standardPad(flattened, PADDING, paddingColor);
    if (stampOptions.enabled) {
      removeSecurityStamp(padded, card, stampColor, stampOptions);
    }
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
    return upscale(padded, SCALE);
  } finally {
    bitmap.close();
  }
}
