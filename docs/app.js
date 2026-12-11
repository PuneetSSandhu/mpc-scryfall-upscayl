"use strict";

import {
  extendAndUpscale,
} from "./image-processing.js?v=58";
import {
  isSecretLairCard,
  isExtendedArtCard,
  supportsSecurityStampRemoval,
} from "./security-stamp.mjs?v=8";
import {
  preparedFaceGroupKey,
  preparedImageKey,
} from "./prepared-image-key.mjs?v=3";
import {
  makePrintingQuery,
  parseDeckText,
  sanitizeSearchText,
} from "./deck-import.mjs?v=8";
import {
  fetchScryfallCard,
  fetchScryfallCardsBatch,
  fetchScryfallPrintings,
  getBatchablePrintingQueries,
  ScryfallFetchError,
} from "./scryfall-client.mjs?v=12";

const STORAGE_KEY = "mpc-scryfall-library-searches-v1";
const RATE_LIMIT_DELAY_MS = 750;
const DOWNLOAD_INTERVAL_MS = 600;

const queryInput = document.querySelector("#card-queries");
const queryCount = document.querySelector("#query-count");
const searchButton = document.querySelector("#search-button");
const prepareButton = document.querySelector("#prepare-button");
const stampRemovalToggle = document.querySelector("#remove-security-stamps");
const stampTypeOptions = document.querySelector("#stamp-types");
const ovalStampToggle = document.querySelector("#remove-oval-stamp");
const triangleStampToggle = document.querySelector("#remove-triangle-stamp");
const cancelButton = document.querySelector("#cancel-button");
const importInput = document.querySelector("#import-file");
const exportButton = document.querySelector("#export-button");
const results = document.querySelector("#results");
const status = document.querySelector("#status");
const searchProgress = document.querySelector("#search-progress");
const preparedSection = document.querySelector("#prepared-section");
const preparedStatus = document.querySelector("#prepared-status");
const preparedResults = document.querySelector("#prepared-results");
const selectionCount = document.querySelector("#selection-count");
const selectAllButton = document.querySelector("#select-all-button");
const downloadAllButton = document.querySelector("#download-all-button");
const downloadSelectedButton = document.querySelector("#download-selected-button");

let activeController = null;
let foundCards = [];
let downloadsInProgress = false;
let saveDirectory = null;
let cachedSearchKey = null;
let nextScryfallRequestAt = 0;
const outputUrls = new Set();
const outputBlobs = new Map();
const selectedOutputs = new Map();
const preparedImageKeys = new Set();
const curveModeOverrides = new Map();
const stampModeOverrides = new Map();

function updateSelectionControls() {
  const count = selectedOutputs.size;
  const total = preparedResults.querySelectorAll(".selection-button").length;
  selectionCount.textContent = `${count} selected`;
  const allSelected = total > 0 && count === total;
  selectAllButton.textContent = allSelected ? "Deselect all" : "Select all";
  selectAllButton.disabled = total === 0 || activeController !== null;
  downloadAllButton.disabled =
    total === 0 || activeController !== null || downloadsInProgress;
  downloadSelectedButton.disabled = count === 0 || downloadsInProgress;
  for (const button of preparedResults.querySelectorAll(".card-option-toggle")) {
    button.disabled = activeController !== null;
  }
}

function toggleSelectAllOutputs() {
  const buttons = [...preparedResults.querySelectorAll(".selection-button")];
  const allSelected =
    buttons.length > 0 &&
    buttons.every((button) => button.getAttribute("aria-pressed") === "true");

  if (allSelected) {
    for (const button of buttons) {
      if (button.getAttribute("aria-pressed") === "true") button.click();
    }
    return;
  }

  for (const button of buttons) {
    if (button.getAttribute("aria-pressed") !== "true") button.click();
  }
}

