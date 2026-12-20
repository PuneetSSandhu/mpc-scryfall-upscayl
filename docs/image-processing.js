import { extendCardCorners } from "./corner-extension.mjs?v=4";
import {
  bottomBorderColor,
  bottomBorderTop,
  fillBottomBorder,
  medianColor,
} from "./mirrored-bottom-border.mjs?v=10";
import { detectBottomCurve } from "./bottom-curve-detector.mjs?v=5";
import {
  bleedPadding,
  cardAreaInTemplate,
  DEFAULT_OUTPUT_DPI,
  OUTPUT_DPI_OPTIONS,
  outputSize,
} from "./print-geometry.mjs?v=4";
import { customCrop, shouldUseAi } from "./custom-art.mjs?v=1";
import { AI_UPSCALERS, aiUpscale, DEFAULT_UPSCALER } from "./ai-upscaler.mjs?v=1";
import { resampleArea } from "./resample.mjs?v=1";
import { setPngDpi } from "./png-dpi.mjs?v=1";
import { copyrightRegion } from "./copyright-region.mjs?v=3";
import { fillTexturedLine, texturedLineMargin } from "./textured-line-fill.mjs?v=1";
import { fillSolidRegion } from "./solid-region-fill.mjs?v=1";
import {
  isSecretLairCard,
  isExtendedArtCard,
  securityStampShape,
  stampToRemove,
} from "./security-stamp.mjs?v=10";

export const RESIZE_ONLY = "resize";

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

// How a card's bleed will be made, decided from the card's layout and its
// scan: a flat fill in the border colour, or a mirror of the card's own
// edge (full-art, borderless and extended-art cards without a solid edge).
// A mirrored card with a solid, curving bottom border also gets a flat fill
// along the bottom (curveDetected). Shared with the scan-quality check, so
// it judges seams against the bleed the card will really get.
export function planBleed(card, original) {
  const solidColor = solidEdgeColor(original);
  const isFullArtLayout =
    card.border_color === "borderless" ||
    card.full_art === true ||
    isSecretLairCard(card);
  const isExtendedArt = isExtendedArtCard(card);
  const mirrored = (isFullArtLayout || isExtendedArt) && (!solidColor || isExtendedArt);
  const flattened = extendCardCorners(original);
  return {
    solidColor,
    mirrored,
    flattened,
    curveDetected: mirrored && Boolean(detectBottomCurve(flattened)),
  };
}

function reflectIndex(index, length) {
  while (index < 0 || index >= length) {
    index = index < 0 ? -index : 2 * length - 2 - index;
  }
  return index;
}

function mirrorPad(imageData, pad) {
  const { width, height } = imageData;
  const canvas = createCanvas(width + pad.x * 2, height + pad.y * 2);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const padded = context.createImageData(canvas.width, canvas.height);

  for (let y = 0; y < canvas.height; y += 1) {
    const sourceY = reflectIndex(y - pad.y, height);
    for (let x = 0; x < canvas.width; x += 1) {
      const sourceX = reflectIndex(x - pad.x, width);
      const sourceOffset = (sourceY * width + sourceX) * 4;
      const targetOffset = (y * canvas.width + x) * 4;
      padded.data[targetOffset] = imageData.data[sourceOffset];
      padded.data[targetOffset + 1] = imageData.data[sourceOffset + 1];
      padded.data[targetOffset + 2] = imageData.data[sourceOffset + 2];
      padded.data[targetOffset + 3] = imageData.data[sourceOffset + 3];
    }
  }

  context.putImageData(padded, 0, 0);
  return canvas;
}

function standardPad(imageData, pad, color) {
  const { width, height } = imageData;
  const canvas = createCanvas(width + pad.x * 2, height + pad.y * 2);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.putImageData(imageData, pad.x, pad.y);

  context.fillStyle = `rgb(${color.map((channel) => Math.round(channel)).join(" ")})`;
  context.fillRect(0, 0, pad.x, canvas.height);
  context.fillRect(canvas.width - pad.x, 0, pad.x, canvas.height);
  context.fillRect(0, 0, canvas.width, pad.y);
  context.fillRect(0, canvas.height - pad.y, canvas.width, pad.y);
  return canvas;
}

function paintSecurityStamp(context, shape, color) {
  context.fillStyle = `rgb(${color.map((channel) => Math.round(channel)).join(" ")})`;
  context.beginPath();
  if (shape.kind === "oval") {
    context.ellipse(shape.centerX, shape.centerY, shape.radiusX, shape.radiusY, 0, 0, Math.PI * 2);
  } else {
    const [first, ...rest] = shape.points;
    context.moveTo(...first);
    for (const point of rest) context.lineTo(...point);
    context.closePath();
  }
  context.fill();
}

