import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  cardNameFromFile,
  CUSTOM_IMAGE_TYPES,
  customCrop,
  customImageDpi,
  customImageNotes,
  customImageProblem,
  guessBleedIncluded,
  hasCustomImage,
  isImageFile,
  makeCustomCard,
  pipelineCard,
  recommendedSizes,
  shouldUseAi,
  withCustomFace,
} from "../docs/custom-art.mjs";
import { preparedImageKey } from "../docs/prepared-image-key.mjs";

test("recognises common card and template sizes", () => {
  for (const [width, height] of [[745, 1040], [744, 1039], [1500, 2100], [750, 1050], [1488, 2079]]) {
    assert.equal(guessBleedIncluded(width, height), false, `${width}x${height}`);
  }
  for (const [width, height] of [[822, 1122], [1644, 2244], [3288, 4488], [825, 1125]]) {
    assert.equal(guessBleedIncluded(width, height), true, `${width}x${height}`);
  }
  assert.equal(guessBleedIncluded(1000, 1000), false);
});

test("crops to the card's shape without stretching", () => {
  const wide = customCrop(1000, 1000, false);
  assert.equal(wide.height, 1000);
  assert.ok(Math.abs(wide.width / wide.height - 63 / 88) < 1e-9);
  assert.equal(wide.x, (1000 - wide.width) / 2);
  const template = customCrop(822, 1122, true);
  assert.ok(Math.abs(template.width - 822) < 1e-6 && Math.abs(template.height - 1122) < 1e-6);
});

test("reports resolution, crops and unusable pictures", () => {
  assert.equal(customImageDpi({ width: 1644, height: 2244, bleedIncluded: true }), 600);
  assert.deepEqual(customImageNotes({ width: 745, height: 1040, bleedIncluded: false }), []);
  assert.match(customImageNotes({ width: 400, height: 559, bleedIncluded: false })[0], /Low resolution/);
  assert.match(customImageNotes({ width: 1500, height: 1500, bleedIncluded: false })[0], /left and right/);
  assert.match(customImageProblem(1040, 745), /landscape/);
  assert.match(customImageProblem(100, 140), /only 100/);
  assert.equal(customImageProblem(745, 1040), null);
  assert.deepEqual(recommendedSizes(), { card: "745 × 1040 px", template: "822 × 1122 px" });
});

test("uses AI only where an upload needs enlarging", () => {
  assert.equal(shouldUseAi(822, 1644), true);
  assert.equal(shouldUseAi(1644, 1644), false);
  assert.equal(shouldUseAi(2000, 3288), false);
});

test("replaces one face and keeps the original card", () => {
  const image = { url: "blob:x", width: 745, height: 1040, bleedIncluded: false };
  const card = {
    id: "dfc",
    name: "A // B",
    set: "sld",
    security_stamp: "oval",
    card_faces: [{ name: "A", image_uris: { png: "a" } }, { name: "B", image_uris: { png: "b" } }],
  };
  const replaced = withCustomFace(card, 1, "1", image);
  assert.equal(replaced.card_faces[0].image_uris.png, "a");
  assert.equal(replaced.card_faces[1].image_uris.png, "blob:x");
  assert.equal(withCustomFace(replaced, 0, "2", image).original, card);
  assert.equal(pipelineCard(replaced, replaced.card_faces[0]), replaced);
  const upload = pipelineCard(replaced, replaced.card_faces[1]);
  assert.equal(upload.security_stamp, undefined);
  assert.equal(upload.set, undefined);
  assert.equal(makeCustomCard("1", "Mine", image).image_uris.png, "blob:x");
  assert.equal(cardNameFromFile("My_cool  card.v2.png"), "My cool card.v2");
});

const upload = (overrides = {}) => ({
  url: "blob:upload",
  width: 745,
  height: 1040,
  bleedIncluded: false,
  ...overrides,
});

test("tells image files from decklists by their type", () => {
  for (const type of CUSTOM_IMAGE_TYPES) assert.equal(isImageFile({ type }), true, type);
  for (const type of ["text/plain", "application/pdf", ""]) {
    assert.equal(isImageFile({ type }), false, type);
  }
});

