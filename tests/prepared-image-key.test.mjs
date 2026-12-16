import assert from "node:assert/strict";
import test from "node:test";

import {
  preparedFaceGroupKey,
  preparedImageKey,
} from "../docs/prepared-image-key.mjs";

const card = { id: "card-1" };
const face = { image_uris: { png: "https://example.test/card.png" } };
const disabled = { enabled: false, oval: false, triangle: false };

test("recognizes an unchanged prepared face with the same stamp settings", () => {
  assert.equal(
    preparedImageKey(card, face, 0, disabled),
    preparedImageKey({ ...card }, { ...face }, 0, { ...disabled }),
  );
});

test("separates changed faces, images, and enabled stamp types", () => {
  const base = preparedImageKey(card, face, 0, disabled);
  assert.notEqual(
    base,
    preparedImageKey({ id: "card-2" }, face, 0, disabled),
  );
  assert.notEqual(base, preparedImageKey(card, face, 1, disabled));
  assert.notEqual(
    base,
    preparedImageKey(
      card,
      { image_uris: { png: "https://example.test/alternate.png" } },
      0,
      disabled,
    ),
  );
  assert.notEqual(
    base,
    preparedImageKey(card, face, 0, {
      enabled: true,
      oval: true,
      triangle: false,
    }),
  );
  assert.notEqual(
    base,
    preparedImageKey(card, face, 0, disabled, "on"),
  );
  assert.notEqual(
    base,
    preparedImageKey(card, face, 0, disabled, "auto", "on"),
  );
});

test("ignores stamp choices while stamp removal is disabled", () => {
  assert.equal(
    preparedImageKey(card, face, 0, disabled),
    preparedImageKey(card, face, 0, {
      enabled: false,
      oval: true,
      triangle: true,
    }),
  );
  assert.equal(
    preparedFaceGroupKey(card, disabled),
    preparedFaceGroupKey(card, {
      enabled: false,
      oval: true,
      triangle: true,
    }),
  );
});

test("separates print settings only when they are given", () => {
  const ai600 = { upscaler: "realesr-general-x4v3", dpi: 600 };
  const base = preparedImageKey(card, face, 0, disabled, "auto", "auto", ai600);
  assert.equal(base, preparedImageKey(card, face, 0, disabled, "auto", "auto", { ...ai600 }));
  assert.notEqual(base, preparedImageKey(card, face, 0, disabled, "auto", "auto", { ...ai600, dpi: 800 }));
  assert.notEqual(base, preparedImageKey(card, face, 0, disabled, "auto", "auto", { ...ai600, upscaler: "resize" }));
  assert.notEqual(base, preparedImageKey(card, face, 0, disabled));
  assert.equal(preparedImageKey(card, face, 0, disabled), preparedImageKey(card, face, 0, disabled, "auto", "auto", null));
  assert.notEqual(
    preparedFaceGroupKey(card, disabled, ai600),
    preparedFaceGroupKey(card, disabled, { ...ai600, dpi: 1200 }),
  );
});

test("separates the copyright-line setting and its per-face override", () => {
  const base = preparedImageKey(card, face, 0, disabled);
  assert.equal(base, preparedImageKey(card, face, 0, disabled, "auto", "auto", null, {}));
  assert.notEqual(
    base,
    preparedImageKey(card, face, 0, disabled, "auto", "auto", null, { removal: true }),
  );
  assert.notEqual(
    base,
    preparedImageKey(card, face, 0, disabled, "auto", "auto", null, { mode: "on" }),
  );
  assert.notEqual(
    preparedFaceGroupKey(card, disabled),
    preparedFaceGroupKey(card, disabled, null, true),
  );
});
