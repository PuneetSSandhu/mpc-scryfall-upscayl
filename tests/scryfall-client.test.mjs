import assert from "node:assert/strict";
import test from "node:test";

import {
  CARD_CACHE_TTL_MS,
  fetchScryfallCard,
  fetchScryfallCardsBatch,
  fetchScryfallPrintings,
  getBatchablePrintingQueries,
  ScryfallFetchError,
} from "../docs/scryfall-client.mjs";

function response(data, status, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function createStorage() {
  const entries = new Map();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
}

test("retries 429 responses using Retry-After and returns the card", async () => {
  const waits = [];
  const retries = [];
  let calls = 0;
  const card = await fetchScryfallCard("set:ltr cn:744", undefined, {
    fetchImpl: async (url) => {
      calls += 1;
      assert.match(url, /cards\/search\?/);
      if (calls === 1) {
        return response({ details: "Rate limited" }, 429, { "Retry-After": "0.25" });
      }
      return response({ object: "card", name: "Sauron, the Dark Lord" }, 200);
    },
    wait: async (delayMs) => waits.push(delayMs),
    onRetry: (retry) => retries.push(retry),
  });

  assert.equal(card.name, "Sauron, the Dark Lord");
  assert.equal(calls, 2);
  assert.deepEqual(waits, [30000]);
  assert.deepEqual(retries, [
    {
      reason: "rate-limit",
      retryNumber: 1,
      delayMs: 30000,
    },
  ]);
});

test("continues retrying 429 responses until Scryfall returns the card", async () => {
  const waits = [];
  let calls = 0;
  const card = await fetchScryfallCard("set:ltr cn:744", undefined, {
    fetchImpl: async () => {
      calls += 1;
      if (calls < 4) return response({ details: "Rate limited" }, 429);
      return response({ object: "card", name: "Sauron, the Dark Lord" }, 200);
    },
    wait: async (delayMs) => waits.push(delayMs),
  });

  assert.equal(card.name, "Sauron, the Dark Lord");
  assert.equal(calls, 4);
  assert.deepEqual(waits, [30000, 60000, 120000]);
});

test("can cancel while waiting for an automatic rate-limit retry", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    fetchScryfallCard("set:ltr cn:744", controller.signal, {
      fetchImpl: async () => {
        calls += 1;
        return response({ details: "Rate limited" }, 429);
      },
      wait: async (delayMs) => {
        assert.equal(delayMs, 30000);
        controller.abort();
        throw new DOMException("Search cancelled.", "AbortError");
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});

test("retries browser network or CORS failures before returning the card", async () => {
  const waits = [];
  const retries = [];
  let calls = 0;
  const card = await fetchScryfallCard("set:ltr cn:744", undefined, {
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return response({ object: "card", name: "Sauron, the Dark Lord" }, 200);
    },
    wait: async (delayMs) => waits.push(delayMs),
    onRetry: (retry) => retries.push(retry),
  });

  assert.equal(card.name, "Sauron, the Dark Lord");
  assert.equal(calls, 2);
  assert.deepEqual(waits, [30000]);
  assert.deepEqual(retries, [
    {
      reason: "network",
      retryNumber: 1,
      maxRetries: 3,
      delayMs: 30000,
    },
  ]);
});

test("stops after repeated browser network or CORS failures", async () => {
  const waits = [];
  let calls = 0;
  await assert.rejects(
    fetchScryfallCard("set:ltr cn:744", undefined, {
      fetchImpl: async () => {
        calls += 1;
        throw new TypeError("Failed to fetch");
      },
      wait: async (delayMs) => waits.push(delayMs),
    }),
    ScryfallFetchError,
  );
  assert.equal(calls, 4);
  assert.deepEqual(waits, [30000, 60000, 120000]);
});

test("does not retry ordinary Scryfall errors", async () => {
  let calls = 0;
  await assert.rejects(
    fetchScryfallCard("set:unknown cn:1", undefined, {
      fetchImpl: async () => {
        calls += 1;
        return response({ details: "No cards found" }, 404);
      },
      wait: async () => {},
    }),
    /No cards found/,
  );
  assert.equal(calls, 1);
});

test("caches successful card data and avoids a second fetch", async () => {
  const storage = createStorage();
  let fetchCalls = 0;
  let cacheHits = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    return response({ object: "card", name: "Lightning Bolt" }, 200);
  };

  const first = await fetchScryfallCard("Lightning Bolt", undefined, {
    fetchImpl,
    storage,
    now: () => 1000,
  });
  const second = await fetchScryfallCard("Lightning Bolt", undefined, {
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error("Cache miss unexpectedly reached the network.");
    },
    storage,
    now: () => 2000,
    onCacheHit: () => {
      cacheHits += 1;
    },
  });

  assert.equal(first.name, "Lightning Bolt");
  assert.equal(second.name, "Lightning Bolt");
  assert.equal(fetchCalls, 1);
  assert.equal(cacheHits, 1);
});