test("the page offers the file types and sizes the code supports", async () => {
  const html = await readFile(new URL("../docs/index.html", import.meta.url), "utf8");
  const accept = html.match(/id="custom-art-file"[^>]*accept="([^"]+)"/)[1];
  assert.deepEqual(accept.split(","), CUSTOM_IMAGE_TYPES);
  const guide = html.match(/<section id="custom-art-section"[\s\S]*?<\/section>/)[0];
  for (const size of Object.values(recommendedSizes())) assert.ok(guide.includes(size), size);
});

test("does not mistake pictures of other shapes for ones with bleed", () => {
  // Either side of the card (0.716) and template (0.733) shapes, and beyond.
  assert.equal(guessBleedIncluded(724, 1000), false);
  assert.equal(guessBleedIncluded(725, 1000), true);
  assert.equal(guessBleedIncluded(745, 1000), true);
  assert.equal(guessBleedIncluded(746, 1000), false);
  assert.equal(guessBleedIncluded(600, 1000), false);
});

test("every crop is centred, inside the picture and the right shape", () => {
  for (const [width, height] of [[745, 1040], [1000, 1000], [400, 2000], [822, 1122], [3001, 4199]]) {
    for (const bleedIncluded of [false, true]) {
      const crop = customCrop(width, height, bleedIncluded);
      const label = `${width}x${height} bleed ${bleedIncluded}`;
      const ratio = bleedIncluded ? 822 / 1122 : 63 / 88;
      assert.ok(Math.abs(crop.width / crop.height - ratio) < 1e-9, label);
      assert.ok(crop.x >= 0 && crop.y >= 0, label);
      assert.ok(Math.abs(crop.x * 2 + crop.width - width) < 1e-9, label);
      assert.ok(Math.abs(crop.y * 2 + crop.height - height) < 1e-9, label);
      // Only one dimension is ever cut.
      assert.ok(Math.min(crop.x, crop.y) < 1e-9, label);
    }
  }
});

test("a picture too tall for a card loses its top and bottom", () => {
  const crop = customCrop(630, 1000, false);
  assert.ok(Math.abs(crop.height - 880) < 1e-9);
  assert.ok(Math.abs(crop.y - 60) < 1e-9);
  assert.deepEqual(customImageNotes(upload({ width: 1260, height: 2000 })), [
    "Not card-shaped, so 12% is cropped from the top and bottom.",
  ]);
});

test("resolution is measured on the cropped picture at its printed size", () => {
  assert.equal(customImageDpi(upload()), 300);
  assert.equal(customImageDpi(upload({ width: 1490, height: 2080 })), 600);
  assert.equal(customImageDpi(upload({ width: 822, height: 1122, bleedIncluded: true })), 300);
  // Extra width that will be cropped away does not count.
  assert.equal(customImageDpi(upload({ width: 1040 })), 300);
});

