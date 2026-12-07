export function isSecretLairCard(card) {
  return Boolean(
    card.set?.toLowerCase() === "sld" ||
    card.set_name?.toLowerCase().includes("secret lair") ||
    card.promo_types?.includes("secret_lair")
  );
}

export function isExtendedArtCard(card) {
  return Boolean(card?.frame_effects?.includes("extendedart"));
}

export function securityStampKind(card) {
  if (["oval", "triangle"].includes(card.security_stamp)) {
    return card.security_stamp;
  }
  if (
    isSecretLairCard(card) ||
    card.promo_types?.includes("universesbeyond")
  ) {
    return "triangle";
  }
  if (["rare", "mythic"].includes(card.rarity)) return "oval";
  return null;
}

export function supportsSecurityStampRemoval(card, faceIndex = 0) {
  const stamp = securityStampKind(card);
  return Boolean(
    faceIndex === 0 &&
    stamp &&
      card.frame === "2015" &&
      !Object.hasOwn(card.card_faces?.[faceIndex] || {}, "loyalty"),
  );
}