test("fetches again after cached card data expires", async () => {
  const storage = createStorage();
  let now = 1000;
  let fetchCalls = 0;
  const first = await fetchScryfallCard("Lightning Bolt", undefined, {
    fetchImpl: async () => {
      fetchCalls += 1;
      return response({ object: "card", name: "Old data" }, 200);
    },
    storage,
    now: () => now,
  });

  now += CARD_CACHE_TTL_MS + 1;
  const refreshed = await fetchScryfallCard("Lightning Bolt", undefined, {
    fetchImpl: async () => {
      fetchCalls += 1;
      return response({ object: "card", name: "Fresh data" }, 200);
    },
    storage,
    now: () => now,
  });

  assert.equal(first.name, "Old data");
  assert.equal(refreshed.name, "Fresh data");
  assert.equal(fetchCalls, 2);
});

test("loads all paginated printings once and caches them for the page session", async () => {
  const firstPrinting = { object: "card", id: "printing-1" };
  const secondPrinting = { object: "card", id: "printing-2" };
  const card = {
    prints_search_uri: "https://api.scryfall.com/cards/search?q=oracleid%3Atest",
  };
  let fetchCalls = 0;
  const beforeFetchCalls = [];
  const fetchImpl = async (url) => {
    fetchCalls += 1;
    if (url === card.prints_search_uri) {
      return response(
        {
          object: "list",
          data: [firstPrinting],
          has_more: true,
          next_page: "https://api.scryfall.com/cards/search?q=oracleid%3Atest&page=2",
        },
        200,
      );
    }
    assert.equal(
      url,
      "https://api.scryfall.com/cards/search?q=oracleid%3Atest&page=2",
    );
    return response(
      { object: "list", data: [secondPrinting], has_more: false },
      200,
    );
  };

  const printings = await fetchScryfallPrintings(card, undefined, {
    fetchImpl,
    beforeFetch: async (signal) => beforeFetchCalls.push(signal),
  });
  const cachedPrintings = await fetchScryfallPrintings(card, undefined, {
    fetchImpl: async () => {
      throw new Error("Cached printings unexpectedly reached the network.");
    },
  });

  assert.deepEqual(printings, [firstPrinting, secondPrinting]);
  assert.deepEqual(cachedPrintings, printings);
  assert.equal(fetchCalls, 2);
  assert.deepEqual(beforeFetchCalls, [undefined, undefined]);
});

test("rejects printings URLs outside the Scryfall API", async () => {
  await assert.rejects(
    fetchScryfallPrintings(
      { prints_search_uri: "https://example.com/printings" },
      undefined,
      {
        fetchImpl: async () => {
          throw new Error("An external URL must not be fetched.");
        },
      },
    ),
    /invalid printings search URL/,
  );
});

test("batches set-specific lookups and caches returned card objects", async () => {
  const queries = [
    "Lightning Bolt set:sta cn:42",
    "Sauron, the Dark Lord set:ltr cn:744",
    "Adarkar Wastes set:eoc",
    "s:mh3 t:creature",
    "Lightning Bolt set:sta cn:42 lang:ja",
  ];
  const storage = createStorage();
  let fetchCalls = 0;
  const fetchImpl = async (url, options) => {
    fetchCalls += 1;
    const requestUrl = new URL(url);
    assert.equal(requestUrl.pathname, "/cards/search");
    assert.equal(requestUrl.searchParams.get("unique"), "prints");
    assert.equal(options.method, undefined);
    assert.match(
      requestUrl.searchParams.get("q"),
      /\(name:"Lightning Bolt" set:sta cn:42\)/,
    );
    assert.match(
      requestUrl.searchParams.get("q"),
      /\(name:"Sauron, the Dark Lord" set:ltr cn:744\)/,
    );
    assert.match(
      requestUrl.searchParams.get("q"),
      /\(name:"Adarkar Wastes" set:eoc\)/,
    );
    return response(
      {
        object: "list",
        data: [
          {
            object: "card",
            id: "lightning-bolt",
            name: "Lightning Bolt",
            set: "sta",
            collector_number: "42",
          },
          {
            object: "card",
            id: "sauron",
            name: "Sauron, the Dark Lord",
            set: "ltr",
            collector_number: "744",
          },
          {
            object: "card",
            id: "adarkar-wastes",
            name: "Adarkar Wastes",
            set: "eoc",
            collector_number: "147",
          },
        ],
        not_found: [],
      },
      200,
    );
  };

  assert.deepEqual(getBatchablePrintingQueries(queries), queries.slice(0, 3));
  const result = await fetchScryfallCardsBatch(queries, undefined, {
    fetchImpl,
    storage,
    now: () => 1000,
  });
  const cachedResult = await fetchScryfallCardsBatch(queries, undefined, {
    fetchImpl: async () => {
      throw new Error("Cached batch cards unexpectedly reached the network.");
    },
    storage,
    now: () => 2000,
  });

  assert.equal(fetchCalls, 1);
  assert.equal(result.cards.get(queries[0]).id, "lightning-bolt");
  assert.equal(result.cards.get(queries[1]).id, "sauron");
  assert.equal(result.cards.get(queries[2]).id, "adarkar-wastes");
  assert.equal(result.cards.has(queries[3]), false);
  assert.equal(cachedResult.cards.has(queries[4]), false);
  assert.equal(cachedResult.cards.size, 3);
});