function getQueries() {
  const seen = new Set();
  return queryInput.value
    .split(/\r?\n/)
    .map((query) => query.trim())
    .filter((query) => {
      if (!query) return false;
      const key = query.toLocaleLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function updateQueryCount() {
  const count = getQueries().length;
  queryCount.textContent = `${count} ${count === 1 ? "search" : "searches"}`;
  searchButton.disabled = count === 0 || activeController !== null;
  prepareButton.disabled = foundCards.length === 0 || activeController !== null;
  stampRemovalToggle.disabled = activeController !== null;
  stampTypeOptions.disabled =
    !stampRemovalToggle.checked || activeController !== null;
  exportButton.disabled = count === 0 || activeController !== null;
  queryInput.disabled = activeController !== null;
  importInput.disabled = activeController !== null;
  results.classList.toggle("is-busy", activeController !== null);
  for (const select of results.querySelectorAll(".printing-select")) {
    select.disabled = activeController !== null;
  }
  for (const button of document.querySelectorAll(".card-remove-button")) {
    button.disabled = activeController !== null;
  }
}

function setStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}

function updateSearchProgress(completed, total, waiting = false) {
  if (!activeController || total <= 0) {
    searchProgress.hidden = true;
    delete searchProgress.dataset.waiting;
    return;
  }

  searchProgress.hidden = false;
  searchProgress.max = total;
  if (waiting) {
    searchProgress.removeAttribute("value");
    searchProgress.dataset.waiting = "true";
    return;
  }

  searchProgress.value = Math.min(completed, total);
  delete searchProgress.dataset.waiting;
}

function describeRetry({ reason, retryNumber, maxRetries, delayMs }) {
  const delaySeconds = Math.ceil(delayMs / 1000);
  if (reason === "rate-limit") {
    return `Scryfall is rate-limiting requests. Waiting ${delaySeconds}s before automatically resuming.`;
  }
  return `Scryfall's response is unavailable to the browser. Retrying in ${delaySeconds}s (${retryNumber}/${maxRetries}); this may be a network/CORS issue or a hidden rate-limit response.`;
}

function saveSearches() {
  try {
    localStorage.setItem(STORAGE_KEY, queryInput.value);
  } catch (error) {
    setStatus(`Could not save this list in your browser: ${error.message}`, "error");
  }
  updateQueryCount();
}

function loadSearches() {
  try {
    queryInput.value = localStorage.getItem(STORAGE_KEY) || "";
  } catch (error) {
    setStatus(`Could not load the saved list: ${error.message}`, "error");
  }
  updateQueryCount();
}

function findCard(query, signal, options = {}) {
  return fetchScryfallCard(query, signal, options);
}

function faceSideName(faceIndex) {
  return faceIndex === 0 ? "Front" : faceIndex === 1 ? "Back" : `Face ${faceIndex + 1}`;
}

function cardFaces(card) {
  if (Array.isArray(card.card_faces) && card.layout !== "split") {
    const imageFaces = card.card_faces
      .map((face, index) => ({
        face,
        label: card.card_faces.length > 1 ? faceSideName(index) : "",
      }))
      .filter(({ face }) => face.image_uris?.png || face.image_uris?.large);
    if (imageFaces.length > 0) return imageFaces;
  }

  return card.image_uris?.png || card.image_uris?.large
    ? [{ face: card, label: "" }]
    : [];
}

function appendText(parent, tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.textContent = text;
  parent.append(element);
  return element;
}

function formatPrinting(card) {
  const setCode = card.set?.toUpperCase() || "Unknown set";
  const collectorNumber = card.collector_number || "—";
  const releaseYear = card.released_at?.slice(0, 4);
  const language = card.lang?.toUpperCase() || "Unknown language";
  const finishes = card.finishes?.length
    ? ` · ${card.finishes.join("/")}`
    : "";
  return `${card.set_name || setCode} (${setCode}) · #${collectorNumber}` +
    `${releaseYear ? ` · ${releaseYear}` : ""} · ${language}${finishes}`;
}

async function waitForScryfallRequest(signal) {
  const now = Date.now();
  const waitMs = Math.max(0, nextScryfallRequestAt - now);
  nextScryfallRequestAt =
    Math.max(now, nextScryfallRequestAt) + RATE_LIMIT_DELAY_MS;
  if (waitMs > 0) await delay(waitMs, signal);
}

function applyPrintingSelection(card, query, article, select) {
  if (activeController) {
    select.value = article.dataset.cardId;
    setStatus("Wait for the current search to finish before changing a printing.", "info");
    return;
  }

  const resultIndex = foundCards.findIndex((result) => result.query === query);
  if (resultIndex < 0) {
    select.value = article.dataset.cardId;
    setStatus("This search result is no longer available. Search again to refresh it.", "error");
    return;
  }
  if (foundCards.some((result, index) => index !== resultIndex && result.card.id === card.id)) {
    select.value = article.dataset.cardId;
    setStatus("That printing is already in the search results.", "info");
    return;
  }

  let newQuery;
  try {
    newQuery = makePrintingQuery(card);
  } catch (error) {
    select.value = article.dataset.cardId;
    setStatus(error.message, "error");
    return;
  }

  const lines = queryInput.value.split(/\r?\n/);
  const lineIndex = lines.findIndex(
    (line) => line.trim().toLocaleLowerCase() === query.toLocaleLowerCase(),
  );
  if (lineIndex < 0) {
    select.value = article.dataset.cardId;
    setStatus("Could not update the matching search-list entry.", "error");
    return;
  }

  lines[lineIndex] = newQuery;
  queryInput.value = lines.join("\n");
  foundCards[resultIndex] = { card, query: newQuery };
  saveSearches();
  cachedSearchKey = JSON.stringify(getQueries());
  removePreparedPrinting(article.dataset.cardId);
  article.replaceWith(makeCardResult(card, newQuery));
  setStatus(
    `Changed ${card.name} to ${formatPrinting(card)}. The search list was updated.`,
    "success",
  );
}

const undoStack = [];
const redoStack = [];

function clearRemovalHistory() {
  for (const entry of undoStack) {
    for (const { url } of entry.prepared?.items || []) {
      URL.revokeObjectURL(url);
      outputUrls.delete(url);
    }
  }
  undoStack.length = 0;
  redoStack.length = 0;
}

function detachPreparedCard(cardId) {
  const articles = [...preparedResults.querySelectorAll(".card-result")].filter(
    (article) => article.dataset.preparedCardId === cardId,
  );
  const nodes = [];
  const items = [];
  for (const article of articles) {
    const node = article.closest(".double-face-card") || article;
    if (!nodes.some((entry) => entry.node === node)) {
      nodes.push({ node, nextSibling: node.nextSibling });
    }
    const url = article.querySelector("a[download]")?.href;
    const key = article.dataset.preparedImageKey;
    items.push({
      url,
      blob: outputBlobs.get(url),
      key,
      selectedName: selectedOutputs.get(url),
    });
    outputBlobs.delete(url);
    selectedOutputs.delete(url);
    preparedImageKeys.delete(key);
  }
  for (const { node } of nodes) node.remove();
  preparedSection.hidden = preparedResults.childElementCount === 0;
  updateSelectionControls();
  return { nodes, items };
}

function restorePreparedCard(prepared) {
  if (!prepared || prepared.nodes.length === 0) return;
  for (const { node, nextSibling } of prepared.nodes) {
    if (nextSibling?.parentNode === preparedResults) {
      preparedResults.insertBefore(node, nextSibling);
    } else {
      preparedResults.append(node);
    }
  }
  for (const { url, blob, key, selectedName } of prepared.items) {
    if (blob) outputBlobs.set(url, blob);
    if (selectedName !== undefined) selectedOutputs.set(url, selectedName);
    preparedImageKeys.add(key);
  }
  preparedSection.hidden = false;
  updateSelectionControls();
}

function setHistoryStatus(message, actionLabel, action) {
  setStatus(`${message} `, "success");
  if (!actionLabel) return;
  const link = document.createElement("button");
  link.type = "button";
  link.className = "status-undo-button";
  link.textContent = actionLabel;
  link.addEventListener("click", action);
  status.append(link);
}

function applyRemoval(entry) {
  const { card, query, article } = entry;
  const lines = queryInput.value.split(/\r?\n/);
  const lineIndex = lines.findIndex(
    (line) => line.trim().toLocaleLowerCase() === query.toLocaleLowerCase(),
  );
  const hasPrepared = [...preparedResults.querySelectorAll(".card-result")].some(
    (item) => item.dataset.preparedCardId === card.id,
  );
  if (lineIndex < 0 && !article?.isConnected && !hasPrepared) return false;
  const resultIndex = foundCards.findIndex((result) => result.query === query);

  entry.lineIndex = lineIndex;
  entry.lineText = lineIndex >= 0 ? lines[lineIndex] : "";
  entry.resultIndex = resultIndex;
  entry.removedResult = resultIndex >= 0 ? foundCards[resultIndex] : null;
  entry.nextSibling = article?.isConnected ? article.nextSibling : null;
  entry.articleWasConnected = Boolean(article?.isConnected);

  if (lineIndex >= 0) {
    lines.splice(lineIndex, 1);
    queryInput.value = lines.join("\n");
  }
  if (entry.removedResult) foundCards.splice(resultIndex, 1);
  saveSearches();
  cachedSearchKey = JSON.stringify(getQueries());
  if (entry.articleWasConnected) article.remove();
  entry.prepared = detachPreparedCard(card.id);
  reconcilePreparedResults(getQueries());
  if (foundCards.length === 0 && results.childElementCount === 0) appendEmptyState();
  updateQueryCount();
  return true;
}

function applyRestore(entry) {
  const { article, nextSibling, lineText, lineIndex, resultIndex, removedResult } = entry;
  if (lineIndex >= 0) {
    const current = queryInput.value.split(/\r?\n/);
    if (current.length === 1 && current[0] === "") current.length = 0;
    current.splice(Math.min(lineIndex, current.length), 0, lineText);
    queryInput.value = current.join("\n");
  }
  if (entry.articleWasConnected) {
    results.querySelector(".empty-state")?.remove();
    if (nextSibling?.parentNode === results) results.insertBefore(article, nextSibling);
    else results.append(article);
  }
  if (removedResult) foundCards.splice(Math.min(resultIndex, foundCards.length), 0, removedResult);
  restorePreparedCard(entry.prepared);
  entry.prepared = null;
  saveSearches();
  cachedSearchKey = JSON.stringify(getQueries());
}

function undoRemoval() {
  if (activeController) return;
  const entry = undoStack.pop();
  if (!entry) return;
  applyRestore(entry);
  redoStack.push(entry);
  setHistoryStatus(
    `Restored ${entry.card.name || entry.query}.`,
    "Redo",
    redoRemoval,
  );
}

function redoRemoval() {
  if (activeController) return;
  const entry = redoStack.pop();
  if (!entry) return;
  if (!applyRemoval(entry)) {
    setStatus("Could not find the matching search-list entry.", "error");
    return;
  }
  undoStack.push(entry);
  setHistoryStatus(
    `Removed ${entry.card.name || entry.query} from the search list.`,
    "Undo",
    undoRemoval,
  );
}

function removeCardResult(card, query, article) {
  if (activeController) return;
  const entry = { card, query, article };
  if (!applyRemoval(entry)) {
    setStatus("Could not find the matching search-list entry.", "error");
    return;
  }
  undoStack.push(entry);
  redoStack.length = 0;
  setHistoryStatus(
    `Removed ${card.name || query} from the search list.`,
    "Undo",
    undoRemoval,
  );
}

function makeRemoveButton(card, label, getTarget) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "card-remove-button";
  button.textContent = "×";
  button.title = "Remove card";
  button.disabled = activeController !== null;
  button.setAttribute("aria-label", `Remove ${label} from the search list`);
  button.addEventListener("click", () => {
    const { query, article } = getTarget();
    if (query) removeCardResult(card, query, article);
  });
  return button;
}

function makePreparedRemoveButton(card, scope) {
  return makeRemoveButton(card, card.name || "card", () => ({
    query: scope().querySelector(".card-result")?.dataset.preparedQuery ||
      (scope().classList.contains("card-result") ? scope().dataset.preparedQuery : undefined),
    article: results.querySelector(
      `.card-result[data-card-id="${CSS.escape(card.id)}"]`,
    ),
  }));
}

function makePrintingSelector(card, query, article) {
  const control = document.createElement("label");
  control.className = "printing-control";
  appendText(control, "span", "printing-label", "Printing");

  const select = document.createElement("select");
  select.className = "printing-select";
  select.setAttribute("aria-label", `Choose printing for ${card.name || query}`);
  const currentOption = document.createElement("option");
  currentOption.value = card.id;
  currentOption.textContent = formatPrinting(card);
  select.append(currentOption);
  control.append(select);

  const message = appendText(
    control,
    "span",
    "printing-status",
    "Open to load all printings.",
  );
  let printings;
  let loading;

  const loadPrintings = () => {
    if (printings || loading) return loading;
    message.textContent = "Loading all printings from Scryfall…";
    loading = fetchScryfallPrintings(card, undefined, {
      beforeFetch: waitForScryfallRequest,
      onRetry: (retry) => {
        message.textContent = `${describeRetry(retry)}…`;
      },
    })
      .then((items) => {
        printings = items.some((item) => item.id === card.id)
          ? items
          : [card, ...items];
        select.replaceChildren();
        for (const printing of printings) {
          const option = document.createElement("option");
          option.value = printing.id;
          option.textContent = formatPrinting(printing);
          select.append(option);
        }
        select.value = card.id;
        message.textContent = `${printings.length} printings available.`;
      })
      .catch((error) => {
        message.textContent = `Could not load printings: ${error.message} Open to retry.`;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  select.addEventListener("focus", loadPrintings);
  select.addEventListener("pointerdown", loadPrintings);
  select.addEventListener("click", loadPrintings);
  select.addEventListener("change", () => {
    const selected = printings?.find((item) => item.id === select.value);
    if (selected && selected.id !== article.dataset.cardId) {
      applyPrintingSelection(selected, query, article, select);
    }
  });
  return control;
}

function updateFaceFlipButton(button, card, faceCount, activeFaceIndex) {
  const nextFaceIndex = (activeFaceIndex + 1) % faceCount;
  button.setAttribute(
    "aria-label",
    `Show ${faceSideName(nextFaceIndex).toLowerCase()} of ${card.name || "card"}`,
  );
  button.title = `Show ${faceSideName(nextFaceIndex).toLowerCase()}`;
  button.setAttribute("aria-pressed", String(activeFaceIndex !== 0));
  button.classList.toggle("is-flipped", activeFaceIndex !== 0);
}

function makeFaceFlipButton(card, faceCount, onFlip) {
  let activeFaceIndex = 0;
  const button = document.createElement("button");
  button.className = "button button-secondary face-flip-button face-flip-button--wide";
  button.type = "button";
  button.textContent = "↻ Flip card";
  button.addEventListener("click", () => {
    activeFaceIndex = (activeFaceIndex + 1) % faceCount;
    onFlip(activeFaceIndex);
    updateFaceFlipButton(button, card, faceCount, activeFaceIndex);
  });
  updateFaceFlipButton(button, card, faceCount, 0);
  return button;
}

function makeCardResult(card, query) {
  const article = document.createElement("article");
  article.className = "card-result";
  article.dataset.cardId = card.id;

  const header = document.createElement("header");
  header.className = "card-result-header";
  appendText(header, "h3", "", card.name || query);
  appendText(
    header,
    "p",
    "",
    `${card.set_name || card.set?.toUpperCase() || "Unknown set"} · ${card.collector_number || "—"}`,
  );
  header.append(
    makeRemoveButton(card, card.name || query, () => ({ query, article })),
  );
  article.append(header);
  article.append(makePrintingSelector(card, query, article));

  const faces = cardFaces(card);
  if (faces.length > 1) article.classList.add("card-result--double-face");
  if (faces.length === 0) {
    appendText(article, "p", "face-label", "Scryfall did not provide an image for this card.");
  }

  const facePanels = [];
  for (const [faceIndex, { face, label }] of faces.entries()) {
    const facePanel = document.createElement("div");
    facePanel.className = "face-panel";
    facePanel.hidden = faceIndex !== 0;
    facePanels.push(facePanel);
    if (label) appendText(facePanel, "p", "face-label", label);

    const imageUrl = face.image_uris.png || face.image_uris.large;
    const imageLink = document.createElement("a");
    imageLink.className = "card-image-link";
    imageLink.href = imageUrl;
    imageLink.target = "_blank";
    imageLink.rel = "noopener noreferrer";
    imageLink.setAttribute("aria-label", `Open original image for ${face.name || card.name}`);

    const image = document.createElement("img");
    image.className = "card-image";
    image.src = imageUrl;
    image.alt = `Unaltered Scryfall scan of ${face.name || card.name}`;
    image.loading = "lazy";
    image.decoding = "async";
    image.addEventListener("error", () => {
      const fallback = document.createElement("span");
      fallback.className = "image-unavailable";
      fallback.textContent = "Original image unavailable. Open Scryfall for details.";
      image.replaceWith(fallback);
    }, { once: true });
    imageLink.append(image);
    facePanel.append(imageLink);
    article.append(facePanel);
  }

  if (facePanels.length > 1) {
    const flipButton = makeFaceFlipButton(card, facePanels.length, (activeIndex) => {
      facePanels.forEach((panel, index) => {
        panel.hidden = index !== activeIndex;
      });
    });
    article.append(flipButton);
  }

  const footer = document.createElement("footer");
  footer.className = "card-result-footer";
  appendText(footer, "span", "", card.artist ? `Artist: ${card.artist}` : `Search: ${query}`);
  const sourceLink = document.createElement("a");
  sourceLink.href = card.scryfall_uri;
  sourceLink.target = "_blank";
  sourceLink.rel = "noopener noreferrer";
  sourceLink.textContent = "Scryfall ↗";
  footer.append(sourceLink);
  article.append(footer);

  return article;
}

function appendError(query, error) {
  const item = document.createElement("article");
  item.className = "error-result";
  appendText(item, "strong", "", `Could not find: ${query}`);
  appendText(item, "p", "", error.message || String(error));
  results.append(item);
}

function appendEmptyState() {
  const empty = document.createElement("div");
  empty.className = "empty-state";
  appendText(empty, "span", "empty-icon", "✦");
  appendText(empty, "h3", "", "Your results will appear here");
  appendText(empty, "p", "", "Card images link directly to their original Scryfall scans.");
  results.append(empty);
}

function clearPreparedResults() {
  for (const url of outputUrls) URL.revokeObjectURL(url);
  outputUrls.clear();
  outputBlobs.clear();
  selectedOutputs.clear();
  preparedImageKeys.clear();
  curveModeOverrides.clear();
  stampModeOverrides.clear();
  preparedResults.replaceChildren();
  preparedSection.hidden = true;
  preparedStatus.textContent = "";
  updateSelectionControls();
}

function removePreparedPrinting(cardId) {
  const articles = [...preparedResults.querySelectorAll(".card-result")].filter(
    (article) => article.dataset.preparedCardId === cardId,
  );
  let removed = 0;

  for (const article of articles) {
    const download = article.querySelector("a[download]");
    if (download) {
      const url = download.href;
      URL.revokeObjectURL(url);
      outputUrls.delete(url);
      outputBlobs.delete(url);
      selectedOutputs.delete(url);
    }
    preparedImageKeys.delete(article.dataset.preparedImageKey);
    article.remove();
    removed += 1;
  }

  for (const group of preparedResults.querySelectorAll(".double-face-card")) {
    if (group.querySelector(".card-result")) continue;
    group.remove();
  }
  if (removed > 0) {
    preparedSection.hidden = preparedResults.childElementCount === 0;
    preparedStatus.textContent =
      `Removed ${removed} prepared ${removed === 1 ? "image" : "images"} for the previous printing.`;
    updateSelectionControls();
  }
  return removed;
}

function reconcilePreparedResults(queries) {
  const activeQueries = new Set(queries);
  const activeCardIds = new Set(foundCards.map(({ card }) => card.id));
  const articles = [...preparedResults.querySelectorAll(".card-result")];
  let removed = 0;
  for (const article of articles) {
    if (
      activeQueries.has(article.dataset.preparedQuery) ||
      activeCardIds.has(article.dataset.preparedCardId)
    ) {
      continue;
    }
    removePreparedArticle(article);
    removed += 1;
  }

  for (const group of preparedResults.querySelectorAll(".double-face-card")) {
    if (group.querySelector(".card-result")) continue;
    group.remove();
  }
  if (removed === 0) return 0;

  preparedSection.hidden = preparedResults.childElementCount === 0;
  preparedStatus.textContent =
    `Removed ${removed} prepared ${removed === 1 ? "image" : "images"} ` +
    "that are no longer in the search list.";
  updateSelectionControls();
  return removed;
}

function safeFileName(value) {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function makeOutputName(card, faceIndex, faceCount) {
  const cardName = (card.name || "card").replaceAll("//", "&");
  const facePart = faceCount > 1 ? `#${faceSideName(faceIndex).toLowerCase().replace(" ", "")}` : "";
  return safeFileName(
    `${cardName}#${(card.set || "unknown").toUpperCase()}#${card.collector_number || "card"}` +
      `${facePart}#cornerart-edge-v7.png`,
  );
}

function makePreparedOptionToggle(label, option, enabled, imageName, onToggle) {
  const control = document.createElement("button");
  control.className = "card-option-toggle";
  control.type = "button";
  control.dataset.option = option;
  control.setAttribute("role", "switch");
  control.setAttribute("aria-checked", String(enabled));
  control.setAttribute("aria-label", `${label} for ${imageName}`);
  appendText(control, "span", "card-option-label", label);
  const track = document.createElement("span");
  track.className = "curve-toggle-track";
  track.setAttribute("aria-hidden", "true");
  const knob = document.createElement("span");
  knob.className = "curve-toggle-knob";
  track.append(knob);
  control.append(track);
  control.addEventListener("click", () => {
    const nextEnabled = control.getAttribute("aria-checked") !== "true";
    control.setAttribute("aria-checked", String(nextEnabled));
    onToggle(nextEnabled);
  });
  return control;
}

function appendPreparedImage(
  card,
  query,
  face,
  faceIndex,
  faceCount,
  blob,
  container = preparedResults,
  preparedKey,
  {
    stampOptions,
    curveMode = "auto",
    curveEnabled = curveMode === "on",
    stampMode = "auto",
    stampRemoved = stampMode === "on",
    insertBefore = null,
  } = {},
) {
  const url = URL.createObjectURL(blob);
  outputUrls.add(url);
  outputBlobs.set(url, blob);
  const fileName = makeOutputName(card, faceIndex, faceCount);
  const imageName = face.name || card.name;

  const article = document.createElement("article");
  article.className = "card-result";
  article.dataset.preparedCardId = card.id;
  article.dataset.preparedQuery = query;
  article.dataset.preparedImageKey = preparedKey;
  article.dataset.curveMode = curveMode;
  article.dataset.curveEnabled = String(curveEnabled);
  article.dataset.stampMode = stampMode;
  article.dataset.stampRemoved = String(stampRemoved);
  preparedImageKeys.add(preparedKey);
  if (faceCount > 1) article.classList.add("card-result--double-face");
  const header = document.createElement("header");
  header.className = "card-result-header";
  const faceTitle = faceCount > 1 ? ` — ${faceSideName(faceIndex)}` : "";
  appendText(header, "h3", "", `${card.name || query}${faceTitle}`);
  appendText(
    header,
    "p",
    "",
    `${card.set_name || card.set?.toUpperCase() || "Unknown set"} · ${card.collector_number || "—"}`,
  );
  if (faceCount === 1) {
    header.append(makePreparedRemoveButton(card, () => article));
  }
  article.append(header);

  const facePanel = document.createElement("div");
  facePanel.className = "face-panel";
  const imageLink = document.createElement("a");
  imageLink.className = "card-image-link";
  imageLink.href = url;
  imageLink.target = "_blank";
  imageLink.rel = "noopener noreferrer";
  imageLink.setAttribute(
    "aria-label",
    `Open prepared image for ${imageName}`,
  );

  const image = document.createElement("img");
  image.className = "card-image";
  const artist = face.artist || card.artist;
  const artistCredit = artist ? `Artist: ${artist}` : "Artist credit unavailable";
  image.src = url;
  image.alt = `Extended and 2× upscaled image of ${imageName}; ${artistCredit}`;
  image.loading = "eager";
  image.decoding = "async";
  image.addEventListener(
    "error",
    () => {
      const fallback = document.createElement("span");
      fallback.className = "image-unavailable";
      fallback.textContent = "Could not preview the generated image. Try downloading it.";
      image.replaceWith(fallback);
    },
    { once: true },
  );
  imageLink.append(image);
  facePanel.append(imageLink);
  article.append(facePanel);

  if (faceCount > 1) {
    const groupFlip = container.parentElement?.querySelector(":scope > .face-flip-button");
    const proxy = document.createElement("button");
    proxy.type = "button";
    proxy.className = "button button-secondary face-flip-button face-flip-button--wide face-flip-proxy";
    proxy.textContent = "↻ Flip card";
    proxy.disabled = groupFlip?.disabled ?? true;
    proxy.addEventListener("click", () => {
      if (groupFlip && !groupFlip.disabled) {
        groupFlip.click();
        proxy.setAttribute("aria-label", groupFlip.getAttribute("aria-label"));
      }
    });
    proxy.setAttribute(
      "aria-label",
      `Show ${faceSideName((faceIndex + 1) % faceCount).toLowerCase()} of ${card.name || "card"}`,
    );
    article.append(proxy);
  }

  const footer = document.createElement("footer");
  footer.className = "card-result-footer";
  appendText(footer, "span", "artist-credit", artistCredit);
  const options = [];
  if (
    card.border_color === "borderless" ||
    card.full_art === true ||
    isExtendedArtCard(card) ||
    isSecretLairCard(card)
  ) {
    options.push(makePreparedOptionToggle(
      "Extend bottom curve",
      "curve",
      curveEnabled,
      imageName,
      (enabled) => reprocessPreparedImage({
        article,
        card,
        query,
        face,
        faceIndex,
        faceCount,
        stampOptions,
        curveMode: enabled ? "on" : "off",
      }),
    ));
  }
  if (supportsSecurityStampRemoval(card, faceIndex)) {
    options.push(makePreparedOptionToggle(
      "Remove security stamp",
      "stamp",
      stampRemoved,
      imageName,
      (enabled) => reprocessPreparedImage({
        article,
        card,
        query,
        face,
        faceIndex,
        faceCount,
        stampOptions,
        stampMode: enabled ? "on" : "off",
      }),
    ));
  }
  footer.append(...options);
  const selectButton = document.createElement("button");
  selectButton.className = "button button-secondary selection-button";
  selectButton.type = "button";
  selectButton.textContent = "Select";
  selectButton.setAttribute("aria-label", `Select ${imageName} for download`);
  selectButton.setAttribute("aria-pressed", "false");
  const applySelection = (selected) => {
    if (selected) {
      selectedOutputs.set(url, fileName);
    } else {
      selectedOutputs.delete(url);
    }
    selectButton.textContent = selected ? "Selected" : "Select";
    selectButton.setAttribute(
      "aria-label",
      selected ? `Remove ${imageName} from selection` : `Select ${imageName} for download`,
    );
    selectButton.setAttribute("aria-pressed", String(selected));
    if (selected) article.dataset.selected = "true";
    else article.removeAttribute("data-selected");
  };
  selectButton.applySelection = applySelection;
  selectButton.addEventListener("click", () => {
    const selected = !selectedOutputs.has(url);
    const group = selectButton.closest(".double-face-card");
    const buttons = group
      ? group.querySelectorAll(".selection-button")
      : [selectButton];
    for (const button of buttons) button.applySelection(selected);
    updateSelectionControls();
  });
  footer.append(selectButton);
  const download = document.createElement("a");
  download.href = url;
  download.download = fileName;
  download.textContent = "Download PNG";
  download.addEventListener("click", (event) => {
    event.preventDefault();
    requestDownloads(
      expandDoubleFaceDownloads([[download.href, download.download]]),
      faceCount > 1 ? `both faces of ${card.name || query}` : fileName,
    );
  });
  footer.append(download);
  article.append(footer);
  appendPreparedItem(container, article, insertBefore);
  updateSelectionControls();
  return article;
}

function appendPreparedItem(container, item, insertBefore = null) {
  if (container !== preparedResults) {
    const group = container.parentElement;
    if (group && !group.isConnected) preparedResults.append(group);
  }
  container.insertBefore(item, insertBefore);
}

function removePreparedArticle(article) {
  const download = article.querySelector("a[download]");
  if (download) {
    const url = download.href;
    URL.revokeObjectURL(url);
    outputUrls.delete(url);
    outputBlobs.delete(url);
    selectedOutputs.delete(url);
  }
  preparedImageKeys.delete(article.dataset.preparedImageKey);
  article.remove();
}

async function reprocessPreparedImage({
  article,
  card,
  query,
  face,
  faceIndex,
  faceCount,
  stampOptions,
  curveMode,
  stampMode,
}) {
  if (activeController || article.isConnected === false) return;

  const previousCurveMode = article.dataset.curveMode || "auto";
  const previousStampMode = article.dataset.stampMode || "auto";
  const nextCurveMode = curveMode ?? previousCurveMode;
  const nextStampMode = stampMode ?? previousStampMode;
  const autoKey = preparedImageKey(
    card,
    face,
    faceIndex,
    stampOptions,
    "auto",
    "auto",
  );
  const preparedKey = preparedImageKey(
    card,
    face,
    faceIndex,
    stampOptions,
    nextCurveMode,
    nextStampMode,
  );
  const imageName = face.name || card.name;
  const wasSelected = article.dataset.selected === "true";

  activeController = new AbortController();
  const { signal } = activeController;
  curveModeOverrides.set(autoKey, nextCurveMode);
  stampModeOverrides.set(autoKey, nextStampMode);
  preparedStatus.textContent = `Updating image options for ${imageName}…`;
  updateSelectionControls();
  updateQueryCount();

  try {
    const imageUrl = face.image_uris?.png || face.image_uris?.large;
    if (!imageUrl) throw new Error("Scryfall did not provide an original image.");
    const { blob, curveEnabled, stampRemoved } = await processImageInBrowser(
      imageUrl,
      card,
      signal,
      stampOptions,
      nextCurveMode,
      nextStampMode,
      faceIndex,
    );
    if (signal.aborted) {
      throw new DOMException("Image processing cancelled.", "AbortError");
    }
    const replacementContainer = document.createDocumentFragment();
    const replacement = appendPreparedImage(
      card,
      query,
      face,
      faceIndex,
      faceCount,
      blob,
      replacementContainer,
      preparedKey,
      {
        stampOptions,
        curveMode: nextCurveMode,
        curveEnabled,
        stampMode: nextStampMode,
        stampRemoved,
      },
    );
    article.replaceWith(replacement);
    removePreparedArticle(article);
    if (wasSelected) {
      replacement.querySelector(".selection-button").applySelection(true);
    }
    preparedStatus.textContent =
      `Updated image options for ${imageName}.`;
  } catch (error) {
    curveModeOverrides.set(autoKey, previousCurveMode);
    stampModeOverrides.set(autoKey, previousStampMode);
    const curveControl = article.querySelector('[data-option="curve"]');
    if (curveControl) {
      const enabled =
        previousCurveMode === "on" ||
        (previousCurveMode === "auto" && article.dataset.curveEnabled === "true");
      curveControl.setAttribute("aria-checked", String(enabled));
    }
    const stampControl = article.querySelector('[data-option="stamp"]');
    if (stampControl) {
      const enabled =
        previousStampMode === "on" ||
        (previousStampMode === "auto" && article.dataset.stampRemoved === "true");
      stampControl.setAttribute("aria-checked", String(enabled));
    }
    if (error.name !== "AbortError") {
      preparedStatus.textContent =
        `Could not update image options for ${imageName}: ${error.message}`;
    } else {
      preparedStatus.textContent = `Cancelled the image options update for ${imageName}.`;
    }
  } finally {
    activeController = null;
    updateSelectionControls();
    updateQueryCount();
  }
}

function makePreparedFaceGroup(card, faceCount, groupKey) {
  const group = document.createElement("div");
  group.className = "double-face-card";
  group.dataset.preparedGroupKey = groupKey;
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", `Prepared faces of ${card.name || "card"}`);

  const faceContainers = Array.from({ length: faceCount }, (_, index) => {
    const faceContainer = document.createElement("div");
    faceContainer.className = "double-face-face";
    faceContainer.hidden = index !== 0;
    group.append(faceContainer);
    return faceContainer;
  });

  const flipButton = makeFaceFlipButton(card, faceCount, (activeIndex) => {
    faceContainers.forEach((faceContainer, index) => {
      faceContainer.hidden = index !== activeIndex;
    });
  });
  flipButton.disabled = true;
  group.append(flipButton);
  group.append(makePreparedRemoveButton(card, () => group));

  return { faceContainers, flipButton };
}

function findPreparedFaceGroup(groupKey) {
  const group = [...preparedResults.children].find(
    (item) => item.dataset.preparedGroupKey === groupKey,
  );
  if (!group) return null;
  return {
    faceContainers: [...group.querySelectorAll(":scope > .double-face-face")],
    flipButton: group.querySelector(":scope > .face-flip-button"),
  };
}

function expandDoubleFaceDownloads(downloads) {
  const expanded = new Map(downloads);
  const links = [...preparedResults.querySelectorAll(".card-result a[download]")];
  for (const [url] of downloads) {
    const group = links.find((link) => link.href === url)?.closest(".double-face-card");
    if (!group) continue;
    for (const link of group.querySelectorAll(".card-result a[download]")) {
      expanded.set(link.href, link.download);
    }
  }
  return [...expanded.entries()];
}

function downloadSelectedImages() {
  const selected = [...selectedOutputs.entries()];
  if (selected.length === 0) return;

  requestDownloads(expandDoubleFaceDownloads(selected), `selected ${selected.length} ${selected.length === 1 ? "item" : "items"}`);
}

function downloadAllImages() {
  const all = expandDoubleFaceDownloads(
    [...preparedResults.querySelectorAll(".card-result a[download]")].map(
      (link) => [link.href, link.download],
    ),
  );
  if (all.length === 0) return;

  requestDownloads(all, `all ${all.length} prepared ${all.length === 1 ? "image" : "images"}`);
}

async function ensureSaveDirectory() {
  if (saveDirectory) return true;
  if (typeof window.showDirectoryPicker !== "function") return false;

  try {
    saveDirectory = await window.showDirectoryPicker({ mode: "readwrite" });
    return true;
  } catch (error) {
    if (error.name !== "AbortError") {
      preparedStatus.textContent = `Could not use that folder: ${error.message}`;
    }
    return false;
  }
}

async function saveToDirectory(url, fileName) {
  const blob = outputBlobs.get(url);
  if (!blob) throw new Error("The prepared image is no longer available.");
  const handle = await saveDirectory.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

async function requestDownloads(downloads, description) {
  if (downloadsInProgress) return;
  downloadsInProgress = true;
  downloadAllButton.disabled = true;
  downloadSelectedButton.disabled = true;

  try {
    if (typeof window.showDirectoryPicker === "function") {
      if (!await ensureSaveDirectory()) return;

      for (const [index, [url, fileName]] of downloads.entries()) {
        preparedStatus.textContent =
          `Saving ${index + 1} of ${downloads.length} to ${saveDirectory.name}…`;
        await saveToDirectory(url, fileName);
      }
      preparedStatus.textContent =
        `Saved ${downloads.length} ${downloads.length === 1 ? "file" : "files"} ` +
        `to ${saveDirectory.name} (${description}).`;
      return;
    }

    const userAgent = navigator.userAgent.toLowerCase();
    const isFirefox = userAgent.includes("firefox");
    const isSafari =
      userAgent.includes("safari") &&
      !userAgent.includes("chrome") &&
      !userAgent.includes("chromium");
    for (const [index, [url, fileName]] of downloads.entries()) {
      preparedStatus.textContent =
        `Downloading ${index + 1} of ${downloads.length} (${description})…`;
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      if (index < downloads.length - 1) await delay(DOWNLOAD_INTERVAL_MS);
    }
    if (isFirefox) {
      preparedStatus.textContent =
        `Requested ${downloads.length} ${downloads.length === 1 ? "download" : "downloads"} ` +
        `for ${description}. Firefox cannot choose a webpage folder automatically: open Settings → General → Downloads and enable “Always ask you where to save files” to choose a destination.`;
    } else if (isSafari) {
      preparedStatus.textContent =
        `Requested ${downloads.length} ${downloads.length === 1 ? "download" : "downloads"} ` +
        `for ${description}. Safari cannot choose a webpage folder automatically: open Safari Settings → General and set “File download location” to “Ask for each download” to choose a destination.`;
    } else {
      preparedStatus.textContent =
        `Requested ${downloads.length} ${downloads.length === 1 ? "download" : "downloads"} ` +
        `for ${description}. Allow multiple downloads if your browser prompts.`;
    }
  } catch (error) {
    preparedStatus.textContent = `Saving failed: ${error.message}`;
  } finally {
    downloadsInProgress = false;
    updateSelectionControls();
  }
}

function appendPreparedError(label, error, container = preparedResults) {
  const item = document.createElement("article");
  item.className = "error-result";
  appendText(item, "strong", "", `Could not prepare: ${label}`);
  appendText(item, "p", "", error.message || String(error));
  appendPreparedItem(container, item);
}

function canvasToBlob(canvas) {
  if (typeof canvas.convertToBlob === "function") {
    return canvas.convertToBlob({ type: "image/png" });
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The browser could not encode the processed image."));
    }, "image/png");
  });
}

function processImageInBrowser(
  imageUrl,
  card,
  signal,
  stampOptions,
  curveMode = "auto",
  stampMode = "auto",
  faceIndex = 0,
) {
  if (typeof Worker !== "function" || typeof OffscreenCanvas !== "function") {
    return extendAndUpscale(imageUrl, card, {
      signal,
      stampOptions,
      curveMode,
      stampMode,
      faceIndex,
    }).then(async (canvas) => ({
      blob: await canvasToBlob(canvas),
      curveEnabled: canvas.curveEnabled,
      stampRemoved: canvas.stampRemoved,
    }));
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./image-worker.js?v=58", import.meta.url), {
      type: "module",
    });
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      finish(
        reject,
        new Error("Image processing timed out. Cancel and retry, or reload the page."),
      );
    }, 180000);
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const onAbort = () =>
      finish(reject, new DOMException("Image processing cancelled.", "AbortError"));

    worker.addEventListener(
      "message",
      (event) => {
        if (event.data.ok) {
          finish(resolve, {
            blob: event.data.blob,
            curveEnabled: event.data.curveEnabled,
            stampRemoved: event.data.stampRemoved,
          });
        } else {
          finish(reject, new Error(event.data.error));
        }
      },
      { once: true },
    );
    worker.addEventListener(
      "error",
      (event) =>
        finish(reject, new Error(event.message || "Image processing worker failed.")),
      { once: true },
    );
    signal.addEventListener("abort", onAbort, { once: true });

    if (signal.aborted) onAbort();
    else {
      worker.postMessage({
        imageUrl,
        card,
        stampOptions,
        curveMode,
        stampMode,
        faceIndex,
      });
    }
  });
}

