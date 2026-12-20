import {
  buildNameIndex,
  findClosestNames,
  matchesWordStarts,
  splitNameWords,
} from "./name-match.mjs?v=1";

const API_ROOT = "https://api.scryfall.com";
const MIN_RATE_LIMIT_RETRY_DELAY_MS = 30000;
const INITIAL_RATE_LIMIT_RETRY_DELAY_MS = 30000;
const MAX_RATE_LIMIT_RETRY_DELAY_MS = 300000;
const INITIAL_FETCH_RETRY_DELAY_MS = 30000;
const MAX_FETCH_RETRY_DELAY_MS = 120000;
const MAX_FETCH_RETRIES = 3;
const MAX_BATCH_QUERY_LENGTH = 900;
const MAX_BATCH_CONDITION_COUNT = 20;
const CARD_CACHE_INDEX_STORAGE_KEY = "mpc-scryfall-card-cache-index-v1";
const CARD_CACHE_ENTRY_STORAGE_PREFIX = "mpc-scryfall-card-cache-entry-v1:";
const CARD_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHED_CARDS = 200;
const MAX_CORRECTED_SEARCHES = 20;
const printingsCache = new Map();
const nameIndexCache = new WeakMap();

export { CARD_CACHE_TTL_MS };

export class ScryfallFetchError extends Error {
  constructor() {
    super(
      "The browser could not read Scryfall's response. This may be a network/CORS problem or a rate-limit response whose status the browser hid.",
    );
    this.name = "ScryfallFetchError";
  }
}

function getRetryDelay(response, retryNumber) {
  const retryAfter = response.headers?.get("Retry-After")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      return Math.max(MIN_RATE_LIMIT_RETRY_DELAY_MS, seconds * 1000);
    }

    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      return Math.max(MIN_RATE_LIMIT_RETRY_DELAY_MS, retryAt - Date.now());
    }
  }

  return Math.min(
    INITIAL_RATE_LIMIT_RETRY_DELAY_MS * 2 ** Math.min(retryNumber - 1, 10),
    MAX_RATE_LIMIT_RETRY_DELAY_MS,
  );
}

function waitForRetry(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    let timeoutId;
    const onAbort = () => {
      clearTimeout(timeoutId);
      signal.removeEventListener("abort", onAbort);
      reject(new DOMException("Search cancelled.", "AbortError"));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }

    timeoutId = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function isSearchSyntax(query) {
  return /[:=<>]/.test(query);
}

function makeSearchUrl(query) {
  const params = new URLSearchParams();
  if (isSearchSyntax(query)) {
    params.set("q", query);
    params.set("unique", "cards");
    return `${API_ROOT}/cards/search?${params.toString()}`;
  }
  params.set("exact", query);
  return `${API_ROOT}/cards/named?${params.toString()}`;
}

function makeFuzzyNamedUrl(query) {
  const params = new URLSearchParams();
  params.set("fuzzy", query);
  return `${API_ROOT}/cards/named?${params.toString()}`;
}

class ScryfallResponseError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ScryfallResponseError";
    this.status = status;
  }
}

async function fetchScryfallJson(
  url,
  signal,
  {
    fetchImpl = fetch,
    wait = waitForRetry,
    onRetry = () => {},
    beforeFetch = async () => {},
  } = {},
) {
  let retryNumber = 0;
  let fetchRetryNumber = 0;
  while (true) {
    let response;
    try {
      await beforeFetch(signal);
      response = await fetchImpl(url, {
        headers: { Accept: "application/json" },
        signal,
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      if (!(error instanceof TypeError)) throw error;
      if (fetchRetryNumber >= MAX_FETCH_RETRIES) {
        throw new ScryfallFetchError();
      }

      fetchRetryNumber += 1;
      const delayMs = Math.min(
        INITIAL_FETCH_RETRY_DELAY_MS * 2 ** (fetchRetryNumber - 1),
        MAX_FETCH_RETRY_DELAY_MS,
      );
      onRetry({
        reason: "network",
        retryNumber: fetchRetryNumber,
        maxRetries: MAX_FETCH_RETRIES,
        delayMs,
      });
      await wait(delayMs, signal);
      continue;
    }

    fetchRetryNumber = 0;
    if (response.status === 429) {
      retryNumber += 1;
      const delayMs = getRetryDelay(response, retryNumber);
      onRetry({
        reason: "rate-limit",
        retryNumber,
        delayMs,
      });
      await wait(delayMs, signal);
      continue;
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error(
        `Scryfall returned an unreadable response (${response.status}).`,
      );
    }

    if (!response.ok) {
      throw new ScryfallResponseError(
        data.details || `Scryfall request failed (${response.status}).`,
        response.status,
      );
    }

    return data;
  }
}

function getCacheStorage(storage, onCacheError) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage;
  } catch (error) {
    onCacheError(error);
    return null;
  }
}

