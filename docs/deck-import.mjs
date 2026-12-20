const QUANTITY_PREFIX = /^\s*(\d+)\s*x?\s+/i;
// MTGO-style sideboard prefix, e.g. "SB: 2 Duress".
const SIDEBOARD_PREFIX = /^SB:\s*/i;
// Section headers from Arena, MTGO, Moxfield, Archidekt and TappedOut
// exports: "Sideboard", "SIDEBOARD:", "// Commander", "Creatures (23)".
const SECTION_HEADER =
  /^(?:\/\/\s*)?(deck|main\s*(?:board|deck)?|commanders?|sideboard|maybeboard|considering|companion|tokens?|creatures?|lands?|instants?|sorcer(?:y|ies)|artifacts?|enchantments?|planeswalkers?|battles?|spells?|other)\s*(?:\(\d+\))?\s*:?\s*$/i;
// Cards in these sections are ideas, not part of the deck.
const SKIPPED_SECTION = /^(?:maybeboard|considering)$/i;
const METADATA_HEADER = /^(?:deck|name|format|url|about)\s*:/i;
// Rows that look like Scryfall search syntax rather than a card name.
const SEARCH_SYNTAX = /[=<>]|:\S/;

export function makePrintingQuery(card) {
  const collectorNumber = card?.collector_number?.replace(/★+$/u, "");
  if (!card?.name || !card.set || !collectorNumber) {
    throw new Error("Scryfall did not provide an exact printing identifier.");
  }
  const languageFilter =
    card.lang && card.lang !== "en" ? ` lang:${card.lang}` : "";
  return `${card.name} set:${card.set.toLowerCase()} cn:${collectorNumber}${languageFilter}`;
}

function isIgnoredLine(line) {
  return (
    !line ||
    /^(?:#|\/\/)/.test(line) ||
    SECTION_HEADER.test(line) ||
    METADATA_HEADER.test(line)
  );
}

function nameOnlyCard(name, quantity) {
  if (!name || SEARCH_SYNTAX.test(name)) return null;
  return {
    key: `name:${name.toLowerCase()}`,
    query: name,
    hasCollectorNumber: false,
    hasSetCode: false,
    quantity: Math.max(quantity, 1),
  };
}

function parseCardLine(line) {
  const quantityMatch = line.match(QUANTITY_PREFIX);
  const quantity = quantityMatch ? Number(quantityMatch[1]) : 1;
  let cardLine = quantityMatch
    ? line.slice(quantityMatch[0].length).trim()
    : line;
  cardLine = cardLine
    .replace(/(?:\s+\^[^^]*\^)+\s*$/, "")
    .replace(/(?:\s+\[[^\]]*\])+\s*$/, "")
    .replace(/(?:\s+\*(?:F|E)\*)+\s*$/i, "")
    .trim();
  const parenthesizedMatch = cardLine.match(
    /^(.*?)\s+\(([a-z\d]{2,8})\)(?:\s+#?([a-z\d][a-z\d.*\/\-\u2605]*))?$/i,
  );
  const bracketedMatch = parenthesizedMatch
    ? null
    : cardLine.match(
        /^(.*?)\s+\[([a-z\d]{2,8})\]\s+#?([a-z\d][a-z\d.*\/\-\u2605]*)$/i,
      );
  const match = parenthesizedMatch || bracketedMatch;
  // "1 Sol Ring": no set code, so look the card up by name.
  if (!match) return quantityMatch ? nameOnlyCard(cardLine, quantity) : null;

  const name = match[1].trim();
  const setCode = match[2].toLowerCase();
  const collectorNumber = match[3]?.replace(/[,;]+$/, "") || null;
  if (!name) return null;

  return {
    key: collectorNumber
      ? `${setCode}:${collectorNumber.toLowerCase()}`
      : `${setCode}:${name.toLowerCase()}`,
    query: collectorNumber
      ? makePrintingQuery({
          name,
          set: setCode,
          collector_number: collectorNumber,
        })
      : `${name} set:${setCode}`,
    hasCollectorNumber: collectorNumber !== null,
    hasSetCode: true,
    quantity: Math.max(quantity, 1),
  };
}

export function parseDeckText(text) {
  const cards = new Map();
  const skippedLines = [];
  let duplicateCopies = 0;
  let isDeckList = false;
  let inSkippedSection = false;
  let skippedSectionCopies = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (SIDEBOARD_PREFIX.test(line)) {
      line = line.replace(SIDEBOARD_PREFIX, "");
      inSkippedSection = false;
      isDeckList = true;
    }
    const section = line.match(SECTION_HEADER);
    if (section) inSkippedSection = SKIPPED_SECTION.test(section[1]);
    if (isIgnoredLine(line)) {
      if (section || METADATA_HEADER.test(line)) {
        isDeckList = true;
      }
      continue;
    }

    const card = parseCardLine(line);
    if (card && inSkippedSection) {
      skippedSectionCopies += card.quantity;
      continue;
    }
    if (card) {
      isDeckList = true;
      if (cards.has(card.key)) {
        duplicateCopies += card.quantity;
        cards.get(card.key).quantity += card.quantity;
      } else {
        duplicateCopies += card.quantity - 1;
        cards.set(card.key, card);
      }
      continue;
    }

    if (QUANTITY_PREFIX.test(line)) isDeckList = true;
    skippedLines.push(line);
  }

  if (!isDeckList) return { type: "search-list", text };

  return {
    type: "deck-list",
    cards: [...cards.values()],
    duplicateCopies,
    skippedLines,
    skippedSectionCopies,
  };
}

export function sanitizeSearchText(text) {
  const parsed = parseDeckText(text);
  const queries = [];
  let duplicateQueries = 0;
  if (parsed.type === "deck-list") {
    queries.push(...parsed.cards.map(({ query }) => query));
  } else {
    const seen = new Set();
    for (const rawQuery of parsed.text.split(/\r?\n/)) {
      const query = rawQuery.trim();
      if (!query) continue;
      const key = query.toLocaleLowerCase();
      if (seen.has(key)) {
        duplicateQueries += 1;
        continue;
      }
      seen.add(key);
      queries.push(query);
    }
  }
  const setOnlyPattern = /^[^:"]+\s+set:[a-z\d]{2,8}$/i;

  return {
    ...parsed,
    queries,
    normalizedText: queries.join("\n"),
    duplicateQueries,
    setOnlyCount: queries.filter((query) => setOnlyPattern.test(query)).length,
    nameOnlyCount:
      parsed.type === "deck-list"
        ? parsed.cards.filter(({ hasSetCode }) => !hasSetCode).length
        : 0,
  };
}
