// MTG cards are 63 x 88 mm. MPC's poker-card upload template is 822 x 1122 px
// at 300 DPI (2.74 x 3.74 in): the 2.5 x 3.5 in cut plus 36 px of bleed per
// side. Padding the scan so its physical size matches that template keeps the
// output at MPC's aspect ratio, so the uploader neither stretches nor crops it.
// 300 DPI is MPC's stated minimum and matches Scryfall's own scan resolution;
// higher settings upscale the card.
export const CARD_SIZE_MM = { width: 63, height: 88 };
const MPC_TEMPLATE_PX_AT_300_DPI = { width: 822, height: 1122 };
export const MPC_TEMPLATE_SIZE_MM = {
  width: (MPC_TEMPLATE_PX_AT_300_DPI.width / 300) * 25.4,
  height: (MPC_TEMPLATE_PX_AT_300_DPI.height / 300) * 25.4,
};

export const MPC_MINIMUM_DPI = 300;
export const OUTPUT_DPI_OPTIONS = [MPC_MINIMUM_DPI, 600, 800, 1200];
export const DEFAULT_OUTPUT_DPI = 600;

export function bleedPadding(width, height) {
  const side = (dimension, cardMm, templateMm) =>
    Math.max(1, Math.round((dimension * (templateMm / cardMm - 1)) / 2));
  return {
    x: side(width, CARD_SIZE_MM.width, MPC_TEMPLATE_SIZE_MM.width),
    y: side(height, CARD_SIZE_MM.height, MPC_TEMPLATE_SIZE_MM.height),
  };
}

// Where the card itself sits inside the template, as fractions (0–1) of the
// template's width and height. The card is centred with equal bleed per side.
export function cardAreaInTemplate() {
  const width = CARD_SIZE_MM.width / MPC_TEMPLATE_SIZE_MM.width;
  const height = CARD_SIZE_MM.height / MPC_TEMPLATE_SIZE_MM.height;
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
}

// Exact pixel size of MPC's poker-card template at a given print resolution.
export function outputSize(dpi) {
  if (!Number.isFinite(dpi) || dpi <= 0) {
    throw new Error(`Invalid output resolution: ${dpi} DPI.`);
  }
  return {
    width: Math.round((MPC_TEMPLATE_PX_AT_300_DPI.width * dpi) / 300),
    height: Math.round((MPC_TEMPLATE_PX_AT_300_DPI.height * dpi) / 300),
  };
}
