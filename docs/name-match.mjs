// Matches misspelled or incomplete card names against a list of real ones,
// word by word, ignoring case, accents, and apostrophes.

const MIN_PREFIX_LENGTH = 3;
const PREFIX_COST = 0.25;
const FIRST_LETTER_COST = 0.5;
const MISSING_WORD_COST = 4;
// Names this much worse than the closest one are not worth suggesting.
const COST_WINDOW = 1;

export function foldText(text) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f'\u2019]/g, "")
    .toLowerCase()
    .replace(/æ/g, "ae");
}

// Words as printed ("Praetors'"), since Scryfall's search needs them that way.
export function splitNameWords(name) {
  return (name.match(/[\p{L}\p{M}\p{N}'\u2019]+/gu) || []).filter(foldText);
}

export function matchesWordStarts(query, name) {
  const words = splitNameWords(name).map(foldText);
  return splitNameWords(query).every((word) =>
    words.some((candidate) => candidate.startsWith(foldText(word))),
  );
}

function allowedEdits(length) {
  if (length < 4) return 0;
  if (length < 6) return 1;
  return length < 9 ? 2 : 3;
}

// Edits (including swapped neighbours) from `typed` to the whole of `target`
// and to its closest beginning.
function editDistances(typed, target) {
  let beforePrevious = [];
  let previous = Array.from({ length: typed.length + 1 }, (_, i) => i);
  let prefix = Infinity;
  for (let row = 1; row <= target.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= typed.length; column += 1) {
      const same = typed[column - 1] === target[row - 1];
      let cost = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + (same ? 0 : 1),
      );
      if (
        row > 1 &&
        column > 1 &&
        typed[column - 1] === target[row - 2] &&
        typed[column - 2] === target[row - 1]
      ) {
        cost = Math.min(cost, beforePrevious[column - 2] + 1);
      }
      current.push(cost);
    }
    if (row >= MIN_PREFIX_LENGTH) prefix = Math.min(prefix, current[typed.length]);
    beforePrevious = previous;
    previous = current;
  }
  return { whole: previous[typed.length], prefix };
}

function wordCost(typed, target) {
  if (typed === target) return 0;
  const limit = allowedEdits(typed.length);
  if (target.startsWith(typed)) return PREFIX_COST;
  if (limit === 0 || target.length < typed.length - limit) return Infinity;
  const { whole, prefix } = editDistances(typed, target);
  if (Math.min(whole, prefix) > limit) return Infinity;
  return (
    Math.min(whole, prefix + PREFIX_COST) +
    (typed[0] === target[0] ? 0 : FIRST_LETTER_COST)
  );
}

export function buildNameIndex(names) {
  return names.map((name) => {
    const words = splitNameWords(name);
    return { name, words, folded: words.map(foldText) };
  });
}

// Names spelled with the spaces in other places: "lightningbolt".
function matchJoined(typed, index) {
  const limit = allowedEdits(typed.length);
  const matches = [];
  for (const { name, words, folded } of index) {
    const joined = folded.join("");
    if (Math.abs(joined.length - typed.length) > limit) continue;
    const { whole } = editDistances(typed, joined);
    if (whole <= limit) matches.push({ name, cost: whole, words });
  }
  return matches;
}

// The closest names as { name, cost, words }, best first. `words` are the
// words of the name that the query matched.
export function findClosestNames(query, index) {
  const typedWords = splitNameWords(query).map(foldText);
  const totalLength = typedWords.join("").length;
  if (totalLength < 2) return [];
  const costsByWord = typedWords.map(() => new Map());
  let matches = [];

  for (const { name, words, folded } of index) {
    let cost = 0;
    let missingLength = 0;
    const matchedWords = new Set();
    for (let i = 0; i < typedWords.length; i += 1) {
      const costs = costsByWord[i];
      let best = Infinity;
      let bestWord = -1;
      for (let j = 0; j < folded.length; j += 1) {
        let candidate = costs.get(folded[j]);
        if (candidate === undefined) {
          candidate = wordCost(typedWords[i], folded[j]);
          costs.set(folded[j], candidate);
        }
        if (candidate < best) {
          best = candidate;
          bestWord = j;
        }
      }
      if (bestWord < 0) {
        cost += MISSING_WORD_COST;
        missingLength += typedWords[i].length;
      } else {
        cost += best;
        matchedWords.add(words[bestWord]);
      }
    }
    // Stray words are tolerated while most of the text still matches.
    if (missingLength * 2 < totalLength) {
      matches.push({ name, cost, words: [...matchedWords] });
    }
  }

  if (!matches.some(({ cost }) => cost < MISSING_WORD_COST)) {
    matches.push(...matchJoined(typedWords.join(""), index));
  }
  matches.sort((a, b) => a.cost - b.cost);
  const worstCost = (matches[0]?.cost ?? 0) + COST_WINDOW;
  const seen = new Set();
  return matches.filter(({ name, cost }) => {
    if (cost > worstCost || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}
