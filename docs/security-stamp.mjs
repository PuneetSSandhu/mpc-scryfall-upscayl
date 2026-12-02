export function securityStampKind(card) {
  if (["oval", "triangle"].includes(card.security_stamp)) {
    return card.security_stamp;
  }
  const isSecretLair =
    card.set?.toLowerCase() === "sld" ||
    card.set_name?.toLowerCase().includes("secret lair") ||
    card.promo_types?.includes("secret_lair");
  if (isSecretLair || card.promo_types?.includes("universesbeyond")) {
    return "triangle";
  }
  if (["rare", "mythic"].includes(card.rarity)) return "oval";
  return null;
}

export function supportsSecurityStampRemoval(card) {
  const stamp = securityStampKind(card);
  return Boolean(
    stamp &&
      card.frame === "2015" &&
      !card.card_faces?.some((face) => Object.hasOwn(face, "loyalty")),
  );
}
