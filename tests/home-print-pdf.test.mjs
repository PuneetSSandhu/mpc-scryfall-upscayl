import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPdf,
  cutGuides,
  HOME_BLEED_OPTIONS_MM,
  homePrintCrop,
  PAPER_SIZES,
  sheetLayout,
} from "../docs/home-print-pdf.mjs";

test("every bleed option fits nine cards on both papers, clear of the paper's edge", () => {
  for (const paper of Object.values(PAPER_SIZES)) {
    for (const bleed of HOME_BLEED_OPTIONS_MM) {
      const { slots } = sheetLayout(paper, bleed);
      assert.equal(slots.length, 9);
      for (const { x, y } of slots) {
        assert.ok(Math.min(x, y, paper.width - x - 63, paper.height - y - 88) >= 4.2);
      }
    }
  }
});

test("crops a prepared image to the card plus a thin bleed", () => {
  const crop = homePrintCrop(1644, 2244, 1);
  assert.ok(Math.abs(crop.width - (65 / 25.4) * 600) < 1e-6);
  assert.ok(Math.abs(crop.height - (90 / 25.4) * 600) < 1e-6);
});

test("cut guides never cross a card", () => {
  const { slots } = sheetLayout(PAPER_SIZES.letter, 1);
  for (const [x1, y1, x2, y2] of cutGuides(slots, 1, PAPER_SIZES.letter)) {
    for (const { x, y } of slots) {
      const overlaps = Math.max(x1, x2) > x - 1 && Math.min(x1, x2) < x + 64 &&
        Math.max(y1, y2) > y - 1 && Math.min(y1, y2) < y + 89;
      assert.equal(overlaps, false);
    }
  }
});

test("stores each picture once and paginates copies, with a valid object table", async () => {
  const jpeg = new Blob([Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)]);
  const images = [{ jpeg, width: 10, height: 14 }, { jpeg, width: 10, height: 14 }];
  const { blob, pageCount } = buildPdf({
    images,
    order: [...Array(10).fill(0), 1],
    paper: PAPER_SIZES.a4,
    bleedMm: 1,
  });
  assert.equal(pageCount, 2);
  const text = Buffer.from(await blob.arrayBuffer()).toString("latin1");
  assert.equal(text.match(/\/Subtype \/Image/g).length, 2);
  assert.equal(text.match(/ Do Q/g).length, 11);
  const start = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.equal(text.slice(start, start + 4), "xref");
  const offsets = [...text.slice(start).matchAll(/(\d{10}) 00000 n /g)].map((match) => Number(match[1]));
  offsets.forEach((offset, index) => {
    assert.ok(text.startsWith(`${index + 1} 0 obj`, offset));
  });
  assert.throws(() => buildPdf({ images, order: [], paper: PAPER_SIZES.a4, bleedMm: 1 }));
});