test("warns about low resolution only when it is really below 300 DPI", () => {
  assert.deepEqual(customImageNotes(upload({ width: 744, height: 1039 })), []);
  assert.deepEqual(customImageNotes(upload({ width: 730, height: 1020 })), []);
  assert.match(customImageNotes(upload({ width: 720, height: 1006 })).join(), /^Low resolution \(290 DPI/);
  // A small square has both problems.
  assert.equal(customImageNotes(upload({ width: 500, height: 500 })).length, 2);
});

test("changing the bleed setting to the wrong one is pointed out by the crop", () => {
  const image = upload({ width: 822, height: 1122, bleedIncluded: true });
  assert.deepEqual(customImageNotes(image), []);
  assert.match(customImageNotes({ ...image, bleedIncluded: false })[0], /left and right/);
});

test("accepts portrait and square pictures from 200 px wide", () => {
  assert.equal(customImageProblem(200, 280), null);
  assert.equal(customImageProblem(800, 800), null);
  assert.match(customImageProblem(199, 280), /use at least 745 × 1040 px/);
  // Being landscape is the more useful thing to say about a small picture.
  assert.match(customImageProblem(150, 100), /landscape/);
});

test("AI limits: at most 1400 px wide and at least 1.5 times larger", () => {
  assert.equal(shouldUseAi(1400, 2100), true);
  assert.equal(shouldUseAi(1401, 3288), false);
  assert.equal(shouldUseAi(1000, 1500), true);
  assert.equal(shouldUseAi(1000, 1499), false);
});

test("names cards after their files", () => {
  for (const [file, name] of [
    ["Sol Ring.png", "Sol Ring"],
    ["sol_ring__alt.JPEG", "sol ring alt"],
    ["Jötun Grunt.webp", "Jötun Grunt"],
    ["No Extension", "No Extension"],
    ["Mr. Fox.png", "Mr. Fox"],
    ["  _padded_ .png", "padded"],
    [".png", "Custom card"],
    ["___.jpg", "Custom card"],
  ]) {
    assert.equal(cardNameFromFile(file), name, file);
  }
});

test("a card made from an upload is marked as the user's own", () => {
  const image = upload();
  const card = makeCustomCard("abc", "Mine", image);
  assert.equal(card.id, "custom:abc");
  assert.equal(card.name, "Mine");
  assert.equal(card.custom, true);
  assert.equal(card.custom_image, image);
  assert.equal(hasCustomImage(card), true);
  assert.equal(card.original, undefined);
});

test("replacing a single-faced scan leaves the Scryfall card untouched", () => {
  const card = { id: "one", name: "Sol Ring", artist: "Someone", image_uris: { png: "scan", large: "l" } };
  const before = structuredClone(card);
  const first = withCustomFace(card, 0, "1", upload());
  assert.deepEqual(card, before);
  assert.equal(hasCustomImage(card), false);
  assert.equal(hasCustomImage(first), true);
  assert.equal(first.name, "Sol Ring");
  assert.equal(first.id, "one:custom:1");
  assert.equal(first.custom, undefined);

  // Choosing again replaces the picture and still goes back to the scan.
  const second = withCustomFace(first, 0, "2", upload({ url: "blob:second" }));
  assert.equal(second.id, "one:custom:2");
  assert.equal(second.image_uris.png, "blob:second");
  assert.equal(second.original, card);
});

test("both faces can carry different pictures", () => {
  const card = {
    id: "dfc",
    name: "A // B",
    card_faces: [{ name: "A", image_uris: { png: "a" } }, { name: "B", image_uris: { png: "b" } }],
  };
  const before = structuredClone(card);
  const front = withCustomFace(card, 0, "1", upload({ url: "blob:front" }));
  const both = withCustomFace(front, 1, "2", upload({ url: "blob:back" }));
  assert.deepEqual(both.card_faces.map((face) => face.image_uris.png), ["blob:front", "blob:back"]);
  assert.deepEqual(both.card_faces.map((face) => face.name), ["A", "B"]);
  assert.equal(front.card_faces[1].custom_image, undefined);
  assert.deepEqual(card, before);
});

test("the image pipeline gets the picture's size and bleed, not the card's print details", () => {
  const image = upload({ bleedIncluded: true });
  const card = withCustomFace({
    id: "one",
    name: "Sol Ring",
    border_color: "black",
    security_stamp: "oval",
    frame: "2015",
    image_uris: { png: "scan" },
  }, 0, "1", image);
  assert.deepEqual(pipelineCard(card, card), {
    id: "one:custom:1",
    name: "Sol Ring",
    border_color: "borderless",
    custom_image: { width: 745, height: 1040, bleedIncluded: true },
  });
});

test("a new picture or bleed setting never reuses an older prepared image", () => {
  const scan = { id: "one", name: "Sol Ring", image_uris: { png: "scan" } };
  const keyFor = (card) => preparedImageKey(card, card, 0, {}, "auto", "auto", {
    upscaler: "resize",
    dpi: 300,
  });
  const added = withCustomFace(scan, 0, "1", upload());
  const included = withCustomFace(added, 0, "2", upload({ bleedIncluded: true }));
  assert.equal(new Set([scan, added, included].map(keyFor)).size, 3);
});
