import { GRAINY_BORDER, GRAINY_CENTRE } from "./scan-analysis.mjs?v=5";

// What a card's scan badge says. Before its image is checked, only a missing
// image or a placeholder is known to be bad; resolution does not matter,
// since AI upscaling handles it. After the check, the badge says how clean
// the card's surface is (see scan-analysis.mjs).

const UNUSABLE = {
  placeholder: {
    level: "none",
    label: "Placeholder image",
    hint: "Scryfall shows a placeholder, not a real scan, for this printing. Choose another printing.",
  },
  missing: {
    level: "none",
    label: "No image",
    hint: "Scryfall has no image for this printing. Choose another printing.",
  },
};

// Quiet ratings show no badge: a clean scan needs no attention, and a card
// still being checked gets its badge only if the check finds a problem.
const UNCHECKED = {
  quiet: true,
  level: "pending",
  label: "Scan not checked",
  hint: "This scan's grain and texture have not been checked yet.",
};

const MEASURED = {
  clean: {
    quiet: true,
    level: "high",
    label: "Clean scan",
    hint: "Checked: smooth border and clean art and text box. It should print and extend into the bleed cleanly.",
  },
  light: {
    level: "high",
    label: "Light grain",
    hint: "Checked: a little grain in the art or text box, but the border is smooth. It should print well.",
  },
  grainy: {
    level: "low",
    label: "Grainy scan",
    hint: "Checked: grain and print texture across the art and text box, which will look rough when printed. A cleaner printing is often available.",
  },
  grainyEdges: {
    level: "low",
    label: "Grainy edges",
    hint: "Checked: the card's edge is grainy, so it will not blend into the smooth bleed and a visible seam may show around the card. A cleaner printing is often available.",
  },
};

const BLEED_NOTES = {
  all: "The bleed is a flat fill in the border colour, so edge grain can show as a seam.",
  bottom:
    "The bleed mirrors the art, except along the solid bottom border, where edge grain can show as a seam.",
  none: "The bleed mirrors the art, so edge grain carries on into it and leaves no seam.",
};

export function isUnusableImage(card) {
  return Boolean(UNUSABLE[card?.image_status]);
}

export function scanQuality(card) {
  return UNUSABLE[card?.image_status] || UNCHECKED;
}

// `rated` is rateScan()'s result; `analysis` is analyzeScan()'s.
export function measuredQuality(card, rated, analysis) {
  if (isUnusableImage(card)) return scanQuality(card);
  const quality = rated.grainyEdges ? MEASURED.grainyEdges : MEASURED[rated.rating];
  const edgeGrain = analysis.edgeGrain ?? analysis.borderGrain;
  const bleed = BLEED_NOTES[analysis.flatEdges] || BLEED_NOTES.all;
  const detail =
    ` Grain: edge ${edgeGrain.toFixed(1)}, centre ${analysis.centreGrain.toFixed(1)}` +
    ` (lower is cleaner). ${bleed}`;
  return {
    ...quality,
    hint: quality.hint + detail,
    // Structured parts for the badge's popover.
    summary: quality.hint.replace(/^Checked: (.)/, (_, first) => first.toUpperCase()),
    bleed,
    stats: [
      {
        name: "Edge grain",
        value: analysis.flatEdges === "none" ? edgeGrain : analysis.borderGrain,
        limit: GRAINY_BORDER,
        counts: analysis.flatEdges !== "none",
        note: analysis.flatEdges === "none"
          ? "Not a factor: the bleed mirrors the art."
          : analysis.flatEdges === "bottom"
            ? "Bottom edge, where the bleed is a flat fill."
            : "Grainiest edge; the bleed is a flat fill.",
      },
      {
        name: "Centre grain",
        value: analysis.centreGrain,
        limit: GRAINY_CENTRE,
        counts: true,
        note: "Art and text box.",
      },
    ],
  };
}

// Printings worth checking when looking for a cleaner scan: real images in
// the card's language first, then others, each in Scryfall's order (newest
// first, and newer printings are more often made from clean digital files).
export function cleanerPrintingCandidates(card, printings, limit = 6) {
  const usable = printings.filter(
    (printing) => printing.id !== card.id && !isUnusableImage(printing),
  );
  const sameLanguage = usable.filter((printing) => printing.lang === card.lang);
  const others = usable.filter((printing) => printing.lang !== card.lang);
  return [...sameLanguage, ...others].slice(0, limit);
}