// The card's printed copyright line as a pixel box, in an image where the
// card itself occupies `cardBox`; null for frames without a known position.
function copyrightBox(card, cardBox) {
  const notice = copyrightRegion(card);
  if (!notice) return null;
  return {
    x: cardBox.x + notice.x * cardBox.width,
    y: cardBox.y + notice.y * cardBox.height,
    width: notice.width * cardBox.width,
    height: notice.height * cardBox.height,
  };
}

// Small print is at most this tall on a 1040-pixel-high card scan; an
// artist credit is taller.
const MAX_SMALL_PRINT_HEIGHT = 15 / 1040;
// A text band thinner than this is only the edge of larger lettering.
const MIN_SMALL_PRINT_HEIGHT = 7 / 1040;

// Fills the copyright line in `region` of a card occupying `cardBox`: first
// as marks on a plain border (fillSolidRegion), otherwise as a line of small
// print on a textured frame bar (fillTexturedLine). Only the pixels examined
// are read. Returns whether it filled; with `write: false` it only checks,
// leaving the canvas unchanged.
function fillCanvasRegion(context, region, cardBox, { write = true, cleanUpAfterSolid = false } = {}) {
  if (!region) return false;
  const solidMargin = Math.max(2, Math.round(Math.min(region.width, region.height) * 0.15));
  const margin = Math.max(solidMargin, texturedLineMargin(region));
  const left = Math.max(0, Math.floor(region.x) - margin);
  const top = Math.max(0, Math.floor(region.y) - margin);
  const right = Math.min(context.canvas.width, Math.ceil(region.x + region.width) + margin);
  const bottom = Math.min(context.canvas.height, Math.ceil(region.y + region.height) + margin);
  if (right <= left || bottom <= top) return false;
  const patch = context.getImageData(left, top, right - left, bottom - top);
  const local = { ...region, x: region.x - left, y: region.y - top };
  const textured = () => fillTexturedLine(patch, local, {
    margin,
    maxLineHeight: cardBox.height * MAX_SMALL_PRINT_HEIGHT,
    minLineHeight: cardBox.height * MIN_SMALL_PRINT_HEIGHT,
  }).filled;
  let filled = fillSolidRegion(patch, local, { margin: solidMargin }).filled;
  if (filled) {
    // On older frames a plain fill can leave letters where the border
    // shades off; a textured pass then takes the rest of the line.
    if (cleanUpAfterSolid) textured();
  } else {
    filled = textured();
  }
  if (filled && write) context.putImageData(patch, left, top);
  return filled;
}

function resizeCanvas(canvas, width, height) {
  const output = createCanvas(width, height);
  const context = output.getContext("2d");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(canvas, 0, 0, width, height);
  return output;
}

function canvasToBlob(canvas) {
  if (typeof canvas.convertToBlob === "function") {
    return canvas.convertToBlob({ type: "image/png" });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The browser could not encode the processed image."));
    }, "image/png");
  });
}

async function encodePrintPng(canvas, dpi) {
  const blob = await canvasToBlob(canvas);
  const bytes = setPngDpi(new Uint8Array(await blob.arrayBuffer()), dpi);
  return new Blob([bytes], { type: "image/png" });
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException("Image processing cancelled.", "AbortError");
}

// `copyrightRemoval` is the global setting and `copyrightMode` the per-face
// override ("on", "off", or "auto" to follow the setting). Removal is only
// planned where stage 1 found the copyright line on a plain background.
function maskPlan(
  card,
  maskInfo,
  {
    curveMode = "auto",
    stampMode = "auto",
    stampOptions,
    faceIndex = 0,
    copyrightRemoval = false,
    copyrightMode = "auto",
  },
) {
  return {
    curve: Boolean(maskInfo?.mirrored) &&
      (curveMode === "on" || (curveMode === "auto" && Boolean(maskInfo.curveDetected))),
    stamp: stampToRemove(card, { stampOptions, stampMode, faceIndex }),
    copyright: Boolean(maskInfo?.copyrightFillable) &&
      (copyrightMode === "on" || (copyrightMode === "auto" && Boolean(copyrightRemoval))),
  };
}

function unchangedResult(base, maskInfo) {
  return {
    blob: base,
    baseBlob: base,
    curveEnabled: false,
    stampRemoved: false,
    copyrightRemoved: false,
    copyrightAvailable: Boolean(maskInfo?.copyrightFillable),
  };
}

