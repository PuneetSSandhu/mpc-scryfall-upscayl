import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  makePrintingQuery,
  parseDeckText,
  sanitizeSearchText,
} from "../docs/deck-import.mjs";

test("imports exact printings and collapses copies without merging different art", async () => {
  const deckText = await readFile(
    new URL("./fixtures/deck-export.txt", import.meta.url),
    "utf8",
  );
  const result = parseDeckText(deckText);

  assert.equal(result.type, "deck-list");
  assert.deepEqual(
    result.cards.map(({ query }) => query),
    [
      "Sauron, the Dark Lord set:ltr cn:744",
      "Lightning Bolt set:sta cn:42",
      "Lightning Bolt set:m10 cn:146",
    ],
  );
  assert.equal(result.duplicateCopies, 2);
  assert.deepEqual(result.skippedLines, ["1x Card without a collector number"]);

  const bracketedPrinting = parseDeckText("1 Sol Ring [CMM] #395 *F*");
  assert.deepEqual(
    bracketedPrinting.cards.map(({ query }) => query),
    ["Sol Ring set:cmm cn:395"],
  );

  const starredPrinting = parseDeckText(
    "1x Ajani, Caller of the Pride (PSDC) #1★",
  );
  assert.deepEqual(
    starredPrinting.cards.map(({ query }) => query),
    ["Ajani, Caller of the Pride set:psdc cn:1"],
  );
});

test("normalizes printing queries and preserves language filters", () => {
  assert.equal(
    makePrintingQuery({
      name: "Lightning Bolt",
      set: "sta",
      collector_number: "42",
      lang: "ja",
    }),
    "Lightning Bolt set:sta cn:42 lang:ja",
  );
});

test("imports Archidekt rows with set codes and ignores category tags", async () => {
  const deckText = await readFile(
    new URL("./fixtures/archidekt-export.txt", import.meta.url),
    "utf8",
  );
  const result = parseDeckText(deckText);

  assert.equal(result.type, "deck-list");
  assert.deepEqual(
    result.cards.map(({ query }) => query),
    [
      "Adarkar Wastes set:eoc",
      "Adeline, Resplendent Cathar set:pmid",
      "An Offer You Can't Refuse set:fdn",
      "Animate Dead set:soc",
      "Arcane Signet set:p30m",
      "Auton Soldier set:who",
      "Bard, King of Dale set:hob",
    ],
  );
  assert.equal(result.duplicateCopies, 0);
  assert.deepEqual(result.skippedLines, []);

  const duplicate = parseDeckText(`${deckText}1x Adarkar Wastes (EOC) [Lands]`);
  assert.equal(duplicate.cards.length, 7);
  assert.equal(duplicate.duplicateCopies, 1);
});

test("rejects deck rows without set codes", () => {
  const result = parseDeckText(
    "4x Lightning Bolt\n1x Sol Ring\n1x Bolt no set 42:cn=1",
  );

  assert.equal(result.type, "deck-list");
  assert.equal(result.cards.length, 0);
  assert.equal(result.skippedLines.length, 3);
});

test("preserves existing search-list imports", () => {
  const text = "Arcane Signet\nSauron, the Dark Lord s:ltr cn:744\n";
  assert.deepEqual(parseDeckText(text), { type: "search-list", text });
});

test("sanitizes pasted deck rows and duplicate search lines", async () => {
  const deckText = await readFile(
    new URL("./fixtures/archidekt-export.txt", import.meta.url),
    "utf8",
  );
  const deck = sanitizeSearchText(`${deckText}1x Unmatched row`);
  assert.equal(deck.queries.length, 7);
  assert.equal(deck.skippedLines.length, 1);
  assert.equal(deck.setOnlyCount, 7);
  assert.equal(deck.normalizedText.split("\n").length, 7);

  const searches = sanitizeSearchText(" Arcane Signet \n\nArcane Signet\nset:mh3 t:creature ");
  assert.equal(searches.normalizedText, "Arcane Signet\nset:mh3 t:creature");
  assert.equal(searches.duplicateQueries, 1);
});
