import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildPdf,
  cardMarks,
  CUT_GUIDE_STYLES,
  cutGuides,
  DEFAULT_HOME_BLEED_MM,
  HOME_BLEED_OPTIONS_MM,
  homePrintCrop,
  lightUnderMarks,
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

test("guides on a part-filled sheet sit beside cards, and marks follow the cut lines", () => {
  const { slots } = sheetLayout(PAPER_SIZES.letter, 1);
  const used = slots.slice(0, 4);
  for (const [x1, y1, x2, y2] of cutGuides(used, 1, PAPER_SIZES.letter)) {
    assert.ok(used.some(({ x, y }) =>
      Math.max(x1, x2) >= x - 1.6 && Math.min(x1, x2) <= x + 64.6 &&
      Math.max(y1, y2) >= y - 1.6 && Math.min(y1, y2) <= y + 89.6));
  }
  assert.equal(cardMarks(used, 1, "corners").length, 4 * 8);
  for (const [x1, y1, x2, y2] of cardMarks([{ x: 10, y: 20 }], 1, "corners")) {
    assert.ok((x1 === x2 && [10, 73].includes(x1)) || (y1 === y2 && [20, 108].includes(y1)));
  }
  assert.equal(cardMarks(used, 1, "outline").length, 4 * 4);
});

test("marks turn black over light borders and stay white over dark ones", async () => {
  const pixels = (shade) => {
    const data = new Uint8ClampedArray(65 * 90 * 4);
    for (let index = 0; index < data.length; index += 1) {
      data[index] = shade(Math.floor(index / 4) % 65);
    }
    return { width: 65, height: 90, data };
  };
  assert.deepEqual(lightUnderMarks(pixels(() => 245), 1, "outline"), [true, true, true, true]);
  assert.ok(lightUnderMarks(pixels(() => 15), 1, "corners").every((light) => !light));
  // Dark left half, light right half: only the right side goes black.
  const mixed = lightUnderMarks(pixels((x) => (x < 34 ? 10 : 245)), 1, "outline");
  assert.deepEqual([mixed[1], mixed[3]], [true, false]);

  const jpeg = new Blob([Uint8Array.of(0xff, 0xd8)]);
  const { blob } = buildPdf({
    images: [{ jpeg, width: 1, height: 1, lightMarks: [true, true, true, true] }],
    order: [0],
    paper: PAPER_SIZES.letter,
    bleedMm: 1,
    guides: "outline",
  });
  assert.doesNotMatch(await blob.text(), /1 G /);
});

// ---------- Reading the finished PDF back ----------

const MM = 72 / 25.4;
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 0.002, `${message ?? ""} ${actual} is not ${expected}`);

function fakeImage(bytes, extra = {}) {
  return { jpeg: new Blob([Uint8Array.from(bytes)]), width: 1535, height: 2126, ...extra };
}