// Draws the optional bottom-curve fill, stamp removal and copyright-line fill
// onto the upscaled print image. Everything is sized from the card's position
// in this image, so the shapes match the chosen DPI and their edges are
// antialiased at full resolution; colours are sampled from the upscaled card
// so they match it.
async function finishPrintImage(canvas, card, maskInfo, options, baseBlob = null) {
  const { dpi } = options;
  const plan = maskPlan(card, maskInfo, options);
  const base = baseBlob || await encodePrintPng(canvas, dpi);
  if (!plan.curve && !plan.stamp && !plan.copyright) return unchangedResult(base, maskInfo);

  const { width, height } = canvas;
  const cardBox = {
    x: maskInfo.card.x * width,
    y: maskInfo.card.y * height,
    width: maskInfo.card.width * width,
    height: maskInfo.card.height * height,
  };
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const stampShape = plan.stamp ? securityStampShape(plan.stamp, width, height) : null;
  if (plan.curve || stampShape) {
    // Only the lower part of the image can change, so read just that band.
    const stampTop = stampShape ? height * 0.85 : height;
    const colorTop = cardBox.y + cardBox.height * 0.96;
    const bandTop = Math.max(0, Math.floor(Math.min(
      plan.curve ? bottomBorderTop(cardBox) : height,
      stampTop,
      colorTop,
    )) - 1);
    const band = context.getImageData(0, bandTop, width, height - bandTop);
    const bandCard = { ...cardBox, y: cardBox.y - bandTop };
    const cardBottom = bandCard.y + bandCard.height;
    // Same region the stamp colour was always taken from: the card's lowest
    // ~3% of rows across its middle half.
    const stampColor = stampShape
      ? medianColor(
          band,
          bandCard.x + bandCard.width * 0.25,
          cardBottom - bandCard.height * (32 / 1040),
          bandCard.x + bandCard.width * 0.75,
          cardBottom,
        ) || [0, 0, 0]
      : null;
    if (plan.curve) {
      fillBottomBorder(band, bandCard, bottomBorderColor(band, bandCard));
      context.putImageData(band, 0, bandTop);
    }
    if (stampShape) paintSecurityStamp(context, stampShape, stampColor);
  }
  // Checked again at print resolution, so the upscaled border decides.
  const copyrightRemoved = plan.copyright && fillCanvasRegion(context, copyrightBox(card, cardBox), cardBox, {
    cleanUpAfterSolid: card.frame !== "2015",
  });
  if (!plan.curve && !stampShape && !copyrightRemoved) return unchangedResult(base, maskInfo);

  return {
    blob: await encodePrintPng(canvas, dpi),
    baseBlob: base,
    curveEnabled: plan.curve,
    stampRemoved: Boolean(plan.stamp),
    copyrightRemoved,
    copyrightAvailable: Boolean(maskInfo?.copyrightFillable),
  };
}

