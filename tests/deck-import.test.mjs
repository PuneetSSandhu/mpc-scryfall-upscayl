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
      "Card without a collector number",
    ],
  );
  assert.equal(result.duplicateCopies, 2);
  assert.deepEqual(result.skippedLines, []);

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

test("imports deck rows without set codes by card name", () => {
  const result = parseDeckText(
    "4x Lightning Bolt\n1 Sol Ring\n2 Lightning Bolt\n1x Bolt no set 42:cn=1",
  );

  assert.equal(result.type, "deck-list");
  assert.deepEqual(
    result.cards.map(({ query }) => query),
    ["Lightning Bolt", "Sol Ring"],
  );
  assert.equal(result.duplicateCopies, 5);
  assert.deepEqual(result.skippedLines, ["1x Bolt no set 42:cn=1"]);
});

test("keeps card names that contain a colon", () => {
  const result = parseDeckText("1 Circle of Protection: Red");
  assert.deepEqual(
    result.cards.map(({ query }) => query),
    ["Circle of Protection: Red"],
  );
});

test("understands section headers and sideboard prefixes from common exports", () => {
  const result = parseDeckText(
    [
      "Commander (1)",
      "1 Atraxa, Praetors' Voice",
      "Creatures (2)",
      "1 Llanowar Elves (M19) 314",
      "1 Birds of Paradise",
      "// Lands",
      "1 Command Tower",
      "SIDEBOARD:",
      "SB: 2 Duress",
      "",
      "Maybeboard",
      "1 Craterhoof Behemoth",
      "3 Cultivate",
    ].join("\n"),
  );

  assert.equal(result.type, "deck-list");
  assert.deepEqual(
    result.cards.map(({ query }) => query),
    [
      "Atraxa, Praetors' Voice",
      "Llanowar Elves set:m19 cn:314",
      "Birds of Paradise",
      "Command Tower",
      "Duress",
    ],
  );
  assert.equal(result.skippedSectionCopies, 4);
  assert.deepEqual(result.skippedLines, []);
});

test("strips Archidekt tags and foil markers from rows", () => {
  const result = parseDeckText(
    "1x Sol Ring (CMM) 395 *F* [Ramp] ^Have,#37d67a^\n1x Arcane Signet [Ramp]",
  );
  assert.deepEqual(
    result.cards.map(({ query }) => query),
    ["Sol Ring set:cmm cn:395", "Arcane Signet"],
  );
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
  const deck = sanitizeSearchText(`${deckText}1x Unmatched row cn:1`);
  assert.equal(deck.queries.length, 7);
  assert.equal(deck.skippedLines.length, 1);
  assert.equal(deck.nameOnlyCount, 0);
  assert.equal(sanitizeSearchText("1 Sol Ring\n1 Mox Opal (SOM) 179").nameOnlyCount, 1);
  assert.equal(deck.setOnlyCount, 7);
  assert.equal(deck.normalizedText.split("\n").length, 7);

  const searches = sanitizeSearchText(" Arcane Signet \n\nArcane Signet\nset:mh3 t:creature ");
  assert.equal(searches.normalizedText, "Arcane Signet\nset:mh3 t:creature");
  assert.equal(searches.duplicateQueries, 1);
});

test("adds up copies of the same printing for home printing", () => {
  const { cards } = parseDeckText("4 Lightning Bolt\n1 Sol Ring (CMM) 395\nSideboard\n2 Lightning Bolt");
  assert.deepEqual(cards.map(({ quantity }) => quantity), [6, 1]);
});