// Follows the PDF the way a viewer does: the cross-reference table, then the
// catalog, the page tree, and each page's content and pictures.
async function readPdf(blob) {
  const text = Buffer.from(await blob.arrayBuffer()).toString("latin1");
  const tableStart = Number(text.match(/startxref\n(\d+)\n%%EOF\n$/)[1]);
  const table = text.slice(tableStart).match(/^xref\n0 (\d+)\n0000000000 65535 f \n((?:\d{10} 00000 n \n)*)/);
  const offsets = table[2].match(/\d{10}/g).map(Number);
  assert.equal(offsets.length + 1, Number(table[1]));
  assert.equal(Number(text.match(/\/Size (\d+)/)[1]), Number(table[1]));

  const object = (number) => {
    const head = `${number} 0 obj\n`;
    const start = offsets[number - 1];
    assert.ok(text.startsWith(head, start), `object ${number} is not at its offset`);
    const dictionary = text.slice(start + head.length, text.indexOf("\n", start + head.length));
    const length = dictionary.match(/\/Length (\d+)/);
    let stream = null;
    let end = start + head.length + dictionary.length + 1;
    if (length) {
      assert.ok(text.startsWith("stream\n", end), `object ${number} has no stream`);
      end += 7;
      stream = text.slice(end, end + Number(length[1]));
      end += stream.length;
      assert.ok(text.startsWith("\nendstream\n", end), `object ${number} has a wrong length`);
      end += 11;
    }
    assert.ok(text.startsWith("endobj", end), `object ${number} does not end`);
    return { dictionary, stream };
  };

  const root = object(Number(text.match(/\/Root (\d+) 0 R/)[1])).dictionary;
  const tree = object(Number(root.match(/\/Pages (\d+) 0 R/)[1])).dictionary;
  const kids = [...tree.match(/\/Kids \[([^\]]*)\]/)[1].matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
  assert.equal(Number(tree.match(/\/Count (\d+)/)[1]), kids.length);
  const pages = kids.map((kid) => {
    const { dictionary } = object(kid);
    const content = object(Number(dictionary.match(/\/Contents (\d+) 0 R/)[1])).stream;
    const pictures = new Map([...dictionary.matchAll(/\/(Im\d+) (\d+) 0 R/g)]
      .map((m) => [m[1], object(Number(m[2]))]));
    return {
      size: dictionary.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/).slice(1).map(Number),
      content,
      pictures,
      cards: [...content.matchAll(/q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm \/(Im\d+) Do Q/g)]
        .map((m) => {
          const [width, height, x, y] = m.slice(1, 5).map(Number);
          return { width, height, x, y, name: m[5] };
        }),
    };
  });
  return { text, pages };
}

