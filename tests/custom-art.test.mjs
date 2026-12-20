import assert from "node:assert/strict";
import test from "node:test";
import {
  cardNameFromFile,
  customCrop,
  customImageDpi,
  customImageNotes,
  customImageProblem,
  guessBleedIncluded,
  makeCustomCard,
  pipelineCard,
  recommendedSizes,
  shouldUseAi,
  withCustomFace,
} from "../docs/custom-art.mjs";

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
