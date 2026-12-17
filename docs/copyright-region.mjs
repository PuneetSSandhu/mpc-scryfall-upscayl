import { cardAreaInTemplate } from "./print-geometry.mjs?v=3";

// Where each card frame prints its copyright notice, in pixels of a
// 745 × 1040 Scryfall PNG. The boxes were measured on sample scans and are
// deliberately generous so one box covers a frame's variants: on 2015-frame
// cards the notice can sit on either info line (sagas, extended art and back
// faces use the upper one) and Universes Beyond cards add a second line such
// as "© MARVEL". On 1993-frame cards the box also covers the artist line,
// which carries the © on early sets.
const SCAN_SIZE = { width: 745, height: 1040 };
const FRAME_REGIONS = {
  2015: { left: 432, top: 968, right: 705, bottom: 1013 },
  future: { left: 100, top: 958, right: 690, bottom: 994 },
  2003: { left: 50, top: 978, right: 490, bottom: 1006 },
  1997: { left: 40, top: 958, right: 705, bottom: 986 },
  1993: { left: 40, top: 940, right: 705, bottom: 990 },
};

// Layouts printed sideways or on oversized cards, where the notice is not
// along the bottom edge of the scan.
const ROTATED_LAYOUTS = new Set(["planar", "scheme", "vanguard"]);

function isRotated(card) {
  if (ROTATED_LAYOUTS.has(card?.layout)) return true;
  // Classic split cards are turned sideways; Aftermath splits read upright.
  return card?.layout === "split" && !card.keywords?.includes("Aftermath");
}

// 1993-frame cards before Fourth Edition (Alpha through Fallen Empires and
// their reprints of the time) print no notice line of their own: any © sits
// inside the artist credit, which is never filled.
const FIRST_1993_NOTICE_LINE = "1995-04-01";

function hasNoticeLine(card) {
  return !(card.frame === "1993" && card.released_at && card.released_at < FIRST_1993_NOTICE_LINE);
}

// Approximate copyright-notice box as fractions (0–1) of the card scan, or
// null when the frame is unknown or the card is printed sideways.
export function copyrightRegion(card) {
  if (isRotated(card) || !hasNoticeLine(card ?? {})) return null;
  const region = FRAME_REGIONS[card?.frame];
  if (!region) return null;
  return {
    x: region.left / SCAN_SIZE.width,
    y: region.top / SCAN_SIZE.height,
    width: (region.right - region.left) / SCAN_SIZE.width,
    height: (region.bottom - region.top) / SCAN_SIZE.height,
  };
}

// The same box as fractions of a prepared print file, which centres the card
// inside MPC's bleed template.
export function copyrightRegionInTemplate(card) {
  const region = copyrightRegion(card);
  if (!region) return null;
  const area = cardAreaInTemplate();
  return {
    x: area.x + region.x * area.width,
    y: area.y + region.y * area.height,
    width: region.width * area.width,
    height: region.height * area.height,
  };
}
