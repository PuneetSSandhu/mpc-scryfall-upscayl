// Cards whose picture is the user's own file instead of a Scryfall scan. They
// are ordinary card objects, so search results, preparing, sorting and
// downloads treat them like any other; the face carrying the upload has a
// `custom_image` describing it. Files are only ever read in this browser.

import {
  CARD_SIZE_MM,
  MPC_MINIMUM_DPI,
  MPC_TEMPLATE_SIZE_MM,
  outputSize,
} from "./print-geometry.mjs?v=4";

const CARD_RATIO = CARD_SIZE_MM.width / CARD_SIZE_MM.height;
const TEMPLATE_RATIO = MPC_TEMPLATE_SIZE_MM.width / MPC_TEMPLATE_SIZE_MM.height;
// A 63 x 88 mm card and MPC's template with bleed differ in shape by about
// 2%, enough to tell which one a correctly sized upload is.
const BLEED_RATIO_THRESHOLD = (CARD_RATIO + TEMPLATE_RATIO) / 2;
const BLEED_RATIO_MAX = 0.745;
// Cropping away more of one dimension than this is worth pointing out.
const NOTICEABLE_CROP = 0.02;
// Below this an upload has too little detail for any upscaler.
const SMALLEST_WIDTH = 200;
// The AI model enlarges 4x and holds the result in memory, so larger
// uploads are resized directly; they already have plenty of detail.
const AI_MAX_WIDTH = 1400;
const AI_MIN_ENLARGEMENT = 1.5;

export const CUSTOM_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/avif"];

export function isImageFile(file) {
  return file.type.startsWith("image/");
}

// Whether a picture of this shape is a bare card or already has MPC bleed.
export function guessBleedIncluded(width, height) {
  const ratio = width / height;
  return ratio > BLEED_RATIO_THRESHOLD && ratio <= BLEED_RATIO_MAX;
}

// The centred part of an upload that matches the card (or, with bleed
// included, the template), so it is never stretched. Returned in pixels.
export function customCrop(width, height, bleedIncluded) {
  const ratio = bleedIncluded ? TEMPLATE_RATIO : CARD_RATIO;
  const cropWidth = Math.min(width, height * ratio);
  const cropHeight = Math.min(height, width / ratio);
  return {
    x: (width - cropWidth) / 2,
    y: (height - cropHeight) / 2,
    width: cropWidth,
    height: cropHeight,
  };
}

// Print resolution of the upload at its real size.
export function customImageDpi({ width, height, bleedIncluded }) {
  const crop = customCrop(width, height, bleedIncluded);
  const widthMm = bleedIncluded ? MPC_TEMPLATE_SIZE_MM.width : CARD_SIZE_MM.width;
  return Math.round(crop.width / (widthMm / 25.4));
}

export function shouldUseAi(sourceWidth, targetWidth) {
  return sourceWidth <= AI_MAX_WIDTH && targetWidth / sourceWidth >= AI_MIN_ENLARGEMENT;
}

// Why a picture cannot be used, or null.
export function customImageProblem(width, height) {
  if (width > height) return "it is landscape; rotate it to portrait first";
  if (width < SMALLEST_WIDTH) {
    return `it is only ${width} × ${height} px; use at least ${recommendedSizes().card}`;
  }
  return null;
}

// Things worth checking on a picture that can be used.
export function customImageNotes(image) {
  const notes = [];
  const { width, height, bleedIncluded } = image;
  const crop = customCrop(width, height, bleedIncluded);
  const sides = 1 - crop.width / width;
  const ends = 1 - crop.height / height;
  if (Math.max(sides, ends) > NOTICEABLE_CROP) {
    const where = sides > ends ? "left and right" : "top and bottom";
    notes.push(
      `Not card-shaped, so ${Math.round(Math.max(sides, ends) * 100)}% is cropped from the ${where}.`,
    );
  }
  const dpi = customImageDpi(image);
  // A hair under 300 is rounding, e.g. a 744 px wide export.
  if (dpi < MPC_MINIMUM_DPI - 6) {
    notes.push(`Low resolution (${dpi} DPI at card size); it may print soft.`);
  }
  return notes;
}

export function recommendedSizes() {
  const card = {
    width: Math.ceil((CARD_SIZE_MM.width / 25.4) * MPC_MINIMUM_DPI),
    height: Math.ceil((CARD_SIZE_MM.height / 25.4) * MPC_MINIMUM_DPI),
  };
  const template = outputSize(MPC_MINIMUM_DPI);
  return {
    card: `${card.width} × ${card.height} px`,
    template: `${template.width} × ${template.height} px`,
  };
}

export function cardNameFromFile(fileName) {
  return fileName
    .replace(/\.[a-z\d]+$/i, "")
    .replace(/[_\s]+/g, " ")
    .trim() || "Custom card";
}

// A card that exists only as an upload.
export function makeCustomCard(id, name, image) {
  return {
    id: `custom:${id}`,
    name,
    set: "custom",
    set_name: "Custom art",
    collector_number: "art",
    custom: true,
    image_uris: { png: image.url },
    custom_image: image,
  };
}

// A copy of a Scryfall card with one face's picture replaced. `original` is
// kept so the scan can be put back.
export function withCustomFace(card, faceIndex, id, image) {
  const original = card.original || card;
  const replacement = { image_uris: { png: image.url }, custom_image: image };
  const replaced = { ...card, id: `${original.id}:custom:${id}`, original };
  if (card.image_uris) return { ...replaced, ...replacement };
  replaced.card_faces = card.card_faces.map((face, index) =>
    index === faceIndex ? { ...face, ...replacement } : face);
  return replaced;
}

export function hasCustomImage(card) {
  return Boolean(card.custom_image || card.card_faces?.some((face) => face.custom_image));
}

// What the image pipeline should know about a face. A Scryfall card's layout,
// stamp and copyright line describe its scan, not the picture replacing it.
export function pipelineCard(card, face) {
  if (!face.custom_image) return card;
  return {
    id: card.id,
    name: face.name || card.name,
    // Mirrors the art into the bleed unless the edge is one solid colour.
    border_color: "borderless",
    custom_image: {
      width: face.custom_image.width,
      height: face.custom_image.height,
      bleedIncluded: face.custom_image.bleedIncluded,
    },
  };
}