test("splits batched requests before Scryfall's length and condition limits", async () => {
  const queries = Array.from({ length: 76 }, (_, index) =>
    index % 2 === 0
      ? `Test Card ${index + 1} set:tst`
      : `Test Card ${index + 1} set:tst cn:${index + 1}`,
  );
  const queryLengths = [];
  const queryConditionCounts = [];
  let identifierCount = 0;
  const result = await fetchScryfallCardsBatch(queries, undefined, {
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).pathname, "/cards/search");
      assert.equal(options.method, undefined);
      const batchQuery = new URL(url).searchParams.get("q");
      queryLengths.push(batchQuery.length);
      const identifiers = [
        ...batchQuery.matchAll(
          /\(name:"([^"]+)" set:([a-z\d]{2,8})(?: cn:([a-z\d.*\/-]+))?\)/gi,
        ),
      ];
      queryConditionCounts.push(identifiers.length);
      identifierCount += identifiers.length;
      return response(
        {
          object: "list",
          data: identifiers.map(([, name, set, collector_number]) => ({
            object: "card",
            id: `${set}-${collector_number || name}`,
            name,
            set,
            collector_number: collector_number || "1",
          })),
          not_found: [],
        },
        200,
      );
    },
  });

  assert.ok(queryLengths.length > 1);
  assert.ok(queryLengths.every((length) => length <= 900));
  assert.ok(queryConditionCounts.every((count) => count <= 20));
  assert.equal(identifierCount, 76);
  assert.equal(result.cards.size, 76);
});

test("falls back to a fuzzy name lookup when an exact name is not found", async () => {
  const urls = [];
  const fuzzyMatches = [];
  const card = await fetchScryfallCard("lightnig bolt", undefined, {
    storage: null,
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes("exact=")) {
        return response({ object: "error", details: "No card found" }, 404);
      }
      return response({ object: "card", name: "Lightning Bolt" }, 200);
    },
    onFuzzyMatch: (match) => fuzzyMatches.push(match),
  });

  assert.equal(card.name, "Lightning Bolt");
  assert.equal(urls.length, 2);
  assert.match(urls[0], /cards\/named\?exact=lightnig\+bolt/);
  assert.match(urls[1], /cards\/named\?fuzzy=lightnig\+bolt/);
  assert.deepEqual(fuzzyMatches, [{ query: "lightnig bolt", name: "Lightning Bolt" }]);
});

test("does not fuzzy-match Scryfall search syntax or non-404 failures", async () => {
  for (const [query, status] of [["t:creature s:zzz", 404], ["Lightning Bolt", 400]]) {
    let calls = 0;
    await assert.rejects(
      fetchScryfallCard(query, undefined, {
        storage: null,
        fetchImpl: async () => {
          calls += 1;
          return response({ object: "error", details: "Nope" }, status);
        },
      }),
      /Nope/,
    );
    assert.equal(calls, 1);
  }
});

test("reports when a Scryfall search matches more than one card", async () => {
  const matches = [];
  const card = await fetchScryfallCard("s:mh3 t:creature", undefined, {
    storage: null,
    fetchImpl: async () => response({
      object: "list",
      total_cards: 87,
      data: [{ object: "card", name: "First" }, { object: "card", name: "Second" }],
    }, 200),
    onMultipleMatches: ({ query, total }) => matches.push({ query, total }),
  });

  assert.equal(card.name, "First");
  assert.deepEqual(matches, [{ query: "s:mh3 t:creature", total: 87 }]);
});
