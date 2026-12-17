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

test("suggests autocomplete names, retrying with the longest word", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(new URL(url).searchParams.get("q"));
    return jsonResponse({
      data: urls.length === 1 ? [] : ["Craterhoof Behemoth", "Crater's Claws"],
    });
  };
  const names = await fetchNameSuggestions("Cratrhoof Behemoth set:mm3", undefined, {
    fetchImpl,
  });
  assert.deepEqual(urls, ["Cratrhoof Behemoth", "Cratrhoof"]);
  assert.deepEqual(names, ["Craterhoof Behemoth", "Crater's Claws"]);
});

test("returns nothing for pure search syntax and drops the query's own name", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse({ data: ["Sol Ring", "Solemn Simulacrum"] });
  };
  assert.deepEqual(await fetchNameSuggestions("t:goblin", undefined, { fetchImpl }), []);
  assert.equal(calls, 0);
  assert.deepEqual(
    await fetchNameSuggestions("sol ring", undefined, { fetchImpl }),
    ["Solemn Simulacrum"],
  );
});
