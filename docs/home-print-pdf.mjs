// Lays prepared cards out on Letter or A4 sheets for printing at home. Cards
// are drawn at exactly 63 x 88 mm, nine to a page, each with a thin strip of
// its own bleed so a slightly crooked cut does not show white. The PDF is
// written directly: JPEG images, vector cut guides, nothing else.

import { CARD_SIZE_MM, MPC_TEMPLATE_SIZE_MM } from "./print-geometry.mjs?v=4";

const POINTS_PER_MM = 72 / 25.4;
const GUIDE_LENGTH_MM = 5;
const GUIDE_GAP_MM = 0.5;
const CORNER_MARK_MM = 5;
export const CUT_GUIDE_STYLES = ["corners", "outline", "none"];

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

// Short lines lined up with the cuts, beside each card edge that faces empty
// paper. They line up a ruler or trimmer and stay outside every card's bleed.
export function cutGuides(slots, bleedMm, paper) {
  const { width, height } = CARD_SIZE_MM;
  const near = bleedMm + GUIDE_GAP_MM;
  const far = near + GUIDE_LENGTH_MM;
  const occupied = (x, y) => slots.some(
    (slot) => Math.abs(slot.x - x) < 0.01 && Math.abs(slot.y - y) < 0.01,
  );
  const stepX = width + bleedMm * 2;
  const stepY = height + bleedMm * 2;
  const lines = [];
  for (const { x, y } of slots) {
    for (const cut of [x, x + width]) {
      if (!occupied(x, y - stepY)) lines.push([cut, Math.max(0, y - far), cut, y - near]);
      if (!occupied(x, y + stepY)) {
        lines.push([cut, y + height + near, cut, Math.min(paper.height, y + height + far)]);
      }
    }
    for (const cut of [y, y + height]) {
      if (!occupied(x - stepX, y)) lines.push([Math.max(0, x - far), cut, x - near, cut]);
      if (!occupied(x + stepX, y)) {
        lines.push([x + width + near, cut, Math.min(paper.width, x + width + far), cut]);
      }
    }
  }
  return lines;
}

// Lines on each card's own cut line: an angle at every corner, or the whole
// outline. Corner marks reach out through the bleed to its edge.
export function cardMarks(slots, bleedMm, style) {
  const { width, height } = CARD_SIZE_MM;
  return slots.flatMap(({ x, y }) => {
    const right = x + width;
    const bottom = y + height;
    if (style === "outline") {
      return [
        [x, y, right, y],
        [right, y, right, bottom],
        [right, bottom, x, bottom],
        [x, bottom, x, y],
      ];
    }
    return [[x, 1], [right, -1]].flatMap(([cornerX, inX]) =>
      [[y, 1], [bottom, -1]].flatMap(([cornerY, inY]) => [
        [cornerX - inX * bleedMm, cornerY, cornerX + inX * CORNER_MARK_MM, cornerY],
        [cornerX, cornerY - inY * bleedMm, cornerX, cornerY + inY * CORNER_MARK_MM],
      ]));
  });
}

// For each of a card's marks, whether it crosses light pixels and so has to be
// black instead of white. `pixels` is the cropped card's ImageData.
export function lightUnderMarks(pixels, bleedMm, style) {
  if (style === "none") return [];
  const { width, height, data } = pixels;
  const scaleX = width / (CARD_SIZE_MM.width + bleedMm * 2);
  const scaleY = height / (CARD_SIZE_MM.height + bleedMm * 2);
  const samples = 100;
  return cardMarks([{ x: bleedMm, y: bleedMm }], bleedMm, style).map(([x1, y1, x2, y2]) => {
    let total = 0;
    for (let index = 0; index < samples; index += 1) {
      const along = (index + 0.5) / samples;
      const x = Math.min(width - 1, Math.floor((x1 + (x2 - x1) * along) * scaleX));
      const y = Math.min(height - 1, Math.floor((y1 + (y2 - y1) * along) * scaleY));
      const offset = (y * width + x) * 4;
      total += data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114;
    }
    return total / samples > 128;
  });
}

const points = (mm) => (mm * POINTS_PER_MM).toFixed(3);

function pageContent(cards, slots, paper, bleedMm, guides, images) {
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
  if (guides !== "none") {
    const used = slots.slice(0, cards.length);
    const stroke = (lines) => lines.map(([x1, y1, x2, y2]) =>
      `${points(x1)} ${points(paper.height - y1)} m ${points(x2)} ${points(paper.height - y2)} l`,
    ).join(" ") + " S";
    // White over dark borders, black over light ones and on the paper.
    const marks = used.flatMap((slot, index) =>
      cardMarks([slot], bleedMm, guides).map((line, mark) => ({
        line,
        light: Boolean(images[cards[index]].lightMarks?.[mark]),
      })));
    commands.push("2 J 0.75 w");
    for (const light of [false, true]) {
      const lines = marks.filter((mark) => mark.light === light).map(({ line }) => line);
      if (lines.length) commands.push(`${light ? 0 : 1} G ${stroke(lines)}`);
    }
    commands.push(`0 J 0.5 w 0 G ${stroke(cutGuides(used, bleedMm, paper))}`);
  }
  return commands.join("\n");
}

// `images` is [{ jpeg: Blob, width, height, lightMarks }], already cropped
// with homePrintCrop(), `lightMarks` from lightUnderMarks(); `order` lists an image index per printed card, so copies
// repeat an index and the picture itself is stored once.
export function buildPdf({ images, order, paper, bleedMm, guides = "corners" }) {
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
    const content = pageContent(cards, slots, paper, bleedMm, guides, images);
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
