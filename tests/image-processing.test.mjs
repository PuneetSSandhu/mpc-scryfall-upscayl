import assert from "node:assert/strict";
import test from "node:test";

import {
  isExtendedArtCard,
  isSecretLairCard,
  securityStampKind,
  supportsSecurityStampRemoval,
} from "../docs/security-stamp.mjs";

test("recognizes extended-art frame effects", () => {
  assert.equal(isExtendedArtCard({
    frame_effects: ["legendary", "extendedart"],
  }), true);
  assert.equal(isExtendedArtCard({
    frame_effects: ["showcase"],
  }), false);
  assert.equal(isExtendedArtCard({}), false);
});

test("recognizes supported normal and Universes Beyond security stamps", () => {
  assert.equal(supportsSecurityStampRemoval({
    rarity: "rare",
    security_stamp: "oval",
    frame: "2015",
    full_art: false,
  }), true);
  assert.equal(supportsSecurityStampRemoval({
    rarity: "common",
    security_stamp: "triangle",
    frame: "2015",
    full_art: false,
    promo_types: ["universesbeyond"],
  }), true);
});

test("rejects unsupported stamp and frame combinations", () => {
  assert.equal(supportsSecurityStampRemoval({
    rarity: "common",
    frame: "2015",
    full_art: false,
  }), false);
  assert.equal(supportsSecurityStampRemoval({
    rarity: "mythic",
    security_stamp: "oval",
    frame: "2003",
    full_art: true,
  }), false);
  assert.equal(supportsSecurityStampRemoval({
    rarity: "rare",
    security_stamp: "oval",
    frame: "2015",
    full_art: false,
    card_faces: [{ loyalty: "4" }],
  }), false);
  assert.equal(supportsSecurityStampRemoval({
    rarity: "mythic",
    security_stamp: "oval",
    frame: "2015",
    card_faces: [{}, { loyalty: "2" }],
  }, 0), true);
  assert.equal(supportsSecurityStampRemoval({
    rarity: "mythic",
    security_stamp: "oval",
    frame: "2015",
    card_faces: [{}, { loyalty: "2" }],
  }, 1), false);
});

test("takes the stamp shape only from Scryfall's security_stamp field", () => {
  const lairTriangle = {
    rarity: "rare",
    set: "sld",
    security_stamp: "triangle",
    frame: "2015",
  };
  assert.equal(securityStampKind(lairTriangle), "triangle");
  assert.equal(supportsSecurityStampRemoval(lairTriangle), true);
  assert.equal(supportsSecurityStampRemoval(lairTriangle, 1), false);

  // Prints Scryfall records without a stamp: a rare promo basic, a mythic
  // meld back face, an early Secret Lair drop and a Universes Beyond card.
  const stampless = [
    { rarity: "rare", set: "ppp1", frame: "2015" },
    { rarity: "mythic", set: "emn", layout: "meld", frame: "2015" },
    { rarity: "rare", set: "sld", frame: "2015" },
    { rarity: "rare", promo_types: ["universesbeyond"], frame: "2015" },
  ];
  // Stamps of a shape the remover does not paint over.
  const otherShapes = ["heart", "arena"].map((security_stamp) => ({
    rarity: "mythic",
    security_stamp,
    frame: "2015",
  }));
  for (const card of [...stampless, ...otherShapes]) {
    assert.equal(securityStampKind(card), null, JSON.stringify(card));
    assert.equal(supportsSecurityStampRemoval(card), false, JSON.stringify(card));
  }

  assert.equal(isSecretLairCard({
    rarity: "common",
    set: "slp",
    set_name: "Secret Lair Promo",
    frame: "2015",
  }), true);
});

test("decides stamp removal from the global settings and per-face override", async () => {
  const { stampToRemove } = await import("../docs/security-stamp.mjs");
  const rare = { rarity: "rare", security_stamp: "oval", frame: "2015" };
  const lair = { set: "sld", security_stamp: "triangle", frame: "2015" };
  const all = { enabled: true };
  assert.equal(stampToRemove(rare, { stampOptions: all }), "oval");
  assert.equal(stampToRemove(lair, { stampOptions: all }), "triangle");
  for (const security_stamp of ["acorn", "circle"]) {
    const card = { rarity: "rare", security_stamp, frame: "2015" };
    assert.equal(stampToRemove(card, { stampOptions: all }), security_stamp);
    assert.equal(stampToRemove(card, { stampMode: "on" }), security_stamp);
  }
  assert.equal(stampToRemove(rare, { stampOptions: { ...all, enabled: false } }), null);
  assert.equal(stampToRemove(rare, { stampOptions: all, stampMode: "off" }), null);
  assert.equal(stampToRemove(rare, { stampMode: "on" }), "oval");
  assert.equal(stampToRemove(rare, { stampMode: "on", faceIndex: 1 }), null);
  assert.equal(stampToRemove({ rarity: "common", frame: "2015" }, { stampMode: "on" }), null);
});

test("describes the stamp outlines in card units", async () => {
  const { securityStampOutline } = await import("../docs/security-stamp.mjs");
  const extent = (kind) => {
    const { centerX, centerY, points } = securityStampOutline(kind);
    const xs = points.map(({ x }) => centerX + x);
    const ys = points.map(({ y }) => centerY + y);
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  };
  // Measured on Scryfall's renders: oval 340-404 x 951-984, triangle
  // 340-405 x 949-986.
  const near = (actual, expected) => actual.forEach((value, index) =>
    assert.ok(Math.abs(value - expected[index]) <= 1, `${actual} vs ${expected}`));
  near(extent("oval"), [340, 404, 951, 984]);
  near(extent("triangle"), [340, 405, 949, 986]);
  near(extent("acorn"), [355, 390, 949, 986]);
  near(extent("circle"), [355.5, 391.5, 932, 968]);
  for (const kind of ["oval", "triangle", "acorn", "circle"]) {
    for (const { nx, ny } of securityStampOutline(kind).points) {
      assert.ok(Math.abs(Math.hypot(nx, ny) - 1) < 1e-9);
    }
  }
  assert.equal(securityStampOutline(null), null);
});
