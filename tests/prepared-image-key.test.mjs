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
