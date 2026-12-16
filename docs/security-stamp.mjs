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

// Which stamp, if any, to paint over for these settings. `stampMode` is the
// per-face override: "on", "off", or "auto" to follow `stampOptions`.
export function stampToRemove(
  card,
  {
    stampOptions = { enabled: false, oval: false, triangle: false },
    stampMode = "auto",
    faceIndex = 0,
  } = {},
) {
  const stamp = securityStampKind(card);
  if (!supportsSecurityStampRemoval(card, faceIndex) || stampMode === "off") return null;
  if (stampMode === "on") return stamp;
  if (!stampOptions.enabled) return null;
  if (stamp === "oval" && !stampOptions.oval) return null;
  if (stamp === "triangle" && !stampOptions.triangle) return null;
  return stamp;
}

// Outline of the stamp in a print image of the given size. Positions are
// fractions of MPC's bleed template, so they hold at every print resolution.
export function securityStampShape(kind, width, height) {
  if (kind === "oval") {
    return {
      kind,
      centerX: width * 0.5,
      centerY: height * 0.9,
      radiusX: width * 0.045,
      radiusY: height * 0.018,
    };
  }
  if (kind === "triangle") {
    const halfWidth = (width * 0.11) / 2;
    const halfHeight = (height * 0.048) / 2;
    const centerX = width * 0.5;
    const centerY = height * 0.905;
    return {
      kind,
      points: [
        [centerX, centerY + halfHeight],
        [centerX - halfWidth, centerY - halfHeight],
        [centerX + halfWidth, centerY - halfHeight],
      ],
    };
  }
  return null;
}