function yieldToBrowser() {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function prepareAllImages() {
  if (activeController) return;
  const stampOptions = {
    enabled: stampRemovalToggle.checked,
    oval: ovalStampToggle.checked,
    triangle: triangleStampToggle.checked,
  };
  const faceGroups = new Map();
  const jobKeys = new Set();
  let retained = 0;
  const jobs = foundCards.flatMap(({ card, query }) => {
    const faces = cardFaces(card);
    const groupKey = faces.length > 1
      ? preparedFaceGroupKey(card, stampOptions)
      : null;
    const faceGroup = groupKey
      ? findPreparedFaceGroup(groupKey) ||
        makePreparedFaceGroup(card, faces.length, groupKey)
      : null;
    if (faceGroup) faceGroups.set(groupKey, faceGroup);
    return faces.flatMap(({ face }, faceIndex) => {
      const autoKey = preparedImageKey(
        card,
        face,
        faceIndex,
        stampOptions,
        "auto",
        "auto",
      );
      const curveMode = curveModeOverrides.get(autoKey) || "auto";
      const stampMode = stampModeOverrides.get(autoKey) || "auto";
      const preparedKey = preparedImageKey(
        card,
        face,
        faceIndex,
        stampOptions,
        curveMode,
        stampMode,
      );
      if (preparedImageKeys.has(preparedKey) || jobKeys.has(preparedKey)) {
        retained += 1;
        return [];
      }
      jobKeys.add(preparedKey);
      return [{
        card,
        query,
        face,
        faceIndex,
        faceCount: faces.length,
        preparedKey,
        curveMode,
        stampMode,
        container: faceGroup?.faceContainers[faceIndex] || preparedResults,
      }];
    });
  });
  if (jobs.length === 0) {
    if (retained > 0) {
      preparedStatus.textContent =
        `All ${retained} ${retained === 1 ? "image is" : "images are"} already prepared.`;
      preparedSection.hidden = false;
      return;
    }
    setStatus("Search for cards with images before preparing them.", "error");
    return;
  }

  preparedSection.hidden = false;
  activeController = new AbortController();
  const { signal } = activeController;
  cancelButton.hidden = false;
  updateSelectionControls();
  updateQueryCount();

  let completed = 0;
  let failed = 0;
  for (let index = 0; index < jobs.length; index += 1) {
    if (signal.aborted) break;
    const {
      card,
      query,
      face,
      faceIndex,
      faceCount,
      preparedKey,
      curveMode,
      stampMode,
      container,
    } = jobs[index];
    preparedStatus.textContent =
      `Preparing ${index + 1} of ${jobs.length}: ${face.name || card.name}`;
    await yieldToBrowser();

    try {
      const imageUrl = face.image_uris?.png || face.image_uris?.large;
      if (!imageUrl) throw new Error("Scryfall did not provide an original image.");
      const { blob, curveEnabled, stampRemoved } = await processImageInBrowser(
        imageUrl,
        card,
        signal,
        stampOptions,
        curveMode,
        stampMode,
        faceIndex,
      );
      if (signal.aborted) break;
      appendPreparedImage(
        card,
        query,
        face,
        faceIndex,
        faceCount,
        blob,
        container,
        preparedKey,
        {
          stampOptions,
          curveMode,
          curveEnabled,
          stampMode,
          stampRemoved,
        },
      );
      completed += 1;
    } catch (error) {
      if (error.name === "AbortError") break;
      appendPreparedError(
        `${card.name || query}${faceCount > 1 ? ` (${faceSideName(faceIndex).toLowerCase()})` : ""}`,
        error,
        container,
      );
      failed += 1;
    }
  }

  for (const { faceContainers, flipButton } of faceGroups.values()) {
    flipButton.disabled = !faceContainers.every(
      (faceContainer) => faceContainer.childElementCount > 0,
    );
    for (const proxy of flipButton.parentElement.querySelectorAll(".face-flip-proxy")) {
      proxy.disabled = flipButton.disabled;
    }
  }

  activeController = null;
  cancelButton.hidden = true;
  updateSelectionControls();
  updateQueryCount();
  if (signal.aborted) {
    preparedStatus.textContent = `Cancelled. ${completed} prepared, ${failed} failed.`;
  } else if (failed > 0) {
    preparedStatus.textContent = `Finished: ${completed} prepared, ${failed} failed.`;
  } else {
    const retainedMessage = retained > 0 ? ` ${retained} already prepared.` : "";
    preparedStatus.textContent =
      `Finished: ${completed} ${completed === 1 ? "image" : "images"} prepared.` +
      retainedMessage;
  }
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const timeoutId = window.setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const onAbort = () => {
      window.clearTimeout(timeoutId);
      cleanup();
      reject(new DOMException("Search cancelled.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

async function searchCards() {
  if (activeController) return;
  clearRemovalHistory();
  const sanitized = sanitizeSearchText(queryInput.value);
  if (sanitized.type === "deck-list" && sanitized.queries.length === 0) {
    reconcilePreparedResults([]);
    setStatus(
      `No usable deck rows found. Use rows like 1x Card Name (SET) with an optional collector number.${sanitized.skippedLines.length ? ` ${sanitized.skippedLines.length} line(s) were skipped.` : ""}`,
      "error",
    );
    return;
  }

  const queries = sanitized.queries;
  if (queryInput.value !== sanitized.normalizedText) {
    queryInput.value = sanitized.normalizedText;
    saveSearches();
  }
  if (queries.length === 0) {
    reconcilePreparedResults([]);
    setStatus("Enter at least one card name or Scryfall search.", "error");
    return;
  }

  const searchNotes = [];
  if (sanitized.duplicateCopies > 0) {
    searchNotes.push(`Collapsed ${sanitized.duplicateCopies} duplicate deck copies.`);
  }
  if (sanitized.duplicateQueries > 0) {
    searchNotes.push(`Removed ${sanitized.duplicateQueries} duplicate search lines.`);
  }
  if (sanitized.setOnlyCount > 0) {
    searchNotes.push(
      `${sanitized.setOnlyCount} name-and-set row(s) have no collector number; verify the selected printing.`,
    );
  }
  if (sanitized.type === "deck-list" && sanitized.skippedLines.length > 0) {
    searchNotes.push(
      `Skipped ${sanitized.skippedLines.length} unrecognized deck row(s).`,
    );
  }
  const searchNote = searchNotes.length ? ` ${searchNotes.join(" ")}` : "";
  const searchKey = JSON.stringify(queries);
  let cacheWarning = "";
  const isResuming = cachedSearchKey === searchKey;
  const completedQueries = isResuming
    ? new Set(foundCards.map(({ query }) => query))
    : new Set();
  const remainingQueries = queries.filter(
    (query) => !completedQueries.has(query),
  );

  if (isResuming && remainingQueries.length === 0) {
    reconcilePreparedResults(queries);
    const kind = sanitized.skippedLines?.length
      ? "error"
      : sanitized.setOnlyCount
        ? "info"
        : "success";
    const cachedResultsMessage =
      queries.length === 1
        ? "This card is already in the search results."
        : `All ${queries.length} cards are already in the search results.`;
    setStatus(
      `${cachedResultsMessage} No new requests sent.${searchNote}`,
      kind,
    );
    return;
  }

  activeController = new AbortController();
  const { signal } = activeController;
  if (isResuming) {
    results.querySelectorAll(".error-result").forEach((item) => item.remove());
  } else {
    foundCards = [];
    results.replaceChildren();
  }
  if (!isResuming) {
    completedQueries.clear();
  }
  updateQueryCount();
  cancelButton.hidden = false;

  let found = completedQueries.size;
  let failed = 0;
  let duplicateCards = 0;
  let stopReason = null;
  let cacheHits = 0;
  let batchResults = new Map();
  let batchErrors = new Map();
  let batchStopped = false;
  updateSearchProgress(found, queries.length, true);
  setStatus(
    isResuming
      ? `Resuming search: ${found} of ${queries.length} already found…`
      : `Searching 0 of ${queries.length}…`,
  );

  try {
    const batchableQueries = getBatchablePrintingQueries(remainingQueries);
    if (batchableQueries.length > 0) {
      setStatus(`Fetching ${batchableQueries.length} set-specific searches in batches…`);
      try {
        const batch = await fetchScryfallCardsBatch(batchableQueries, signal, {
          onRetry: (retry) => {
            updateSearchProgress(found + failed, queries.length, true);
            setStatus(
              `${describeRetry(retry)} ${found + failed} of ${queries.length} cards completed.`,
            );
          },
          onProgress: ({ completedQueries }) => {
            updateSearchProgress(
              found + failed + completedQueries,
              queries.length,
            );
          },
          onCacheHit: () => {
            cacheHits += 1;
          },
          onCacheError: (error) => {
            if (!cacheWarning) {
              cacheWarning =
                `Persistent card cache unavailable (${error.message}); using Scryfall directly.`;
            }
          },
          beforeFetch: waitForScryfallRequest,
        });
        batchResults = batch.cards;
        batchErrors = batch.errors;

        const unavailableQueries = [];
        for (const [query, error] of batchErrors) {
          if (error instanceof ScryfallFetchError) {
            appendError(query, error);
            unavailableQueries.push(error);
            failed += 1;
          } else if (!cacheWarning) {
            cacheWarning =
              `Scryfall's batch lookup failed (${error.message}); retrying those cards individually.`;
          }
        }
        if (unavailableQueries.length > 0) {
          stopReason = unavailableQueries[0];
          batchStopped = true;
          for (const query of remainingQueries) {
            if (batchResults.has(query) || batchErrors.has(query)) continue;
            appendError(query, stopReason);
            batchErrors.set(query, stopReason);
            failed += 1;
          }
        }
      } catch (error) {
        if (error.name !== "AbortError" && !cacheWarning) {
          cacheWarning =
            `Scryfall's batch lookup failed (${error.message}); retrying individually.`;
        }
      }
    }

    for (let index = 0; index < queries.length; index += 1) {
      if (signal.aborted) break;
      const query = queries[index];
      if (completedQueries.has(query)) continue;
      if (batchStopped && !batchResults.has(query)) continue;
      setStatus(`Searching ${index + 1} of ${queries.length}: ${query}`);

      try {
        const card = batchResults.has(query)
          ? batchResults.get(query)
          : await findCard(query, signal, {
              onCacheHit: () => {
                cacheHits += 1;
              },
              onCacheError: (error) => {
                if (!cacheWarning) {
                  cacheWarning =
                    `Persistent card cache unavailable (${error.message}); using Scryfall directly.`;
                }
              },
              onRetry: (retry) => {
                updateSearchProgress(found + failed, queries.length, true);
                setStatus(
                  `${describeRetry(retry)} ${found + failed} of ${queries.length} cards completed.`,
                );
              },
              beforeFetch: waitForScryfallRequest,
            });
        const duplicateCard = foundCards.some(
          (result) => result.card.id === card.id,
        );
        if (duplicateCard) {
          duplicateCards += 1;
          completedQueries.add(query);
          continue;
        }
        foundCards.push({ card, query });
        completedQueries.add(query);
        results.append(makeCardResult(card, query));
        found += 1;
        updateSearchProgress(found + failed, queries.length);
      } catch (error) {
        if (error.name === "AbortError") break;
        appendError(query, error);
        failed += 1;
        updateSearchProgress(found + failed, queries.length);
        if (error instanceof ScryfallFetchError) {
          stopReason = error;
          break;
        }
      }
    }
  } finally {
    activeController = null;
    cancelButton.hidden = true;
    searchProgress.hidden = true;
    delete searchProgress.dataset.waiting;
    updateQueryCount();
  }

  cachedSearchKey = foundCards.length > 0 ? searchKey : null;
  const finalSearchNote =
    searchNote +
    (duplicateCards
      ? ` Removed ${duplicateCards} duplicate resolved ${duplicateCards === 1 ? "card" : "cards"}; each printing is prepared once.`
      : "") +
    (cacheHits ? ` Used ${cacheHits} cached card result(s).` : "") +
    (cacheWarning ? ` ${cacheWarning}` : "");
  if (stopReason instanceof ScryfallFetchError) {
    setStatus(
      `The browser could not read Scryfall's response after several retries. This may be a network/CORS problem or a rate-limit response whose status was hidden. ${found} found, ${failed} failed. Click Search to resume the remaining cards.${finalSearchNote}`,
      "error",
    );
  } else if (signal.aborted) {
    setStatus(`Search cancelled. ${found} found, ${failed} failed.${finalSearchNote}`);
  } else if (failed > 0) {
    setStatus(`Finished: ${found} found, ${failed} failed.${finalSearchNote}`, "error");
  } else {
    setStatus(
      `Finished: ${found} ${found === 1 ? "card" : "cards"} found.${finalSearchNote}`,
      sanitized.skippedLines?.length ? "error" : sanitized.setOnlyCount ? "info" : "success",
    );
  }
  if (found === 0 && failed === 0) appendEmptyState();
  reconcilePreparedResults(queries);
}

function invalidateSearchResults() {
  clearRemovalHistory();
  foundCards = [];
  cachedSearchKey = null;
  results.replaceChildren();
  appendEmptyState();
  setStatus(
    "Search list changed. Search again to refresh the results and prepared images.",
  );
}

function exportSearches() {
  const text = queryInput.value.trim();
  if (!text) {
    setStatus("There are no searches to export.", "error");
    return;
  }

  const blob = new Blob([`${text}\n`], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "cards.txt";
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

queryInput.addEventListener("input", () => {
  saveSearches();
  invalidateSearchResults();
});
searchButton.addEventListener("click", searchCards);
prepareButton.addEventListener("click", prepareAllImages);
stampRemovalToggle.addEventListener("change", updateQueryCount);
selectAllButton.addEventListener("click", toggleSelectAllOutputs);
downloadAllButton.addEventListener("click", downloadAllImages);
cancelButton.addEventListener("click", () => activeController?.abort());
exportButton.addEventListener("click", exportSearches);
downloadSelectedButton.addEventListener("click", downloadSelectedImages);
importInput.addEventListener("change", async () => {
  const [file] = importInput.files || [];
  if (!file) return;
  try {
    const imported = parseDeckText(await file.text());
    if (imported.type === "deck-list") {
      if (imported.cards.length === 0) {
        throw new Error(
          "No cards with set codes found. Export rows like 1x Card Name (SET); include collector numbers when available to identify exact printings.",
        );
      }
      queryInput.value = imported.cards.map(({ query }) => query).join("\n");
      saveSearches();
      invalidateSearchResults();
      const duplicateMessage = imported.duplicateCopies
        ? ` Collapsed ${imported.duplicateCopies} duplicate ${imported.duplicateCopies === 1 ? "copy" : "copies"}.`
        : "";
      const setOnlyCount = imported.cards.filter(
        ({ hasCollectorNumber }) => !hasCollectorNumber,
      ).length;
      const setOnlyMessage = setOnlyCount
        ? ` ${setOnlyCount} row(s) had no collector number; verify the selected printing in the results.`
        : "";
      const skippedMessage = imported.skippedLines.length
        ? ` Skipped ${imported.skippedLines.length} line(s) without a set code.`
        : "";
      setStatus(
        `Imported ${imported.cards.length} unique ${imported.cards.length === 1 ? "card" : "cards"} from ${file.name}.${duplicateMessage}${setOnlyMessage}${skippedMessage}`,
        imported.skippedLines.length
          ? "error"
          : setOnlyCount
            ? "info"
            : "success",
      );
      return;
    }

    queryInput.value = imported.text;
    saveSearches();
    invalidateSearchResults();
    setStatus(`Imported ${file.name}.`, "success");
  } catch (error) {
    setStatus(`Could not import ${file.name}: ${error.message}`, "error");
  } finally {
    importInput.value = "";
  }
});

document.addEventListener("keydown", (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
  const target = event.target;
  if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]")) {
    return;
  }
  const key = event.key.toLowerCase();
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const isUndo = key === "z" && !event.shiftKey;
  const isRedo = isMac
    ? key === "z" && event.shiftKey && event.metaKey
    : key === "y" && event.ctrlKey && !event.shiftKey;
  if (!isUndo && !isRedo) return;
  const stack = isUndo ? undoStack : redoStack;
  if (stack.length === 0) return;
  event.preventDefault();
  if (isUndo) undoRemoval();
  else redoRemoval();
});

window.addEventListener("beforeunload", () => {
  for (const url of outputUrls) URL.revokeObjectURL(url);
});

loadSearches();
updateSelectionControls();