test("the page's choices are the ones the PDF code supports", async () => {
  const html = await readFile(new URL("../docs/index.html", import.meta.url), "utf8");
  const options = (id) => [...html
    .match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`))[0]
    .matchAll(/value="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(options("pdf-paper").sort(), Object.keys(PAPER_SIZES).sort());
  assert.deepEqual(options("pdf-bleed").map(Number), HOME_BLEED_OPTIONS_MM);
  assert.deepEqual(options("pdf-guides"), CUT_GUIDE_STYLES);
  assert.ok(HOME_BLEED_OPTIONS_MM.includes(DEFAULT_HOME_BLEED_MM));
});

test("sheets are centred three by three, row by row, without overlapping bleed", () => {
  for (const paper of Object.values(PAPER_SIZES)) {
    for (const bleed of HOME_BLEED_OPTIONS_MM) {
      const { columns, rows, slots } = sheetLayout(paper, bleed);
      assert.deepEqual([columns, rows], [3, 3]);
      near(slots[0].x, paper.width - slots[8].x - 63);
      near(slots[0].y, paper.height - slots[8].y - 88);
      slots.forEach(({ x, y }, index) => {
        near(x, slots[0].x + (index % 3) * (63 + bleed * 2));
        near(y, slots[0].y + Math.floor(index / 3) * (88 + bleed * 2));
      });
    }
  }
});

test("the crop is centred and the same part of the card at every resolution", () => {
  for (const bleed of HOME_BLEED_OPTIONS_MM) {
    for (const scale of [1, 2, 8 / 3, 4]) {
      const [width, height] = [822 * scale, 1122 * scale];
      const crop = homePrintCrop(width, height, bleed);
      near(crop.x * 2 + crop.width, width);
      near(crop.y * 2 + crop.height, height);
      assert.ok(crop.x > 0 && crop.y > 0);
      near(crop.width / scale, ((63 + bleed * 2) / 25.4) * 300);
      near(crop.height / scale, ((88 + bleed * 2) / 25.4) * 300);
    }
  }
});

test("cut guides follow the cuts, stay on the paper and off the bleed", () => {
  for (const paper of Object.values(PAPER_SIZES)) {
    for (const bleed of HOME_BLEED_OPTIONS_MM) {
      const { slots } = sheetLayout(paper, bleed);
      for (let count = 1; count <= 9; count += 1) {
        const used = slots.slice(0, count);
        for (const [x1, y1, x2, y2] of cutGuides(used, bleed, paper)) {
          assert.ok(Math.min(x1, y1, x2, y2) >= 0);
          assert.ok(Math.max(x1, x2) <= paper.width && Math.max(y1, y2) <= paper.height);
          assert.ok(Math.hypot(x2 - x1, y2 - y1) > 1, "guide too short to use");
          assert.ok(x1 === x2
            ? used.some(({ x }) => x1 === x || x1 === x + 63)
            : y1 === y2 && used.some(({ y }) => y1 === y || y1 === y + 88));
          for (const { x, y } of used) {
            assert.equal(
              Math.max(x1, x2) > x - bleed && Math.min(x1, x2) < x + 63 + bleed &&
                Math.max(y1, y2) > y - bleed && Math.min(y1, y2) < y + 88 + bleed,
              false,
            );
          }
        }
      }
      // Two per outer card edge: 12 edges on a full sheet, 4 on a single card.
      assert.equal(cutGuides(slots, bleed, paper).length, 24);
      assert.equal(cutGuides(slots.slice(0, 1), bleed, paper).length, 8);
    }
  }
});

test("corner marks reach the edge of the bleed but not beyond it", () => {
  for (const bleed of HOME_BLEED_OPTIONS_MM) {
    const marks = cardMarks([{ x: 10, y: 20 }], bleed, "corners");
    const xs = marks.flatMap(([x1, , x2]) => [x1, x2]);
    const ys = marks.flatMap(([, y1, , y2]) => [y1, y2]);
    assert.deepEqual([Math.min(...xs), Math.max(...xs)], [10 - bleed, 73 + bleed]);
    assert.deepEqual([Math.min(...ys), Math.max(...ys)], [20 - bleed, 108 + bleed]);
  }
});

test("mark colours need no pixels without guides, and weigh colours by brightness", () => {
  assert.deepEqual(lightUnderMarks(null, 1, "none"), []);
  const filled = (red, green, blue) => {
    const data = new Uint8ClampedArray(63 * 88 * 4);
    for (let index = 0; index < data.length; index += 4) data.set([red, green, blue, 255], index);
    return { width: 63, height: 88, data };
  };
  // With no bleed the marks run along the very edge of the pixels.
  for (const style of ["corners", "outline"]) {
    assert.ok(lightUnderMarks(filled(0, 255, 0), 0, style).every((light) => light === true));
    assert.ok(lightUnderMarks(filled(0, 0, 255), 0, style).every((light) => light === false));
  }
});

test("prints cards at exactly 63 x 88 mm plus bleed, on every paper and bleed", async () => {
  for (const paper of Object.values(PAPER_SIZES)) {
    for (const bleedMm of HOME_BLEED_OPTIONS_MM) {
      const { blob } = buildPdf({ images: [fakeImage([1])], order: Array(9).fill(0), paper, bleedMm });
      assert.equal(blob.type, "application/pdf");
      const { text, pages } = await readPdf(blob);
      assert.ok(text.startsWith("%PDF-"));
      near(pages[0].size[0], paper.width * MM);
      near(pages[0].size[1], paper.height * MM);
      const { slots } = sheetLayout(paper, bleedMm);
      assert.equal(pages[0].cards.length, 9);
      pages[0].cards.forEach((card, index) => {
        near(card.width, (63 + bleedMm * 2) * MM);
        near(card.height, (88 + bleedMm * 2) * MM);
        near(card.x, (slots[index].x - bleedMm) * MM);
        // PDF measures up from the bottom of the page.
        near(card.y, (paper.height - slots[index].y - 88 - bleedMm) * MM);
      });
    }
  }
});

test("starts a new page after every ninth card", async () => {
  for (const [count, expected] of [[1, [1]], [9, [9]], [10, [9, 1]], [18, [9, 9]], [99, Array(11).fill(9)]]) {
    const { blob, pageCount } = buildPdf({
      images: [fakeImage([1])],
      order: Array(count).fill(0),
      paper: PAPER_SIZES.letter,
      bleedMm: 1,
    });
    const { pages } = await readPdf(blob);
    assert.equal(pageCount, expected.length);
    assert.deepEqual(pages.map(({ cards }) => cards.length), expected);
  }
});

test("keeps the print order and gives each page only the pictures it uses", async () => {
  const order = [2, 0, 0, 1, 2, 0, 0, 0, 0, 1, 1];
  const images = [[10, 11], [20, 21, 22], [30]].map((bytes, index) =>
    fakeImage(bytes, { width: 100 + index, height: 200 + index }));
  const { pages } = await readPdf(buildPdf({
    images, order, paper: PAPER_SIZES.a4, bleedMm: 1,
  }).blob);
  assert.deepEqual(pages.flatMap(({ cards }) => cards.map(({ name }) => name)), order.map((i) => `Im${i}`));
  assert.deepEqual([...pages[0].pictures.keys()].sort(), ["Im0", "Im1", "Im2"]);
  assert.deepEqual([...pages[1].pictures.keys()], ["Im1"]);
  const { dictionary, stream } = pages[1].pictures.get("Im1");
  assert.equal(stream, "\x14\x15\x16");
  assert.match(dictionary, /\/Width 101 \/Height 201 /);
  assert.match(dictionary, /\/Filter \/DCTDecode/);
});

test("stores picture bytes unchanged, whatever they contain", async () => {
  const bytes = [
    ...Array.from({ length: 256 }, (_, value) => value),
    ...Buffer.from("\nendstream\nendobj\n9 0 obj\nxref\n"),
  ];
  const { pages } = await readPdf(buildPdf({
    images: [fakeImage(bytes), fakeImage([7])],
    order: [0, 1],
    paper: PAPER_SIZES.letter,
    bleedMm: 1,
  }).blob);
  assert.deepEqual([...Buffer.from(pages[0].pictures.get("Im0").stream, "latin1")], bytes);
  assert.equal(pages[0].pictures.get("Im1").stream, "\x07");
});

test("draws the chosen guides over the cards, or none", async () => {
  const contentFor = async (guides) => (await readPdf(buildPdf({
    images: [fakeImage([1])],
    order: [0],
    paper: PAPER_SIZES.letter,
    bleedMm: 1,
    guides,
  }).blob)).pages[0].content;
  const lines = (content) => (content.match(/ l\b/g) || []).length;

  const none = await contentFor("none");
  assert.equal(lines(none), 0);
  assert.doesNotMatch(none, / S\b/);
  // Eight guides on the paper beside a single card, plus its own marks.
  assert.equal(lines(await contentFor("corners")), 8 + 8);
  const outline = await contentFor("outline");
  assert.equal(lines(outline), 4 + 8);
  assert.ok(outline.indexOf(" Do Q") < outline.indexOf(" G "), "guides are hidden under the card");
  assert.equal(await contentFor(undefined), await contentFor("corners"));
});

test("each card's marks take their own colour", async () => {
  const { pages } = await readPdf(buildPdf({
    images: [
      fakeImage([1], { lightMarks: [false, false, false, false] }),
      fakeImage([2], { lightMarks: [true, true, true, false] }),
    ],
    order: [0, 1],
    paper: PAPER_SIZES.letter,
    bleedMm: 1,
    guides: "outline",
  }).blob);
  const strokes = pages[0].content.split("\n").filter((line) => line.endsWith(" S"));
  const count = (line) => line.match(/ l\b/g).length;
  const white = strokes.filter((line) => line.startsWith("1 G "));
  const black = strokes.filter((line) => line.startsWith("0 G "));
  assert.deepEqual(white.map(count), [5]);
  assert.deepEqual(black.map(count), [3]);
});

test("refuses to make an empty PDF", () => {
  assert.throws(
    () => buildPdf({ images: [], order: [], paper: PAPER_SIZES.a4, bleedMm: 1 }),
    /no cards to print/,
  );
});