function isFreshCacheEntry(entry, now) {
  return (
    entry &&
    typeof entry.query === "string" &&
    Number.isFinite(entry.storedAt) &&
    now >= entry.storedAt &&
    now - entry.storedAt < CARD_CACHE_TTL_MS &&
    entry.card?.object === "card"
  );
}

function getCacheEntryStorageKey(query) {
  return `${CARD_CACHE_ENTRY_STORAGE_PREFIX}${encodeURIComponent(query)}`;
}

function loadCacheIndex(storage, onCacheError) {
  if (!storage) return [];
  try {
    const serialized = storage.getItem(CARD_CACHE_INDEX_STORAGE_KEY);
    if (!serialized) return [];

    const index = JSON.parse(serialized);
    if (!Array.isArray(index) || index.some((query) => typeof query !== "string")) {
      throw new Error("The saved Scryfall cache index has an invalid format.");
    }
    return index.slice(-MAX_CACHED_CARDS);
  } catch (error) {
    onCacheError(error);
    return [];
  }
}

function removeCacheEntry(query, storage, onCacheError) {
  try {
    storage.removeItem(getCacheEntryStorageKey(query));
  } catch (error) {
    onCacheError(error);
  }
}

function readCachedCard(query, storage, now, onCacheError) {
  if (!storage) return null;

  let serialized;
  try {
    serialized = storage.getItem(getCacheEntryStorageKey(query));
  } catch (error) {
    onCacheError(error);
    return null;
  }
  if (!serialized) return null;

  let entry;
  try {
    entry = JSON.parse(serialized);
  } catch (error) {
    onCacheError(error);
    removeCacheEntry(query, storage, onCacheError);
    return null;
  }

  if (entry?.query !== query || entry?.card?.object !== "card") {
    onCacheError(new Error("A saved Scryfall cache entry has an invalid format."));
    removeCacheEntry(query, storage, onCacheError);
    return null;
  }
  if (!isFreshCacheEntry(entry, now)) {
    removeCacheEntry(query, storage, onCacheError);
    return null;
  }
  return entry.card;
}

function writeCachedCard(query, card, storage, now, onCacheError) {
  if (!storage) return;

  const index = loadCacheIndex(storage, onCacheError).filter(
    (cachedQuery) => cachedQuery !== query,
  );
  while (index.length >= MAX_CACHED_CARDS) {
    removeCacheEntry(index.shift(), storage, onCacheError);
  }

  try {
    storage.setItem(
      getCacheEntryStorageKey(query),
      JSON.stringify({ query, storedAt: now, card }),
    );
    index.push(query);
    storage.setItem(CARD_CACHE_INDEX_STORAGE_KEY, JSON.stringify(index));
  } catch (error) {
    onCacheError(error);
  }
}

