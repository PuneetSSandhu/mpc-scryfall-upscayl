import { extendCardCorners } from "./corner-extension.mjs?v=4";
import { extendMirroredBottomBorder } from "./mirrored-bottom-border.mjs?v=8";
import { detectBottomCurve } from "./bottom-curve-detector.mjs?v=5";
import {
  isSecretLairCard,
  isExtendedArtCard,
  securityStampKind,
  supportsSecurityStampRemoval,
} from "./security-stamp.mjs?v=8";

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

function reflectIndex(index, length) {
  while (index < 0 || index >= length) {
    index = index < 0 ? -index : 2 * length - 2 - index;
  }
  return index;
}

function mirrorPad(imageData, pad, curveMode) {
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
  const boundaryByX = curveMode === "off"
    ? null
    : curveMode === "on"
      ? new Int32Array(imageData.width)
      : detectBottomCurve(imageData);
  extendMirroredBottomBorder(context, canvas, pad, imageData, boundaryByX);
  canvas.curveEnabled = Boolean(boundaryByX);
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
  canvas.curveEnabled = false;
  return canvas;
}

function removeSecurityStamp(
  canvas,
  card,
  color,
  stampOptions,
  stampMode,
  faceIndex,
) {
  const stamp = securityStampKind(card);
  if (
    !supportsSecurityStampRemoval(card, faceIndex) ||
    stampMode === "off" ||
    (stampMode === "auto" && (
      !stampOptions.enabled ||
      (stamp === "oval" && !stampOptions.oval) ||
      (stamp === "triangle" && !stampOptions.triangle)
    )) ||
    (stampMode === "on" && !["oval", "triangle"].includes(stamp))
  ) {
    return false;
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
    return true;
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
  return true;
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
    curveMode = "auto",
    stampMode = "auto",
    faceIndex = 0,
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
    const isFullArtLayout =
      card.border_color === "borderless" ||
      card.full_art === true ||
      isSecretLairCard(card);
    const isExtendedArt = isExtendedArtCard(card);
    const isMirrored =
      (isFullArtLayout || isExtendedArt) &&
      (!solidColor || isExtendedArt);
    const flattened = extendCardCorners(original);
    const padded = isMirrored
      ? mirrorPad(flattened, PADDING, curveMode)
      : standardPad(flattened, PADDING, paddingColor);
    padded.stampRemoved = removeSecurityStamp(
      padded,
      card,
      stampColor,
      stampOptions,
      stampMode,
      faceIndex,
    );
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
    const output = upscale(padded, SCALE);
    output.curveEnabled = Boolean(padded.curveEnabled);
    output.stampRemoved = Boolean(padded.stampRemoved);
    return output;
  } finally {
    bitmap.close();
  }
}
