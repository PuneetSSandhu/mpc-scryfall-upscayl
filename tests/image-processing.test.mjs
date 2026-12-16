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
    frame: "2015",
    card_faces: [{}, { loyalty: "2" }],
  }, 0), true);
  assert.equal(supportsSecurityStampRemoval({
    rarity: "mythic",
    frame: "2015",
    card_faces: [{}, { loyalty: "2" }],
  }, 1), false);
});

test("infers stamp shape for rare, mythic, and Secret Lair cards", () => {
  const rare = { rarity: "rare", frame: "2015" };
  const mythic = { rarity: "mythic", frame: "2015" };
  const secretLair = { rarity: "common", set: "sld", frame: "2015" };
  const secretLairPromo = {
    rarity: "common",
    set: "slp",
    set_name: "Secret Lair Promo",
    frame: "2015",
  };
  assert.equal(securityStampKind(rare), "oval");
  assert.equal(securityStampKind(mythic), "oval");
  assert.equal(securityStampKind(secretLair), "triangle");
  assert.equal(supportsSecurityStampRemoval(rare), true);
  assert.equal(supportsSecurityStampRemoval(mythic), true);
  assert.equal(supportsSecurityStampRemoval(secretLair), true);
  assert.equal(isSecretLairCard(secretLairPromo), true);
  assert.equal(securityStampKind(secretLairPromo), "triangle");
  assert.equal(supportsSecurityStampRemoval(secretLairPromo), true);
  assert.equal(supportsSecurityStampRemoval(mythic, 1), false);
});

test("decides stamp removal from the global settings and per-face override", async () => {
  const { stampToRemove } = await import("../docs/security-stamp.mjs");
  const rare = { rarity: "rare", security_stamp: "oval", frame: "2015" };
  const lair = { set: "sld", frame: "2015" };
  const all = { enabled: true, oval: true, triangle: true };
  assert.equal(stampToRemove(rare, { stampOptions: all }), "oval");
  assert.equal(stampToRemove(lair, { stampOptions: all }), "triangle");
  assert.equal(stampToRemove(rare, { stampOptions: { ...all, oval: false } }), null);
  assert.equal(stampToRemove(rare, { stampOptions: { ...all, enabled: false } }), null);
  assert.equal(stampToRemove(rare, { stampOptions: all, stampMode: "off" }), null);
  assert.equal(stampToRemove(rare, { stampMode: "on" }), "oval");
  assert.equal(stampToRemove(rare, { stampMode: "on", faceIndex: 1 }), null);
  assert.equal(stampToRemove({ rarity: "common", frame: "2015" }, { stampMode: "on" }), null);
});

test("scales the stamp outline with the print image", async () => {
  const { securityStampShape } = await import("../docs/security-stamp.mjs");
  const small = securityStampShape("oval", 822, 1122);
  const large = securityStampShape("oval", 1644, 2244);
  for (const key of ["centerX", "centerY", "radiusX", "radiusY"]) {
    assert.ok(Math.abs(large[key] - small[key] * 2) < 1e-9, key);
  }
  const triangle = securityStampShape("triangle", 1644, 2244);
  assert.equal(triangle.points.length, 3);
  assert.ok(triangle.points[0][1] > triangle.points[1][1], "points downward");
  assert.equal(securityStampShape(null, 822, 1122), null);
});