export async function fetchScryfallCard(
  query,
  signal,
  options = {},
) {
  const {
    fetchImpl = fetch,
    wait = waitForRetry,
    onRetry = () => {},
    onCacheHit = () => {},
    onCacheError = () => {},
    storage,
    now = Date.now,
    beforeFetch = async () => {},
    onFuzzyMatch = () => {},
    onMultipleMatches = () => {},
  } = options;
  const cacheStorage = getCacheStorage(storage, onCacheError);
  const cachedCard = readCachedCard(query, cacheStorage, now(), onCacheError);
  if (cachedCard) {
    onCacheHit();
    return cachedCard;
  }

  const fetchOptions = { fetchImpl, wait, onRetry, beforeFetch };
  let data;
  try {
    data = await fetchScryfallJson(makeSearchUrl(query), signal, fetchOptions);
  } catch (error) {
    // A plain name that is not an exact match (typo, partial name, missing
    // punctuation) gets one more chance through Scryfall's fuzzy matcher.
    if (isSearchSyntax(query) || error.status !== 404) throw error;
    data = await fetchScryfallJson(makeFuzzyNamedUrl(query), signal, fetchOptions);
    if (data.object === "card") onFuzzyMatch({ query, name: data.name });
  }
  if (data.object === "list") {
    const firstCard = data.data?.[0];
    if (!firstCard) throw new Error("Scryfall returned no matching cards.");
    const total = Number.isFinite(data.total_cards)
      ? data.total_cards
      : data.data.length;
    if (total > 1) onMultipleMatches({ query, total, card: firstCard });
    writeCachedCard(query, firstCard, cacheStorage, now(), onCacheError);
    return firstCard;
  }

  writeCachedCard(query, data, cacheStorage, now(), onCacheError);
  return data;
}

