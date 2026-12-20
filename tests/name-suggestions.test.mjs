import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchNameSuggestions,
  queryCardName,
} from "../docs/scryfall-client.mjs";

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  };
}

test("extracts the card name from a query", () => {
  assert.equal(queryCardName("Lightnig Bolt set:m10 cn:146"), "Lightnig Bolt");
  assert.equal(queryCardName('!"Sol Ring"'), "Sol Ring");
  assert.equal(queryCardName("Circle of Protection: Red"), "Circle of Protection: Red");
  assert.equal(queryCardName("t:goblin c:r"), "");
});

function cards(...names) {
  return { data: names.map((name) => ({ name })) };
}

function fakeScryfall(catalog, search) {
  const requests = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    requests.push(url.searchParams.get("q") ?? url.pathname);
    if (url.pathname === "/catalog/card-names") return jsonResponse({ data: catalog });
    assert.equal(url.searchParams.get("order"), "edhrec");
    const body = search(url.searchParams.get("q"));
    return body ? jsonResponse(body) : jsonResponse({ details: "No cards" }, 404);
  };
  return { fetchImpl, requests };
}

test("suggests popular names first, with word starts ahead of other matches", async () => {
  const { fetchImpl, requests } = fakeScryfall([], () =>
    cards("Isolated Chapel", "Sol Ring", "Solemn Simulacrum"),
  );
  assert.deepEqual(await fetchNameSuggestions("sol", undefined, { fetchImpl }), [
    "Sol Ring",
    "Solemn Simulacrum",
    "Isolated Chapel",
  ]);
  assert.deepEqual(requests, ['name:"sol"']);
});

test("corrects misspellings from the name list, downloading it once", async () => {
  const { fetchImpl, requests } = fakeScryfall(
    ["Lightning Angel", "Lightning Bolt", "Lightning Helix", "Boltwave", "Jötun Grunt"],
    (search) =>
      search.includes('"Lightning"')
        ? cards("Lightning Bolt", "Lightning Helix", "Lightning Angel")
        : null,
  );
  const suggest = (query) => fetchNameSuggestions(query, undefined, { fetchImpl });
  assert.deepEqual(await suggest("Lightnig Bolt set:m10"), ["Lightning Bolt"]);
  assert.deepEqual(await suggest("ligtning"), [
    "Lightning Bolt",
    "Lightning Helix",
    "Lightning Angel",
  ]);
  assert.deepEqual(await suggest("lightningbolt"), ["Lightning Bolt"]);
  assert.deepEqual(await suggest("Jotun Grunt"), ["Jötun Grunt"]);
  assert.deepEqual(await suggest("zzzzqqqq"), []);
  assert.equal(requests.filter((request) => request === "/catalog/card-names").length, 1);
});

test("returns nothing for pure search syntax and drops the query's own name", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(cards("Sol Ring", "Sol Ring // Sol Ring"));
  };
  assert.deepEqual(await fetchNameSuggestions("t:goblin", undefined, { fetchImpl }), []);
  assert.equal(calls, 0);
  assert.deepEqual(
    await fetchNameSuggestions("sol ring", undefined, { fetchImpl }),
    ["Sol Ring // Sol Ring"],
  );
});
