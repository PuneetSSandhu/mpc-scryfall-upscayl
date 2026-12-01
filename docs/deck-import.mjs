const QUANTITY_PREFIX = /^\s*(\d+)\s*x?\s+/i;
const SECTION_HEADER =
  /^(?:deck|mainboard|commander|sideboard|maybeboard|considering|companion|tokens?)\s*:?\s*$/i;
const METADATA_HEADER = /^(?:deck|name|format|url)\s*:/i;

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

function parseCardLine(line) {
  const quantityMatch = line.match(QUANTITY_PREFIX);
  const quantity = quantityMatch ? Number(quantityMatch[1]) : 1;
  let cardLine = quantityMatch
    ? line.slice(quantityMatch[0].length).trim()
    : line;
  cardLine = cardLine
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
  if (!match) return null;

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
    quantity: Math.max(quantity, 1),
  };
}

export function parseDeckText(text) {
  const cards = new Map();
  const skippedLines = [];
  let duplicateCopies = 0;
  let isDeckList = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (isIgnoredLine(line)) {
      if (SECTION_HEADER.test(line) || METADATA_HEADER.test(line)) {
        isDeckList = true;
      }
      continue;
    }

    const card = parseCardLine(line);
    if (card) {
      isDeckList = true;
      if (cards.has(card.key)) {
        duplicateCopies += card.quantity;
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
  };
}