function parseCollectionQuery(query) {
  const match = query.match(
    /^(.*?)\s+set:([a-z\d]{2,8})(?:\s+cn:([a-z\d.*\/\-\u2605]+))?$/i,
  );
  const name = match?.[1]?.trim();
  if (!match || !name || /[:"\\]/.test(name)) return null;

  const set = match[2].toLowerCase();
  const collectorNumber = match[3] || null;
  return {
    query,
    name,
    set,
    collectorNumber,
    key: collectorNumber
      ? `${set}:cn:${collectorNumber.toLowerCase()}`
      : `${set}:name:${name.toLocaleLowerCase()}`,
  };
}

function makeBatchSearchQuery(entries) {
  return entries
    .map(({ name, set, collectorNumber }) => {
      const parts = [`name:"${name}"`, `set:${set}`];
      if (collectorNumber) {
        const searchableCollectorNumber = collectorNumber.replace(/★+$/u, "");
        parts.push(`cn:${searchableCollectorNumber}`);
      }
      return `(${parts.join(" ")})`;
    })
    .join(" or ");
}

function makeBatchSearchUrl(query) {
  const params = new URLSearchParams();
  params.set("q", query);
  params.set("unique", "prints");
  return `${API_ROOT}/cards/search?${params.toString()}`;
}

function splitPrintingQueries(entries) {
  const batches = [];
  let batch = [];
  for (const entry of entries) {
    const candidate = [...batch, entry];
    if (
      batch.length > 0 &&
      (
        candidate.length > MAX_BATCH_CONDITION_COUNT ||
        makeBatchSearchQuery(candidate).length > MAX_BATCH_QUERY_LENGTH
      )
    ) {
      batches.push(batch);
      batch = [entry];
    } else {
      batch = candidate;
    }
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export function getBatchablePrintingQueries(queries) {
  return queries.filter((query) => parseCollectionQuery(query));
}

export async function fetchScryfallCardsBatch(
  queries,
  signal,
  options = {},
) {
  const {
    fetchImpl = fetch,
    wait = waitForRetry,
    onRetry = () => {},
    onCacheHit = () => {},
    onCacheError = () => {},
    storage,
    now = Date.now,
    beforeFetch = async () => {},
    onProgress = () => {},
  } = options;
  const cards = new Map();
  const errors = new Map();
  const parsedQueries = queries
    .map(parseCollectionQuery)
    .filter((entry) => entry !== null);
  const cacheStorage = getCacheStorage(storage, onCacheError);
  const uncachedQueries = [];

  for (const entry of parsedQueries) {
    const cachedCard = readCachedCard(
      entry.query,
      cacheStorage,
      now(),
      onCacheError,
    );
    if (cachedCard) {
      cards.set(entry.query, cachedCard);
      onCacheHit();
    } else {
      uncachedQueries.push(entry);
    }
  }
  let completedQueries = cards.size;
  if (completedQueries > 0) {
    onProgress({ completedQueries, totalQueries: parsedQueries.length });
  }

  const batches = splitPrintingQueries(uncachedQueries);
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    try {
      let nextPage = makeBatchSearchUrl(makeBatchSearchQuery(batch));
      const cardsByPrinting = new Map();
      while (nextPage) {
        const data = await fetchScryfallJson(nextPage, signal, {
          fetchImpl,
          wait,
          onRetry,
          beforeFetch,
        });
        if (data.object !== "list" || !Array.isArray(data.data)) {
          throw new Error("Scryfall returned an invalid card search list.");
        }

        for (const card of data.data) {
          if (
            card?.object !== "card" ||
            typeof card.set !== "string" ||
            typeof card.collector_number !== "string" ||
            typeof card.name !== "string"
          ) {
            throw new Error("Scryfall returned an invalid card in the search list.");
          }
          const keys = [
            `${card.set.toLowerCase()}:cn:${card.collector_number.toLowerCase()}`,
            `${card.set.toLowerCase()}:name:${card.name.toLocaleLowerCase()}`,
          ];
          for (const key of keys) {
            const matchingCards = cardsByPrinting.get(key) || [];
            matchingCards.push(card);
            cardsByPrinting.set(key, matchingCards);
          }
        }

        if (data.has_more) {
          if (typeof data.next_page !== "string") {
            throw new Error("Scryfall did not provide the next search page.");
          }
          const pageUrl = new URL(data.next_page);
          if (pageUrl.origin !== API_ROOT) {
            throw new Error("Scryfall provided an invalid search page URL.");
          }
          nextPage = pageUrl.href;
        } else {
          nextPage = null;
        }
      }

      for (const entry of batch) {
        const matchingCards = cardsByPrinting.get(entry.key) || [];
        const card =
          matchingCards.find(
            (item) => item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase(),
          ) || (matchingCards.length === 1 ? matchingCards[0] : null);
        if (!card) continue;
        cards.set(entry.query, card);
        writeCachedCard(entry.query, card, cacheStorage, now(), onCacheError);
      }
      completedQueries += batch.length;
      onProgress({ completedQueries, totalQueries: parsedQueries.length });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      for (const entry of batch) errors.set(entry.query, error);
      if (error instanceof ScryfallFetchError) {
        for (const remainingBatch of batches.slice(batchIndex + 1)) {
          for (const entry of remainingBatch) errors.set(entry.query, error);
        }
        break;
      }
      completedQueries += batch.length;
      onProgress({ completedQueries, totalQueries: parsedQueries.length });
    }
  }

  return { cards, errors };
}

export async function fetchScryfallPrintings(
  card,
  signal,
  { fetchImpl = fetch, wait = waitForRetry, onRetry = () => {}, beforeFetch } = {},
) {
  if (typeof card?.prints_search_uri !== "string") {
    throw new Error("Scryfall did not provide a printings search URL for this card.");
  }

  let nextUrl = card.prints_search_uri;
  try {
    if (new URL(nextUrl).origin !== API_ROOT) {
      throw new Error("Scryfall provided an invalid printings search URL.");
    }
  } catch {
    throw new Error("Scryfall provided an invalid printings search URL.");
  }

  const cacheKey = nextUrl;
  const cachedPrintings = printingsCache.get(cacheKey);
  if (cachedPrintings) return [...cachedPrintings];

  const printings = [];
  while (nextUrl) {
    const pageUrl = new URL(nextUrl);
    if (pageUrl.origin !== API_ROOT) {
      throw new Error("Scryfall provided an invalid printings page URL.");
    }

    const list = await fetchScryfallJson(pageUrl.href, signal, {
      fetchImpl,
      wait,
      onRetry,
      beforeFetch,
    });
    if (list.object !== "list" || !Array.isArray(list.data)) {
      throw new Error("Scryfall returned an invalid printings list.");
    }
    if (list.data.some((printing) => printing?.object !== "card")) {
      throw new Error("Scryfall returned an invalid card in the printings list.");
    }

    printings.push(...list.data);
    if (list.has_more) {
      if (typeof list.next_page !== "string") {
        throw new Error("Scryfall did not provide the next printings page.");
      }
      nextUrl = list.next_page;
    } else {
      nextUrl = null;
    }
  }

  if (printings.length === 0) {
    throw new Error("Scryfall returned no printings for this card.");
  }
  printingsCache.set(cacheKey, printings);
  return [...printings];
}

// The card-name part of a query: "Lightnig Bolt set:m10 cn:146" -> "Lightnig Bolt".
export function queryCardName(query) {
  const name = String(query)
    .split(/\s+(?=[a-z]+(?:[=<>]|:(?!\s)))/i)[0]
    .replace(/^!/, "")
    .replace(/^"(.*)"$/, "$1")
    .trim();
  return /[=<>]|:(?!\s)/.test(name) ? "" : name;
}

// Card names for a search, most played first; none found is an empty list.
async function searchNamesByPopularity(search, signal, fetchOptions) {
  const params = new URLSearchParams({ q: search, unique: "cards", order: "edhrec" });
  try {
    const data = await fetchScryfallJson(
      `${API_ROOT}/cards/search?${params}`,
      signal,
      fetchOptions,
    );
    return [...new Set((data.data || []).map((card) => card.name))];
  } catch (error) {
    if (error.status === 404) return [];
    throw error;
  }
}

function makeNameWordsSearch(words) {
  return words.map((word) => `name:"${word}"`).join(" ");
}

// Every card name, downloaded on the first misspelling and kept for the page.
function getNameIndex(signal, fetchOptions) {
  const key = fetchOptions.fetchImpl;
  if (!nameIndexCache.has(key)) {
    const index = fetchScryfallJson(
      `${API_ROOT}/catalog/card-names`,
      signal,
      fetchOptions,
    ).then((data) => buildNameIndex(data.data || []));
    nameIndexCache.set(key, index);
    index.catch(() => nameIndexCache.delete(key));
  }
  return nameIndexCache.get(key);
}

async function findMisspelledNames(name, signal, fetchOptions) {
  const matches = findClosestNames(name, await getNameIndex(signal, fetchOptions));
  if (!matches.length) return [];

  // Many names can be equally close ("ligtning"), so search for the corrected
  // words rather than for each name to learn which of them are popular.
  const searches = new Set();
  let length = 0;
  for (const { words } of matches) {
    const search = `(${makeNameWordsSearch(words)})`;
    if (searches.has(search)) continue;
    length += search.length + 4;
    if (length > MAX_BATCH_QUERY_LENGTH || searches.size >= MAX_CORRECTED_SEARCHES) break;
    searches.add(search);
  }
  let popular = [];
  try {
    popular = await searchNamesByPopularity(
      [...searches].join(" or "),
      signal,
      fetchOptions,
    );
  } catch (error) {
    // The order is a nicety; the names themselves are already known.
    if (error.name === "AbortError") throw error;
  }
  const popularity = new Map(popular.map((popularName, rank) => [popularName, rank]));
  const rank = (match) => popularity.get(match.name) ?? popularity.size;
  return matches
    .sort((a, b) => a.cost - b.cost || rank(a) - rank(b))
    .map((match) => match.name);
}

// Up to `limit` real card names close to a query that found nothing: names
// containing every typed word, or else the closest spellings. Both are ordered
// by how often the cards are played.
export async function fetchNameSuggestions(
  query,
  signal,
  { fetchImpl = fetch, beforeFetch = async () => {}, limit = 6 } = {},
) {
  const name = queryCardName(query);
  const words = splitNameWords(name);
  if (name.length < 2 || !words.length) return [];
  const fetchOptions = { fetchImpl, beforeFetch };

  let names = await searchNamesByPopularity(
    makeNameWordsSearch(words),
    signal,
    fetchOptions,
  );
  if (names.length) {
    // The search also matches inside words: "sol" finds "Isolated Chapel".
    const startsWords = names.map((candidate) => matchesWordStarts(name, candidate));
    names = [
      ...names.filter((_, index) => startsWords[index]),
      ...names.filter((_, index) => !startsWords[index]),
    ];
  } else {
    names = await findMisspelledNames(name, signal, fetchOptions);
  }
  return names
    .filter((candidate) => candidate.toLowerCase() !== name.toLowerCase())
    .slice(0, limit);
}
