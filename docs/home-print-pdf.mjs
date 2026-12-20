// Lays prepared cards out on Letter or A4 sheets for printing at home. Cards
// are drawn at exactly 63 x 88 mm, nine to a page, each with a thin strip of
// its own bleed so a slightly crooked cut does not show white. The PDF is
// written directly: JPEG images, vector cut guides, nothing else.

import { CARD_SIZE_MM, MPC_TEMPLATE_SIZE_MM } from "./print-geometry.mjs?v=4";

const POINTS_PER_MM = 72 / 25.4;
const GUIDE_LENGTH_MM = 5;
const GUIDE_GAP_MM = 0.5;

export const PAPER_SIZES = {
  letter: { label: "US Letter", width: 215.9, height: 279.4 },
  a4: { label: "A4", width: 210, height: 297 },
};
// Beyond 1.5 mm the outer cards on Letter reach the strip along the paper's
// edge that home printers leave blank.
export const HOME_BLEED_OPTIONS_MM = [0, 0.5, 1, 1.5];
export const DEFAULT_HOME_BLEED_MM = 1;

// Card positions on one sheet, in mm from the top left corner, row by row.
export function sheetLayout(paper, bleedMm) {
  const cellWidth = CARD_SIZE_MM.width + bleedMm * 2;
  const cellHeight = CARD_SIZE_MM.height + bleedMm * 2;
  const columns = Math.floor(paper.width / cellWidth);
  const rows = Math.floor(paper.height / cellHeight);
  const left = (paper.width - columns * cellWidth) / 2;
  const top = (paper.height - rows * cellHeight) / 2;
  const slots = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      slots.push({
        x: left + column * cellWidth + bleedMm,
        y: top + row * cellHeight + bleedMm,
      });
    }
  }
  return { columns, rows, slots };
}

// The part of a prepared MPC image (any resolution) that is the card plus
// `bleedMm` on each side, in pixels.
export function homePrintCrop(width, height, bleedMm) {
  const cropWidth = (width * (CARD_SIZE_MM.width + bleedMm * 2)) / MPC_TEMPLATE_SIZE_MM.width;
  const cropHeight = (height * (CARD_SIZE_MM.height + bleedMm * 2)) / MPC_TEMPLATE_SIZE_MM.height;
  return {
    x: (width - cropWidth) / 2,
    y: (height - cropHeight) / 2,
    width: cropWidth,
    height: cropHeight,
  };
}

// Short lines in the page margins, lined up with every cut. They stay
// outside the cards' bleed, so none is left on a trimmed card.
export function cutGuides(slots, bleedMm, paper) {
  const lefts = slots.map(({ x }) => x);
  const tops = slots.map(({ y }) => y);
  const box = {
    left: Math.min(...lefts) - bleedMm - GUIDE_GAP_MM,
    right: Math.max(...lefts) + CARD_SIZE_MM.width + bleedMm + GUIDE_GAP_MM,
    top: Math.min(...tops) - bleedMm - GUIDE_GAP_MM,
    bottom: Math.max(...tops) + CARD_SIZE_MM.height + bleedMm + GUIDE_GAP_MM,
  };
  const cuts = (starts, size) => [
    ...new Set(starts.flatMap((start) => [start, start + size]).map((value) => value.toFixed(3))),
  ].map(Number);
  const lines = [];
  for (const x of cuts(lefts, CARD_SIZE_MM.width)) {
    lines.push([x, Math.max(0, box.top - GUIDE_LENGTH_MM), x, box.top]);
    lines.push([x, box.bottom, x, Math.min(paper.height, box.bottom + GUIDE_LENGTH_MM)]);
  }
  for (const y of cuts(tops, CARD_SIZE_MM.height)) {
    lines.push([Math.max(0, box.left - GUIDE_LENGTH_MM), y, box.left, y]);
    lines.push([box.right, y, Math.min(paper.width, box.right + GUIDE_LENGTH_MM), y]);
  }
  return lines;
}

const points = (mm) => (mm * POINTS_PER_MM).toFixed(3);

function pageContent(cards, slots, paper, bleedMm, guides) {
  const commands = [];
  cards.forEach((image, index) => {
    const { x, y } = slots[index];
    const width = CARD_SIZE_MM.width + bleedMm * 2;
    const height = CARD_SIZE_MM.height + bleedMm * 2;
    // PDF coordinates start at the bottom left.
    const bottom = paper.height - (y - bleedMm) - height;
    commands.push(
      `q ${points(width)} 0 0 ${points(height)} ${points(x - bleedMm)} ${points(bottom)} cm /Im${image} Do Q`,
    );
  });
  if (guides) {
    commands.push("0.5 w 0 G");
    for (const [x1, y1, x2, y2] of cutGuides(slots.slice(0, cards.length), bleedMm, paper)) {
      commands.push(
        `${points(x1)} ${points(paper.height - y1)} m ${points(x2)} ${points(paper.height - y2)} l S`,
      );
    }
  }
  return commands.join("\n");
}

// `images` is [{ jpeg: Blob, width, height }], already cropped with
// homePrintCrop(); `order` lists an image index per printed card, so copies
// repeat an index and the picture itself is stored once.
export function buildPdf({ images, order, paper, bleedMm, guides = true }) {
  if (order.length === 0) throw new Error("There are no cards to print.");
  const { slots } = sheetLayout(paper, bleedMm);
  const parts = [];
  const offsets = [];
  let position = 0;
  const write = (part) => {
    const data = typeof part === "string" ? new TextEncoder().encode(part) : part;
    parts.push(data);
    position += data.size ?? data.length;
  };
  const writeObject = (number, dictionary, stream = null) => {
    offsets[number] = position;
    write(`${number} 0 obj\n${dictionary}\n`);
    if (stream !== null) {
      write("stream\n");
      write(stream);
      write("\nendstream\n");
    }
    write("endobj\n");
  };

  const pageCount = Math.ceil(order.length / slots.length);
  const imageObject = (index) => 3 + index;
  const pageObject = (page) => 3 + images.length + page * 2;
  // The bytes after the header mark the file as binary.
  write("%PDF-1.4\n");
  write(Uint8Array.of(0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a));
  // Asks the print dialog not to shrink the page, which would shrink cards.
  writeObject(1, "<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>");
  const kids = Array.from({ length: pageCount }, (_, page) => `${pageObject(page)} 0 R`);
  writeObject(2, `<< /Type /Pages /Count ${pageCount} /Kids [${kids.join(" ")}] >>`);
  images.forEach(({ jpeg, width, height }, index) => {
    writeObject(
      imageObject(index),
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>`,
      jpeg,
    );
  });
  for (let page = 0; page < pageCount; page += 1) {
    const cards = order.slice(page * slots.length, (page + 1) * slots.length);
    const content = pageContent(cards, slots, paper, bleedMm, guides);
    const resources = [...new Set(cards)]
      .map((index) => `/Im${index} ${imageObject(index)} 0 R`)
      .join(" ");
    writeObject(
      pageObject(page),
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points(paper.width)} ${points(paper.height)}] ` +
        `/Resources << /XObject << ${resources} >> >> /Contents ${pageObject(page) + 1} 0 R >>`,
    );
    writeObject(pageObject(page) + 1, `<< /Length ${content.length} >>`, content);
  }

  const tableStart = position;
  const entries = offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
  write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${entries.join("")}`);
  write(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${tableStart}\n%%EOF\n`);
  return { blob: new Blob(parts, { type: "application/pdf" }), pageCount };
}