// The card-shaped (or, with bleed included, template-shaped) middle of an
// uploaded picture, no larger than the biggest print size needs.
function cropCustomImage(bitmap, { bleedIncluded }) {
  const crop = customCrop(bitmap.width, bitmap.height, bleedIncluded);
  const scale = Math.min(1, outputSize(Math.max(...OUTPUT_DPI_OPTIONS)).width / crop.width);
  const canvas = createCanvas(Math.round(crop.width * scale), Math.round(crop.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingQuality = "high";
  context.drawImage(
    bitmap,
    crop.x, crop.y, crop.width, crop.height,
    0, 0, canvas.width, canvas.height,
  );
  return canvas;
}

// Builds one MPC print file in two stages:
// 1. rectangular corners, bleed sized to MPC's template, then either
//    Real-ESRGAN super-resolution (4x, area-averaged down to the exact print
//    size) or a plain resize. The result is returned as `baseBlob`.
// 2. the optional bottom-curve fill, stamp removal and copyright-line fill,
//    drawn at print resolution. applyCardMasks() repeats only this stage from
//    `baseBlob`, so changing those options never re-runs the upscaler.
export async function prepareCardImage(
  imageUrl,
  card,
  {
    signal,
    stampOptions = { enabled: false, oval: false, triangle: false },
    curveMode = "auto",
    stampMode = "auto",
    copyrightRemoval = false,
    copyrightMode = "auto",
    faceIndex = 0,
    dpi = DEFAULT_OUTPUT_DPI,
    upscaler = DEFAULT_UPSCALER,
    onProgress,
  } = {},
) {
  if (upscaler !== RESIZE_ONLY && !AI_UPSCALERS[upscaler]) {
    throw new Error(`Unknown upscaler: ${upscaler}.`);
  }
  const target = outputSize(dpi);
  onProgress?.({ phase: "downloading" });
  let response;
  try {
    response = await fetch(imageUrl, { mode: "cors", signal });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    if (card.custom_image) {
      throw new Error("Couldn't read your image. Add the file again.");
    }
    throw new Error(
      "Couldn't download the card scan from Scryfall. Its image server may be down " +
        "or busy, or your connection may have dropped. Try again in a few minutes.",
    );
  }
  if (!response.ok) {
    throw new Error(
      `Scryfall's image server answered with an error (${response.status}). Try again in a few minutes.`,
    );
  }

  const bitmap = await createImageBitmap(await response.blob());
  let padded;
  let maskInfo;
  try {
    const custom = card.custom_image;
    const sourceCanvas = custom
      ? cropCustomImage(bitmap, custom)
      : createCanvas(bitmap.width, bitmap.height);
    const sourceContext = sourceCanvas.getContext("2d", { willReadFrequently: true });
    if (!custom) sourceContext.drawImage(bitmap, 0, 0);
    if (custom?.bleedIncluded) {
      // Already the template's shape: nothing to extend.
      padded = sourceCanvas;
      maskInfo = {
        mirrored: false,
        curveDetected: false,
        copyrightFillable: false,
        card: cardAreaInTemplate(),
      };
    } else {
      const original = sourceContext.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
      const bleedPlan = planBleed(card, original);
      const { solidColor, mirrored: isMirrored, flattened } = bleedPlan;
      const paddingColor = solidColor || borderColor(original);
      const pad = bleedPadding(flattened.width, flattened.height);
      padded = isMirrored
        ? mirrorPad(flattened, pad)
        : standardPad(flattened, pad, paddingColor);
      const scanBox = { x: 0, y: 0, width: original.width, height: original.height };
      // Everything stage 2 needs, as plain data so it can be cached and posted.
      maskInfo = {
        mirrored: isMirrored,
        // Dark art along the bottom of an upload is not a printed border, so
        // there the fill is only drawn when asked for.
        curveDetected: !custom && bleedPlan.curveDetected,
        // Whether the copyright line can be filled (on a plain border or a
        // textured frame bar), checked once on the scan so the per-card option
        // is only offered where it works.
        copyrightFillable: !custom && fillCanvasRegion(
          sourceContext,
          copyrightBox(card, scanBox),
          scanBox,
          { write: false },
        ),
        card: {
          x: pad.x / padded.width,
          y: pad.y / padded.height,
          width: flattened.width / padded.width,
          height: flattened.height / padded.height,
        },
      };
      sourceCanvas.width = 0;
      sourceCanvas.height = 0;
    }
  } finally {
    bitmap.close();
  }
  throwIfAborted(signal);

  let output;
  let backend = null;
  // A large upload already has the detail the AI would invent.
  const aiSkipped = upscaler !== RESIZE_ONLY && Boolean(card.custom_image) &&
    !shouldUseAi(padded.width, target.width);
  if (upscaler === RESIZE_ONLY || aiSkipped) {
    onProgress?.({ phase: "finishing", backend });
    output = resizeCanvas(padded, target.width, target.height);
  } else {
    const pixels = padded
      .getContext("2d")
      .getImageData(0, 0, padded.width, padded.height);
    const upscaled = await aiUpscale(pixels, upscaler, { onProgress });
    backend = upscaled.backend;
    throwIfAborted(signal);
    onProgress?.({ phase: "finishing", backend });
    const printPixels = resampleArea(upscaled, target.width, target.height);
    output = createCanvas(target.width, target.height);
    output
      .getContext("2d")
      .putImageData(new ImageData(printPixels.data, target.width, target.height), 0, 0);
  }
  padded.width = 0;
  padded.height = 0;

  const finished = await finishPrintImage(output, card, maskInfo, {
    dpi,
    curveMode,
    stampMode,
    stampOptions,
    copyrightRemoval,
    copyrightMode,
    faceIndex,
  });
  return {
    ...finished,
    maskInfo,
    width: target.width,
    height: target.height,
    dpi,
    upscaler,
    backend,
    aiSkipped,
  };
}

// Stage 2 only: redraws the curve, stamp and copyright options on an image
// that prepareCardImage() already upscaled. Takes well under a second.
export async function applyCardMasks(
  baseBlob,
  card,
  maskInfo,
  {
    stampOptions = { enabled: false, oval: false, triangle: false },
    curveMode = "auto",
    stampMode = "auto",
    copyrightRemoval = false,
    copyrightMode = "auto",
    faceIndex = 0,
    dpi = DEFAULT_OUTPUT_DPI,
  } = {},
) {
  const options = {
    dpi,
    curveMode,
    stampMode,
    stampOptions,
    copyrightRemoval,
    copyrightMode,
    faceIndex,
  };
  const plan = maskPlan(card, maskInfo, options);
  if (!plan.curve && !plan.stamp && !plan.copyright) return unchangedResult(baseBlob, maskInfo);
  const bitmap = await createImageBitmap(baseBlob, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const canvas = createCanvas(bitmap.width, bitmap.height);
  try {
    canvas.getContext("2d", { willReadFrequently: true }).drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  return finishPrintImage(canvas, card, maskInfo, options, baseBlob);
}
