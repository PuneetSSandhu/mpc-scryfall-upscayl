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
