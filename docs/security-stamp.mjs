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

// The stamp shapes that can be removed, by Scryfall's names.
export const STAMP_KINDS = ["oval", "triangle", "acorn", "circle"];

// The removable stamp Scryfall records for this print: one of STAMP_KINDS, or
// null when the card has no stamp or one of another shape (heart, arena). Nothing is guessed from rarity or set: Scryfall's field is
// complete, and a guess offered removal on cards that have no stamp, such as
// meld back faces, promo basics and early Secret Lair drops.
export function securityStampKind(card) {
  return STAMP_KINDS.includes(card?.security_stamp)
    ? card.security_stamp
    : null;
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

// Which stamp, if any, to paint over for these settings. `stampOptions` is
// { enabled }, the global setting, and `stampMode` the per-face override:
// "on", "off", or "auto" to follow the setting.
export function stampToRemove(
  card,
  {
    stampOptions = { enabled: false },
    stampMode = "auto",
    faceIndex = 0,
  } = {},
) {
  const stamp = securityStampKind(card);
  if (!supportsSecurityStampRemoval(card, faceIndex) || stampMode === "off") return null;
  if (stampMode === "on") return stamp;
  return stampOptions.enabled ? stamp : null;
}

// Stamp outlines are measured on Scryfall's 744 x 1039 digital renders, where
// every card prints them in the same place to within a pixel.
export const STAMP_CARD_WIDTH = 744;
const OVAL = { centerX: 372.2, centerY: 967.5, radiusX: 32, radiusY: 16.5 };
// The triangle's corners before rounding, and the radius of the rounding.
const TRIANGLE = {
  centerX: 372.4,
  centerY: 967.5,
  halfWidth: 35.7,
  top: 949,
  tip: 987.7,
  cornerRadius: 3,
};
// The round foil of Signature Spellbooks and the M21 showcase planeswalkers.
const CIRCLE = { centerX: 373.5, centerY: 950, radiusX: 18, radiusY: 18 };
// The right half of the acorn from top to tip, relative to its centre.
const ACORN = {
  centerX: 372.4,
  centerY: 967.5,
  right: [
    [0, -18.5], [2.6, -18.5], [4.2, -15.8], [9.5, -15.4], [13.8, -13.6], [16.3, -11.5],
    [17.5, -9], [17.4, -6], [14.7, -4.3], [14.6, 4], [13.6, 7.8], [12, 10.8],
    [9.6, 13.6], [6.8, 15.8], [3.6, 17.6], [0, 18.7],
  ],
  // Foil acorns are often cut flat at the bottom instead of pointed; this
  // covers the corners of both.
  foilBottom: [[13.6, 10], [12.5, 16.5], [6, 18.7], [0, 18.7]],
  // Unfinity and some Mystery Booster cards print it smaller.
  sizes: [0.81, 1],
};
const OUTLINE_POINTS = 72;

const crossProduct = (a, b, c) => (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);

// The right half without its dents, so that mirrored it is convex.
function withoutDents(right) {
  const hull = [];
  for (const corner of right) {
    while (hull.length > 1 && crossProduct(hull.at(-2), hull.at(-1), corner) <= 0) hull.pop();
    hull.push(corner);
  }
  return hull;
}

// Picks OUTLINE_POINTS evenly spaced points from a densely drawn closed edge.
function spreadEvenly(dense) {
  const lengths = [0];
  for (let index = 1; index <= dense.length; index += 1) {
    const from = dense[index - 1];
    const to = dense[index % dense.length];
    lengths.push(lengths[index - 1] + Math.hypot(to.x - from.x, to.y - from.y));
  }
  const points = [];
  let index = 0;
  for (let step = 0; step < OUTLINE_POINTS; step += 1) {
    const target = (step / OUTLINE_POINTS) * lengths.at(-1);
    while (lengths[index + 1] <= target) index += 1;
    points.push(dense[index]);
  }
  return points;
}

// The edge of the stamp as `points`, evenly spaced, relative to its centre,
// each with the direction pointing out of the stamp. `hull` is the same for
// the area to paint over: the edge with any dents closed, so always convex.
// `foilHull` is a roomier one for stamps that are foils, and `sizes` are the sizes the stamp is printed at, relative to these points.
export function securityStampOutline(kind) {
  const dense = [];
  const add = (x, y, nx, ny) => {
    const length = Math.hypot(nx, ny);
    dense.push({ x, y, nx: nx / length, ny: ny / length });
  };
  let center;
  let hull = null;
  let foilHull = null;
  if (kind === "oval" || kind === "circle") {
    center = kind === "oval" ? OVAL : CIRCLE;
    const { radiusX, radiusY } = center;
    for (let step = 0; step < 720; step += 1) {
      const angle = (step / 720) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      add(radiusX * cos, radiusY * sin, cos / radiusX, sin / radiusY);
    }
  } else if (kind === "triangle") {
    center = TRIANGLE;
    const { halfWidth, top, tip, cornerRadius: radius, centerY } = TRIANGLE;
    const depth = tip - top;
    const side = Math.hypot(halfWidth, depth);
    // Centres of the rounded corners, and the angles their arcs span.
    const slant = Math.atan2(halfWidth / side, depth / side);
    const innerX = halfWidth - radius * ((side + halfWidth) / depth);
    const innerTop = top - centerY + radius;
    const innerTip = tip - centerY - (radius * side) / halfWidth;
    const corners = [
      { x: innerX, y: innerTop, from: -Math.PI / 2, to: slant },
      { x: 0, y: innerTip, from: slant, to: Math.PI - slant },
      { x: -innerX, y: innerTop, from: Math.PI - slant, to: (Math.PI * 3) / 2 },
    ];
    corners.forEach((corner, index) => {
      for (let step = 0; step <= 40; step += 1) {
        const angle = corner.from + ((corner.to - corner.from) * step) / 40;
        const nx = Math.cos(angle);
        const ny = Math.sin(angle);
        add(corner.x + radius * nx, corner.y + radius * ny, nx, ny);
      }
      const next = corners[(index + 1) % corners.length];
      const nx = Math.cos(corner.to);
      const ny = Math.sin(corner.to);
      for (let step = 1; step < 200; step += 1) {
        add(
          corner.x + ((next.x - corner.x) * step) / 200 + radius * nx,
          corner.y + ((next.y - corner.y) * step) / 200 + radius * ny,
          nx,
          ny,
        );
      }
    });
  } else if (kind === "acorn") {
    center = ACORN;
    const addSides = (right) => {
      const corners = [...right, ...right.slice(1, -1).reverse().map(([x, y]) => [-x, y])];
      corners.forEach(([x, y], index) => {
        const [nextX, nextY] = corners[(index + 1) % corners.length];
        for (let step = 0; step < 40; step += 1) {
          const share = (step + 0.5) / 40;
          add(x + (nextX - x) * share, y + (nextY - y) * share, nextY - y, x - nextX);
        }
      });
    };
    addSides(withoutDents(ACORN.right));
    hull = spreadEvenly(dense);
    dense.length = 0;
    addSides(withoutDents([
      ...ACORN.right.filter(([, y]) => y < ACORN.foilBottom[0][1]),
      ...ACORN.foilBottom,
    ]));
    foilHull = spreadEvenly(dense);
    dense.length = 0;
    addSides(ACORN.right);
  } else {
    return null;
  }

  const points = spreadEvenly(dense);
  return {
    kind,
    centerX: center.centerX,
    centerY: center.centerY,
    points,
    hull: hull || points,
    foilHull: foilHull || hull || points,
    sizes: center.sizes || [1],
  };
}
