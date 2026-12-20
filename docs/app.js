"use strict";

import {
  applyCardMasks,
  planBleed,
  prepareCardImage,
  RESIZE_ONLY,
} from "./image-processing.js?v=71";
import { AI_UPSCALERS, DEFAULT_UPSCALER } from "./ai-upscaler.mjs?v=2";
import { planWorkerCount } from "./parallelism.mjs?v=2";
import { WorkerPool } from "./worker-pool.mjs?v=1";
import { createZip } from "./zip-writer.mjs?v=1";
import {
  DEFAULT_OUTPUT_DPI,
  MPC_MINIMUM_DPI,
  OUTPUT_DPI_OPTIONS,
  outputSize,
} from "./print-geometry.mjs?v=4";
import {
  isSecretLairCard,
  isExtendedArtCard,
  supportsSecurityStampRemoval,
} from "./security-stamp.mjs?v=10";
import {
  preparedFaceGroupKey,
  preparedImageKey,
} from "./prepared-image-key.mjs?v=5";
import {
  makePrintingQuery,
  parseDeckText,
  sanitizeSearchText,
} from "./deck-import.mjs?v=10";
import {
  fetchNameSuggestions,
  fetchScryfallCard,
  fetchScryfallCardsBatch,
  fetchScryfallPrintings,
  getBatchablePrintingQueries,
  ScryfallFetchError,
} from "./scryfall-client.mjs?v=15";
import {
  cleanerPrintingCandidates,
  isUnusableImage,
  measuredQuality,
  scanQuality,
} from "./image-quality.mjs?v=9";
import {
  CUSTOM_IMAGE_TYPES,
  cardNameFromFile,
  customImageDpi,
  customImageNotes,
  customImageProblem,
  guessBleedIncluded,
  hasCustomImage,
  isImageFile,
  makeCustomCard,
  pipelineCard,
  withCustomFace,
} from "./custom-art.mjs?v=1";
import {
  buildPdf,
  CUT_GUIDE_STYLES,
  DEFAULT_HOME_BLEED_MM,
  HOME_BLEED_OPTIONS_MM,
  homePrintCrop,
  lightUnderMarks,
  PAPER_SIZES,
} from "./home-print-pdf.mjs?v=4";
import { analyzeScan, grainScore, rateScan } from "./scan-analysis.mjs?v=5";

const STORAGE_KEY = "mpc-scryfall-library-searches-v1";
const OUTPUT_SETTINGS_KEY = "mpc-scryfall-output-settings-v1";
const WORKER_IDLE_TIMEOUT_MS = 300000;
// A scan still downloading after this long is reported as slow.
const SLOW_DOWNLOAD_MS = 15000;
const RATE_LIMIT_DELAY_MS = 750;
// How long a ZIP's object URL stays valid after its download starts.
const ZIP_URL_LIFETIME_MS = 60000;

const queryInput = document.querySelector("#card-queries");
const queryCount = document.querySelector("#query-count");
const searchButton = document.querySelector("#search-button");
const SAMPLE_DECK = [
  "Sol Ring",
  "Lightning Bolt",
  "Counterspell",
  "Llanowar Elves",
  "Swords to Plowshares",
  "Arcane Signet",
].join("\n");
const prepareButton = document.querySelector("#prepare-button");
const prepareSummary = document.querySelector("#prepare-summary");
const sortSelect = document.querySelector("#card-sort");
const COPIES_KEY = "mpc-card-copies-v1";
const HOME_PRINT_KEY = "mpc-home-print-v1";
const MAX_COPIES = 99;
// Home printers gain nothing beyond this, and the PDF stays a sensible size.
const PDF_MAX_DPI = 600;
const PDF_JPEG_QUALITY = 0.93;
const SORT_KEY = "mpc-card-sort-v1";
const PREPARE_PACE_KEY = "mpc-prepare-pace-v1";
const stampRemovalToggle = document.querySelector("#remove-security-stamps");
const stampTypeOptions = document.querySelector("#stamp-types");
const ovalStampToggle = document.querySelector("#remove-oval-stamp");
const triangleStampToggle = document.querySelector("#remove-triangle-stamp");
const copyrightRemovalToggle = document.querySelector("#remove-copyright");
const cancelButton = document.querySelector("#cancel-button");
const upscalerSelect = document.querySelector("#upscaler-select");
const outputDpiSelect = document.querySelector("#output-dpi-select");
const importInput = document.querySelector("#import-file");
const exportButton = document.querySelector("#export-button");
const customArtInput = document.querySelector("#custom-art-file");
const customArtButton = document.querySelector("#custom-art-button");
const pdfPaperSelect = document.querySelector("#pdf-paper");
const pdfBleedSelect = document.querySelector("#pdf-bleed");
const pdfGuidesSelect = document.querySelector("#pdf-guides");
const pdfButton = document.querySelector("#pdf-button");
const pdfSummary = document.querySelector("#pdf-summary");
const results = document.querySelector("#results");
const status = document.querySelector("#status");
const searchProgress = document.querySelector("#search-progress");
const preparedSection = document.querySelector("#prepared-section");
const preparedStatus = document.querySelector("#prepared-status");
const prepareProgress = document.querySelector("#prepare-progress");
const prepareProgressMeta = document.querySelector("#prepare-progress-meta");
const searchProgressMeta = document.querySelector("#search-progress-meta");
const preparedResults = document.querySelector("#prepared-results");
const selectionCount = document.querySelector("#selection-count");
const selectAllButton = document.querySelector("#select-all-button");
const downloadAllButton = document.querySelector("#download-all-button");
const downloadSelectedButton = document.querySelector("#download-selected-button");

let activeController = null;
let foundCards = [];
let downloadsInProgress = false;
let cachedSearchKey = null;
let nextScryfallRequestAt = 0;
const outputUrls = new Set();
const outputBlobs = new Map();
// Unmasked upscaled image of each prepared face, keyed by baseImageKey(), so
// the curve and stamp options can be redrawn without upscaling again.
const baseImages = new Map();
const selectedOutputs = new Map();
const preparedImageKeys = new Set();
const curveModeOverrides = new Map();
const stampModeOverrides = new Map();
const copyrightModeOverrides = new Map();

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
  updatePdfSummary();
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
  copyrightRemovalToggle.disabled = activeController !== null;
  upscalerSelect.disabled = activeController !== null;
  outputDpiSelect.disabled = activeController !== null;
  stampTypeOptions.disabled =
    !stampRemovalToggle.checked || activeController !== null;
  exportButton.disabled = count === 0 || activeController !== null;
  queryInput.disabled = activeController !== null;
  importInput.disabled = activeController !== null;
  customArtButton.disabled = activeController !== null;
  for (const control of results.querySelectorAll(".custom-art-control")) {
    control.disabled = activeController !== null;
  }
  for (const input of preparedResults.querySelectorAll(".copies-input")) {
    input.disabled = activeController !== null;
  }
  results.classList.toggle("is-busy", activeController !== null);
  for (const select of results.querySelectorAll(".printing-select")) {
    select.disabled = activeController !== null;
  }
  for (const button of document.querySelectorAll(".card-remove-button")) {
    button.disabled = activeController !== null;
  }
  for (const button of results.querySelectorAll(".scan-upgrade")) {
    button.disabled = activeController !== null;
  }
  for (const button of results.querySelectorAll(".error-result button")) {
    button.disabled = activeController !== null;
  }
  updatePrepareSummary();
}

function paceKey({ upscaler, dpi }) {
  return `${upscaler}|${dpi}`;
}

function readPrepareCost(output) {
  try {
    const pace = JSON.parse(localStorage.getItem(PREPARE_PACE_KEY) || "{}");
    return Number(pace[paceKey(output)]) || null;
  } catch {
    return null;
  }
}

// Remembers how long a batch took per face with these settings on this
// device, so the next summary can estimate the time before starting.
function savePrepareCost(output, msPerFace) {
  if (!(msPerFace > 0)) return;
  try {
    const pace = JSON.parse(localStorage.getItem(PREPARE_PACE_KEY) || "{}");
    pace[paceKey(output)] = Math.round(msPerFace);
    localStorage.setItem(PREPARE_PACE_KEY, JSON.stringify(pace));
  } catch {
    // The estimate is a nicety; without storage it is just not shown.
  }
}

// One line above "Prepare print files": what was found, what was not, and
// roughly how long preparing will take with the chosen settings.
function updatePrepareSummary() {
  if (!prepareSummary) return;
  const searches = getQueries().length;
  const notFound = results.querySelectorAll(".error-result").length;
  if (foundCards.length === 0) {
    prepareSummary.textContent = searches === 0
      ? "Add cards to your list to get started."
      : notFound
        ? `${notFound} not found. Fix or remove them in the results below.`
        : `${searches} ${searches === 1 ? "search" : "searches"} ready. Search to see what's found.`;
    return;
  }
  const faces = foundCards.reduce((sum, { card }) => sum + cardFaces(card).length, 0);
  const parts = [
    `${foundCards.length} ${foundCards.length === 1 ? "card" : "cards"}`,
  ];
  if (faces !== foundCards.length) parts.push(`${faces} print files`);
  if (notFound) parts.push(`${notFound} not found`);
  const weakScans = foundCards.filter(({ card }) => isWeakScan(card)).length;
  if (weakScans) parts.push(`${weakScans} grainy ${weakScans === 1 ? "scan" : "scans"}`);
  const msPerFace = readPrepareCost(getOutputOptions());
  if (msPerFace) {
    const total = msPerFace * faces;
    parts.push(total < 60000 ? "under a minute to prepare" : `about ${formatDuration(total)} to prepare`);
  }
  prepareSummary.textContent = parts.join(" · ");
}

function setStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}

// Estimates time left from the pace so far. Silent until there is enough
// history for the guess to mean something.
function makeProgressClock(initialDone = 0) {
  return { startedAt: performance.now(), initialDone };
}

function estimateRemaining(clock, done, total) {
  const progressed = done - clock.initialDone;
  const elapsed = performance.now() - clock.startedAt;
  if (progressed <= 0 || elapsed < 3000 || done >= total) return "";
  const remaining = (elapsed / progressed) * (total - done);
  return remaining < 5000 ? "a few seconds left" : `about ${formatDuration(remaining)} left`;
}

// A count, a percentage and any extra details under a progress bar.
function renderProgressMeta(meta, { done, total, unit, details = [] }) {
  const percent = total > 0 ? Math.floor((Math.min(done, total) / total) * 100) : 0;
  meta.hidden = false;
  meta.replaceChildren();
  const count = document.createElement("strong");
  count.textContent = `${Math.floor(done)} of ${total} ${unit}`;
  meta.append(count, ` · ${percent}%`);
  for (const detail of details.filter(Boolean)) meta.append(` · ${detail}`);
}

const searchMeter = {
  clock: null,
  found: 0,
  failed: 0,
  countdownTimer: null,
};

function stopSearchCountdown() {
  clearInterval(searchMeter.countdownTimer);
  searchMeter.countdownTimer = null;
}

function updateSearchProgress(completed, total, waiting = false) {
  if (!activeController || total <= 0) {
    stopSearchCountdown();
    searchProgress.hidden = true;
    searchProgressMeta.hidden = true;
    delete searchProgress.dataset.waiting;
    return;
  }

  searchProgress.hidden = false;
  searchProgress.max = total;
  searchMeter.clock ??= makeProgressClock(completed);
  const details = [
    `${searchMeter.found} found`,
    searchMeter.failed ? `${searchMeter.failed} failed` : "",
  ];
  if (waiting) {
    // Keeps the bar's position, striped, instead of an indeterminate bar
    // that hides how far the search got.
    searchProgress.value = Math.min(completed, total);
    searchProgress.dataset.waiting = "true";
    details.push("paused");
  } else {
    stopSearchCountdown();
    searchProgress.value = Math.min(completed, total);
    delete searchProgress.dataset.waiting;
    details.push(estimateRemaining(searchMeter.clock, completed, total));
  }
  renderProgressMeta(searchProgressMeta, { done: completed, total, unit: "cards", details });
}

// Counts down a retry wait in the status line, once a second.
function showSearchRetry(retry, completed, total) {
  stopSearchCountdown();
  updateSearchProgress(completed, total, true);
  const endsAt = Date.now() + retry.delayMs;
  const render = () => {
    const delayMs = Math.max(0, endsAt - Date.now());
    setStatus(describeRetry({ ...retry, delayMs }), "warning");
    if (delayMs <= 0) stopSearchCountdown();
  };
  render();
  searchMeter.countdownTimer = setInterval(render, 1000);
}

function describeRetry({ reason, retryNumber, maxRetries, delayMs }) {
  const delaySeconds = Math.ceil(delayMs / 1000);
  if (reason === "rate-limit") {
    return delaySeconds > 0
      ? `Scryfall asked us to slow down. Resuming in ${delaySeconds}s…`
      : "Resuming…";
  }
  const attempt = `attempt ${retryNumber + 1} of ${maxRetries + 1}`;
  return delaySeconds > 0
    ? `Couldn't reach Scryfall. Retrying in ${delaySeconds}s (${attempt}). ` +
        "Scryfall may be down or busy, or your connection may have dropped."
    : `Retrying Scryfall (${attempt})…`;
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

function getOutputOptions() {
  const dpi = Number(outputDpiSelect.value);
  return {
    upscaler: upscalerSelect.value,
    dpi: OUTPUT_DPI_OPTIONS.includes(dpi) ? dpi : DEFAULT_OUTPUT_DPI,
  };
}

function saveOutputSettings() {
  try {
    localStorage.setItem(OUTPUT_SETTINGS_KEY, JSON.stringify(getOutputOptions()));
  } catch {
    // Settings still apply to this visit when storage is unavailable.
  }
}

function loadOutputSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(OUTPUT_SETTINGS_KEY) || "{}") || {};
  } catch {
    saved = {};
  }
  const upscaler =
    saved.upscaler === RESIZE_ONLY || AI_UPSCALERS[saved.upscaler]
      ? saved.upscaler
      : DEFAULT_UPSCALER;
  const dpi = OUTPUT_DPI_OPTIONS.includes(saved.dpi) ? saved.dpi : DEFAULT_OUTPUT_DPI;
  upscalerSelect.value = upscaler;
  outputDpiSelect.value = String(dpi);
}

function describeOutput({ upscaler, dpi, backend, aiSkipped }) {
  const { width, height } = outputSize(dpi);
  const method = aiSkipped
    ? "Your image, resized (detailed enough without AI)"
    : upscaler === RESIZE_ONLY
    ? "Standard resize (no AI)"
    // At MPC's minimum the output is Scryfall's own resolution, so the AI pass
    // sharpens the card without enlarging it.
    : `${dpi > MPC_MINIMUM_DPI ? "AI upscaled" : "AI enhanced"} · ` +
      `${AI_UPSCALERS[upscaler]?.label || upscaler}` +
      (backend === "webgpu" ? " · GPU" : backend === "wasm" ? " · CPU" : "");
  return `${method} · ${dpi} DPI · ${width} × ${height} px`;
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

// The line under a card's name.
function cardSubtitle(card) {
  if (card.custom) return card.set_name;
  const printing = `${card.set_name || card.set?.toUpperCase() || "Unknown set"} · ${card.collector_number || "—"}`;
  return hasCustomImage(card) ? `${printing} · your art` : printing;
}

function formatPrinting(card) {
  const setCode = card.set?.toUpperCase() || "Unknown set";
  const collectorNumber = card.collector_number || "—";
  const releaseYear = card.released_at?.slice(0, 4);
  const language = card.lang?.toUpperCase() || "Unknown language";
  const finishes = card.finishes?.length
    ? ` · ${card.finishes.join("/")}`
    : "";
  const analysis = scanAnalyses.get(card.id);
  const quality = isUnusableImage(card)
    ? ` · ⚠ ${scanQuality(card).label.toLowerCase()}`
    : analysis
      ? ` · ${measuredQuality(card, rateScan(analysis), analysis).label.toLowerCase()}`
      : "";
  return `${card.set_name || setCode} (${setCode}) · #${collectorNumber}` +
    `${releaseYear ? ` · ${releaseYear}` : ""} · ${language}${finishes}${quality}`;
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
  foundCards[resultIndex] = { ...foundCards[resultIndex], card, query: newQuery };
  saveCopies(newQuery, foundCards[resultIndex].copies);
  saveSearches();
  cachedSearchKey = JSON.stringify(getQueries());
  removePreparedPrinting(article.dataset.cardId);
  article.replaceWith(makeCardResult(card, newQuery));
  updatePrepareSummary();
  sortResults();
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
  pruneBaseImages();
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
    `Removed ${entry.card.name || entry.query} from your cards.`,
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
    `Removed ${card.name || query} from your cards.`,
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

  const select = document.createElement("select");
  select.className = "printing-select";
  select.setAttribute("aria-label", `Choose printing for ${card.name || query}`);
  const currentOption = document.createElement("option");
  currentOption.value = card.id;
  currentOption.textContent = formatPrinting(card);
  select.append(currentOption);
  control.append(select);

  // Empty until the printings list is opened; hidden by CSS while empty.
  const message = appendText(control, "span", "printing-status", "");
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

  // A grainy scan gets a button that checks other printings' images and
  // switches to the cleanest one, if any is cleaner.
  const upgrade = appendText(control, "button", "button button-secondary button-sm scan-upgrade", "Find a cleaner printing");
  upgrade.type = "button";
  upgrade.hidden = !isWeakScan(card);
  upgrade.disabled = activeController !== null;
  upgrade.addEventListener("click", async () => {
    if (activeController) return;
    upgrade.disabled = true;
    await loadPrintings();
    if (!printings) {
      upgrade.disabled = false;
      return;
    }
    const candidates = cleanerPrintingCandidates(card, printings);
    let best = null;
    let bestScore = scanAnalyses.has(card.id) ? grainScore(scanAnalyses.get(card.id)) : Infinity;
    for (const [index, candidate] of candidates.entries()) {
      message.textContent = `Checking printing ${index + 1} of ${candidates.length} for a cleaner scan…`;
      try {
        const analysis = await analyzeCardCached(candidate);
        const score = grainScore(analysis);
        // Only a clear improvement is worth changing the printing for.
        if (score < bestScore * 0.8) {
          best = candidate;
          bestScore = score;
        }
      } catch {
        // An image that cannot be read is simply not a candidate.
      }
      if (!article.isConnected) return;
    }
    if (!best) {
      upgrade.remove();
      message.textContent = candidates.length
        ? `None of the ${candidates.length} other printings checked has a cleaner scan.`
        : "This card has no other printing on Scryfall.";
      return;
    }
    message.textContent = "";
    select.value = best.id;
    applyPrintingSelection(best, query, article, select);
  });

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

// ---------- Sorting the card grid ----------
// Reorders the cards on the page only; the search list, and so the order of
// the print files, stays as written.

const COLOR_ORDER = ["W", "U", "B", "R", "G"];

function cardColors(card) {
  return card.colors || card.card_faces?.[0]?.colors || [];
}

// Mono-coloured in WUBRG order, then multicoloured, colourless, and lands.
function colorRank(card) {
  const typeLine = card.type_line || card.card_faces?.[0]?.type_line || "";
  if (/\bLand\b/.test(typeLine)) return 8;
  const colors = cardColors(card);
  if (colors.length === 0) return 7;
  if (colors.length > 1) return 5 + colors.length / 10;
  return COLOR_ORDER.indexOf(colors[0]);
}

const GRAIN_TIER = { grainy: 2, light: 1, clean: 0 };

function grainRank(card) {
  if (isUnusableImage(card)) return 100;
  const analysis = scanAnalyses.get(card.id);
  if (!analysis) return -1;
  // Tiers are 10 apart, more than any grain score, so a rating always
  // outranks the score inside it.
  return GRAIN_TIER[rateScan(analysis).rating] * 10 + Math.min(9.9, grainScore(analysis));
}

const byName = (a, b) => (a.card.name || "").localeCompare(b.card.name || "");

const SORTS = {
  list: (a, b) => a.index - b.index,
  name: (a, b) => byName(a, b) || a.index - b.index,
  color: (a, b) => colorRank(a.card) - colorRank(b.card) || byName(a, b),
  mana: (a, b) => (a.card.cmc ?? 0) - (b.card.cmc ?? 0) || byName(a, b),
  // Worst first, by rating (unusable image, grainy, light grain, clean),
  // then by grain within a rating; cards not yet checked go last.
  grain: (a, b) => grainRank(b.card) - grainRank(a.card) || byName(a, b),
};

let sortFrame = 0;

function sortResults() {
  const compare = SORTS[sortSelect.value] || SORTS.list;
  const listIndex = new Map(foundCards.map(({ card }, index) => [card.id, index]));
  const articles = [...results.children].filter((item) => item.matches(".card-result"));
  const entries = articles
    .map((article) => {
      const index = listIndex.get(article.dataset.cardId);
      return index === undefined ? null : { article, card: foundCards[index].card, index };
    })
    .filter(Boolean)
    .sort(compare);
  // Only moves cards that are out of place, so focus and hover survive.
  let previous = null;
  for (const { article } of entries) {
    const expected = previous ? previous.nextElementSibling : results.querySelector(".card-result");
    if (article !== expected) {
      if (previous) previous.after(article);
      else results.prepend(article);
    }
    previous = article;
  }
}

function scheduleResultSort() {
  if (sortFrame) return;
  sortFrame = requestAnimationFrame(() => {
    sortFrame = 0;
    sortResults();
  });
}

try {
  const savedSort = localStorage.getItem(SORT_KEY);
  if (savedSort && SORTS[savedSort]) sortSelect.value = savedSort;
} catch {
  // The default order applies.
}
sortSelect.addEventListener("change", () => {
  try {
    localStorage.setItem(SORT_KEY, sortSelect.value);
  } catch {
    // The choice still applies for this visit.
  }
  sortResults();
});

// ---------- Scan quality ----------

const SCAN_ANALYSIS_KEY = "mpc-scan-grain-v3";
const MAX_STORED_SCAN_ANALYSES = 2000;
// card id -> { borderGrain, centreGrain } for the card's grainiest face.
const scanAnalyses = new Map(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(SCAN_ANALYSIS_KEY) || "[]");
    } catch {
      return [];
    }
  })(),
);
let scanCheckQueue = Promise.resolve();

function storeScanAnalysis(cardId, analysis) {
  scanAnalyses.delete(cardId);
  scanAnalyses.set(cardId, analysis);
  while (scanAnalyses.size > MAX_STORED_SCAN_ANALYSES) {
    scanAnalyses.delete(scanAnalyses.keys().next().value);
  }
  try {
    localStorage.setItem(SCAN_ANALYSIS_KEY, JSON.stringify([...scanAnalyses]));
  } catch {
    // Results still apply for this visit.
  }
}

// Grainy once checked; a placeholder or missing image is always a problem.
function isWeakScan(card) {
  if (isUnusableImage(card)) return true;
  const analysis = scanAnalyses.get(card.id);
  return analysis ? rateScan(analysis).rating === "grainy" : false;
}

const scanQualities = new WeakMap();

function showScanQuality(badge, quality) {
  badge.className = `scan-badge scan-badge--${quality.level}`;
  badge.textContent = quality.label;
  badge.hidden = Boolean(quality.quiet);
  if (badge.hidden && scanTip.anchor === badge) hideScanTip();
  badge.tabIndex = 0;
  badge.setAttribute("aria-label", `${quality.label}: ${quality.hint}`);
  scanQualities.set(badge, quality);
  if (scanTip.anchor === badge) renderScanTip(badge);
}

// ---------- Scan badge popover ----------
// One shared popover, opened at once on hover, keyboard focus or tap, and
// placed on the page rather than inside the card so the card does not clip
// it. It flips above the badge when there is no room below.

const scanTip = {
  element: null,
  anchor: null,
  hideTimer: null,
};

function scanTipElement() {
  if (!scanTip.element) {
    scanTip.element = document.createElement("div");
    scanTip.element.id = "scan-tip";
    scanTip.element.className = "scan-tip";
    scanTip.element.setAttribute("role", "tooltip");
    scanTip.element.hidden = true;
    scanTip.element.addEventListener("pointerenter", () => clearTimeout(scanTip.hideTimer));
    scanTip.element.addEventListener("pointerleave", () => hideScanTip(120));
    document.body.append(scanTip.element);
  }
  return scanTip.element;
}

function renderScanTip(badge) {
  const quality = scanQualities.get(badge);
  const tip = scanTipElement();
  tip.replaceChildren();
  if (!quality) return;
  tip.dataset.level = quality.level;
  const title = appendText(tip, "strong", "scan-tip-title", quality.label);
  title.dataset.level = quality.level;
  appendText(tip, "p", "scan-tip-text", quality.summary || quality.hint);
  for (const stat of quality.stats || []) {
    const row = document.createElement("div");
    row.className = "scan-tip-stat";
    if (!stat.counts) row.dataset.ignored = "true";
    const head = document.createElement("div");
    head.className = "scan-tip-stat-head";
    appendText(head, "span", "", stat.name);
    const over = stat.counts && stat.value >= stat.limit;
    appendText(head, "span", over ? "scan-tip-value is-over" : "scan-tip-value", stat.value.toFixed(1));
    row.append(head);
    // The bar runs to twice the limit; the tick marks the limit.
    const bar = document.createElement("div");
    bar.className = "scan-tip-bar";
    const fill = document.createElement("span");
    fill.className = over ? "scan-tip-fill is-over" : "scan-tip-fill";
    fill.style.width = `${Math.min(100, (stat.value / (stat.limit * 2)) * 100)}%`;
    const tick = document.createElement("span");
    tick.className = "scan-tip-tick";
    bar.append(fill, tick);
    row.append(bar);
    appendText(row, "span", "scan-tip-note", stat.note);
    tip.append(row);
  }
  if (quality.bleed) appendText(tip, "p", "scan-tip-bleed", quality.bleed);
  if (quality.stats) appendText(tip, "p", "scan-tip-scale", "Lower is cleaner; the tick marks where a scan counts as grainy.");
}

function placeScanTip(badge) {
  const tip = scanTipElement();
  const margin = 8;
  const box = badge.getBoundingClientRect();
  tip.style.left = "0px";
  tip.style.top = "0px";
  const { width, height } = tip.getBoundingClientRect();
  const left = Math.min(
    Math.max(margin, box.left + box.width / 2 - width / 2),
    window.innerWidth - width - margin,
  );
  const below = box.bottom + margin;
  const above = box.top - margin - height;
  const placeAbove = below + height > window.innerHeight - margin && above >= margin;
  tip.dataset.side = placeAbove ? "above" : "below";
  tip.style.left = `${left}px`;
  tip.style.top = `${placeAbove ? above : below}px`;
}

function showScanTip(badge) {
  if (!scanQualities.has(badge)) return;
  clearTimeout(scanTip.hideTimer);
  if (scanTip.anchor && scanTip.anchor !== badge) scanTip.anchor.removeAttribute("aria-describedby");
  scanTip.anchor = badge;
  renderScanTip(badge);
  const tip = scanTipElement();
  tip.hidden = false;
  badge.setAttribute("aria-describedby", tip.id);
  placeScanTip(badge);
}

function hideScanTip(delay = 0) {
  clearTimeout(scanTip.hideTimer);
  scanTip.hideTimer = setTimeout(() => {
    if (scanTip.element) scanTip.element.hidden = true;
    scanTip.anchor?.removeAttribute("aria-describedby");
    scanTip.anchor = null;
  }, delay);
}

document.addEventListener("pointerover", (event) => {
  const badge = event.target.closest?.(".scan-badge");
  if (badge && event.pointerType !== "touch") showScanTip(badge);
});
document.addEventListener("pointerout", (event) => {
  const badge = event.target.closest?.(".scan-badge");
  // A short grace period lets the pointer move onto the popover.
  if (badge && !badge.contains(event.relatedTarget)) hideScanTip(120);
});
document.addEventListener("focusin", (event) => {
  const badge = event.target.closest?.(".scan-badge");
  if (badge) showScanTip(badge);
});
document.addEventListener("focusout", (event) => {
  if (event.target.closest?.(".scan-badge")) hideScanTip(120);
});
// Tap or click toggles it, for touch screens.
document.addEventListener("click", (event) => {
  const badge = event.target.closest?.(".scan-badge");
  if (badge) {
    if (scanTip.anchor === badge && !scanTip.element.hidden) hideScanTip();
    else showScanTip(badge);
  } else if (scanTip.anchor && !event.target.closest?.(".scan-tip")) {
    hideScanTip();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && scanTip.anchor) hideScanTip();
});
// Scrolling moves the badge away; the popover goes with it rather than float.
window.addEventListener("scroll", () => {
  if (scanTip.anchor) hideScanTip();
}, { passive: true });
window.addEventListener("resize", () => {
  if (scanTip.anchor) hideScanTip();
});

async function analyzeCard(card) {
  // Every face is checked; the grainiest decides.
  let result = null;
  for (const { face } of cardFaces(card)) {
    const url = face.image_uris?.png;
    if (!url) continue;
    const response = await fetch(url, { mode: "cors" });
    if (!response.ok) throw new Error(`image request failed (${response.status})`);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    // Edge grain only matters where the bleed will be a flat fill.
    const bleed = planBleed(card, pixels);
    const flatEdges = !bleed.mirrored ? "all" : bleed.curveDetected ? "bottom" : "none";
    const analysis = analyzeScan(pixels, { flatEdges });
    result = result
      ? {
          borderGrain: Math.max(result.borderGrain, analysis.borderGrain),
          edgeGrain: Math.max(result.edgeGrain, analysis.edgeGrain),
          centreGrain: Math.max(result.centreGrain, analysis.centreGrain),
          flatEdges: result.flatEdges === "all" || analysis.flatEdges === "all"
            ? "all"
            : result.flatEdges === "bottom" || analysis.flatEdges === "bottom" ? "bottom" : "none",
        }
      : analysis;
  }
  if (!result) throw new Error("no image to check");
  return result;
}

async function analyzeCardCached(card) {
  if (scanAnalyses.has(card.id)) return scanAnalyses.get(card.id);
  const analysis = await analyzeCard(card);
  storeScanAnalysis(card.id, analysis);
  return analysis;
}

// Checks a card's image in the background, one card at a time so a long
// list does not hold up the page, then updates its badge and switch button.
function checkScanQuality(card, article, badge) {
  // Grain ratings are about Scryfall's scans; uploads get their own notes.
  if (isUnusableImage(card) || hasCustomImage(card)) return;
  // The card may not be on the page yet (it is built before being
  // inserted), so a cached result is applied to it directly.
  const apply = (analysis) => {
    showScanQuality(badge, measuredQuality(card, rateScan(analysis), analysis));
    const upgrade = article.querySelector(".scan-upgrade");
    if (upgrade) upgrade.hidden = !isWeakScan(card);
    if (badge.isConnected) {
      updatePrepareSummary();
      if (sortSelect.value === "grain") scheduleResultSort();
    }
  };
  if (scanAnalyses.has(card.id)) {
    apply(scanAnalyses.get(card.id));
    return;
  }
  if (typeof OffscreenCanvas !== "function") return;
  showScanQuality(badge, {
    quiet: true,
    level: "pending",
    label: "Checking scan…",
    hint: "Checking this scan's grain and texture.",
  });
  scanCheckQueue = scanCheckQueue.then(async () => {
    if (!badge.isConnected) return;
    try {
      const analysis = await analyzeCardCached(card);
      if (badge.isConnected) apply(analysis);
    } catch {
      showScanQuality(badge, scanQuality(card));
    }
  });
}

// ---------- Custom art ----------

// Scryfall card id -> the same card with the user's picture, so searching
// again keeps the replacement. Lasts for this visit, like the uploads.
const artOverrides = new Map();

async function readCustomImage(file) {
  if (!isImageFile(file)) throw new Error("it is not an image");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("this browser can't open it; save it as PNG or JPG");
  }
  const { width, height } = bitmap;
  bitmap.close();
  const problem = customImageProblem(width, height);
  if (problem) throw new Error(problem);
  return {
    url: URL.createObjectURL(file),
    width,
    height,
    bleedIncluded: guessBleedIncluded(width, height),
  };
}

// Adds each file as a card of its own, named after the file.
async function addCustomCards(files) {
  if (activeController) return;
  const failures = [];
  let added = 0;
  setStatus(`Adding ${files.length} ${files.length === 1 ? "image" : "images"}…`);
  for (const file of files) {
    try {
      const image = await readCustomImage(file);
      const card = makeCustomCard(crypto.randomUUID(), cardNameFromFile(file.name), image);
      foundCards.push({ card, query: card.id, copies: 1 });
      results.querySelector(".empty-state")?.remove();
      results.append(makeCardResult(card, card.id));
      added += 1;
    } catch (error) {
      failures.push(`${file.name}: ${error.message}.`);
    }
  }
  sortResults();
  updateQueryCount();
  const message = `Added ${added} of your own ${added === 1 ? "card" : "cards"}.`;
  if (failures.length === 0) {
    setStatus(`${message} Check the bleed setting on each, then prepare print files.`, "success");
  } else {
    setStatus(`${added ? `${message} ` : ""}Could not use ${failures.join(" ")}`, "error");
  }
}

// Shows `card` in place of another version of the same search result. The
// prepared image of the old version no longer matches, so it goes.
function swapCardResult(oldCard, card) {
  const entry = foundCards.find((result) => result.card.id === oldCard.id);
  const article = results.querySelector(`.card-result[data-card-id="${CSS.escape(oldCard.id)}"]`);
  if (!entry || !article) return;
  entry.card = card;
  if (card.original) artOverrides.set(card.original.id, card);
  else if (oldCard.original) artOverrides.delete(oldCard.original.id);
  removePreparedPrinting(oldCard.id);
  article.replaceWith(makeCardResult(card, entry.query));
  updateQueryCount();
  sortResults();
}

// Bleed choice and warnings under an uploaded picture.
function makeCustomImageControls(card, faceIndex) {
  const face = cardFaces(card)[faceIndex].face;
  const image = face.custom_image;
  const box = document.createElement("div");
  box.className = "custom-image";
  appendText(
    box,
    "p",
    "custom-image-size",
    `${image.width} × ${image.height} px · ${customImageDpi(image)} DPI`,
  );
  for (const note of customImageNotes(image)) appendText(box, "p", "custom-image-warning", note);
  const select = document.createElement("select");
  select.className = "printing-select custom-art-control";
  select.setAttribute("aria-label", `Bleed in your image for ${face.name || card.name}`);
  for (const [value, label] of [
    ["add", "Card only: add bleed"],
    ["included", "Bleed already included"],
  ]) {
    const option = appendText(select, "option", "", label);
    option.value = value;
  }
  select.value = image.bleedIncluded ? "included" : "add";
  select.disabled = activeController !== null;
  select.addEventListener("change", () => {
    if (activeController) return;
    const updated = { ...image, bleedIncluded: select.value === "included" };
    const id = crypto.randomUUID();
    swapCardResult(card, card.custom
      ? makeCustomCard(id, card.name, updated)
      : withCustomFace(card, faceIndex, id, updated));
  });
  box.append(select);
  return box;
}

function makeReplaceArtButton(card, faceIndex) {
  const face = cardFaces(card)[faceIndex].face;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button button-ghost button-sm button-block custom-art-control";
  button.textContent = face.custom_image ? "Choose a different image" : "Use my own image";
  button.setAttribute("aria-label", `${button.textContent} for ${face.name || card.name}`);
  button.disabled = activeController !== null;
  button.addEventListener("click", () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = CUSTOM_IMAGE_TYPES.join(",");
    input.addEventListener("change", async () => {
      const [file] = input.files;
      if (!file) return;
      try {
        const image = await readCustomImage(file);
        if (activeController) return;
        swapCardResult(card, withCustomFace(card, faceIndex, crypto.randomUUID(), image));
        setStatus(`${face.name || card.name} now uses ${file.name}.`, "success");
      } catch (error) {
        setStatus(`Could not use ${file.name}: ${error.message}.`, "error");
      }
    });
    input.click();
  });
  return button;
}

function makeRestoreScanButton(card) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button button-ghost button-sm custom-art-control restore-scan";
  button.textContent = "Back to the Scryfall scan";
  button.disabled = activeController !== null;
  button.addEventListener("click", () => {
    if (activeController) return;
    swapCardResult(card, card.original);
    setStatus(`${card.name} uses its Scryfall scan again.`, "success");
  });
  return button;
}

// Uploads are not part of the search list, so a new list leaves them alone.
function keepOnlyUploads() {
  foundCards = foundCards.filter(({ card }) => card.custom);
  const ids = new Set(foundCards.map(({ card }) => card.id));
  for (const item of [...results.children]) {
    if (!ids.has(item.dataset.cardId)) item.remove();
  }
}

// ---------- Copies ----------
// How many of each card to print at home, by search line. MPC sets quantities
// on its own site, so its files are never repeated.

const savedCopies = new Map(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(COPIES_KEY) || "[]");
    } catch {
      return [];
    }
  })(),
);

const clampCopies = (value) => Math.min(MAX_COPIES, Math.max(1, Math.round(Number(value)) || 1));

function storeCopies() {
  try {
    localStorage.setItem(COPIES_KEY, JSON.stringify([...savedCopies]));
  } catch {
    // The counts still apply for this visit.
  }
}

function copiesForQuery(query) {
  return clampCopies(savedCopies.get(query.toLocaleLowerCase()) ?? 1);
}

function saveCopies(query, copies) {
  savedCopies.set(query.toLocaleLowerCase(), clampCopies(copies));
  storeCopies();
}

function rememberDeckCopies(cards) {
  for (const { query, quantity } of cards) {
    savedCopies.set(query.toLocaleLowerCase(), clampCopies(quantity));
  }
  storeCopies();
}

function pruneCopies(queries) {
  const current = new Set(queries.map((query) => query.toLocaleLowerCase()));
  for (const query of savedCopies.keys()) {
    if (!current.has(query)) savedCopies.delete(query);
  }
  storeCopies();
}

function setEntryCopies(entry, copies) {
  entry.copies = clampCopies(copies);
  updatePdfSummary();
}

// Shows each card's count on its prepared tiles: both faces of a double-faced
// card, and tiles kept from before a new search or deck import.
function syncCopiesInputs() {
  const copies = new Map(foundCards.map((entry) => [entry.card.id, entry.copies]));
  for (const input of preparedResults.querySelectorAll(".copies-input")) {
    const count = copies.get(input.closest(".card-result").dataset.preparedCardId);
    // A number still being typed is left alone.
    if (count === undefined || input.matches(":focus")) continue;
    input.value = String(count);
  }
}

// Another search line found a card already in the results: its copies are
// added to that card's, once however often the list is searched.
function mergeEntryCopies(entry, query) {
  entry.mergedQueries ??= new Set();
  if (entry.mergedQueries.has(query)) return;
  entry.mergedQueries.add(query);
  setEntryCopies(entry, entry.copies + copiesForQuery(query));
}

function makeCopiesControl(card) {
  const label = document.createElement("label");
  label.className = "copies-control";
  appendText(label, "span", "", "Copies to print at home");
  const input = document.createElement("input");
  input.type = "number";
  input.className = "copies-input";
  input.min = "1";
  input.max = String(MAX_COPIES);
  input.inputMode = "numeric";
  input.value = String(foundCards.find((result) => result.card.id === card.id)?.copies ?? 1);
  input.disabled = activeController !== null;
  input.addEventListener("change", () => {
    const entry = foundCards.find((result) => result.card.id === card.id);
    if (!entry) return;
    setEntryCopies(entry, input.value);
    input.value = String(entry.copies);
    if (entry.card.custom) return;
    // Merged lines keep their own counts, which are added again next search.
    const merged = [...(entry.mergedQueries || [])]
      .reduce((sum, query) => sum + copiesForQuery(query), 0);
    saveCopies(entry.query, entry.copies - merged);
  });
  label.append(input);
  return label;
}

// ---------- Printing at home ----------

function getHomePrintOptions() {
  const bleed = Number(pdfBleedSelect.value);
  return {
    paper: PAPER_SIZES[pdfPaperSelect.value] ? pdfPaperSelect.value : "letter",
    bleedMm: HOME_BLEED_OPTIONS_MM.includes(bleed) ? bleed : DEFAULT_HOME_BLEED_MM,
    guides: CUT_GUIDE_STYLES.includes(pdfGuidesSelect.value) ? pdfGuidesSelect.value : "corners",
  };
}

function saveHomePrintSettings() {
  try {
    localStorage.setItem(HOME_PRINT_KEY, JSON.stringify(getHomePrintOptions()));
  } catch {
    // The choices still apply for this visit.
  }
}

function loadHomePrintSettings() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(HOME_PRINT_KEY) || "null");
  } catch {
    // The defaults apply.
  }
  // Letter is used in North America and a few other places; A4 elsewhere.
  const usesLetter = /-(?:US|CA|MX|PH|CO|CL)$/i.test(navigator.language || "");
  pdfPaperSelect.value = PAPER_SIZES[saved?.paper] ? saved.paper : usesLetter ? "letter" : "a4";
  pdfBleedSelect.value = String(
    HOME_BLEED_OPTIONS_MM.includes(saved?.bleedMm) ? saved.bleedMm : DEFAULT_HOME_BLEED_MM,
  );
  pdfGuidesSelect.value = CUT_GUIDE_STYLES.includes(saved?.guides) ? saved.guides : "corners";
}

// The prepared faces to print, in the order shown: the selected ones, or all
// when none is selected. Each comes with its card's number of copies.
function homePrintFaces() {
  const copies = new Map(foundCards.map((entry) => [entry.card.id, entry.copies]));
  return [...preparedResults.querySelectorAll(".card-result")]
    .map((article) => ({
      url: article.querySelector("a[download]")?.href,
      name: article.querySelector("h3")?.textContent || "card",
      copies: copies.get(article.dataset.preparedCardId) ?? 1,
    }))
    .filter(({ url }) => url && (selectedOutputs.size === 0 || selectedOutputs.has(url)));
}

function updatePdfSummary() {
  syncCopiesInputs();
  const faces = homePrintFaces();
  pdfButton.disabled = faces.length === 0 || activeController !== null || downloadsInProgress;
  pdfButton.textContent = selectedOutputs.size > 0 ? "Create PDF of selected" : "Create PDF";
  const total = faces.reduce((sum, { copies }) => sum + copies, 0);
  const sheets = Math.ceil(total / 9);
  const preparedIds = new Set(
    [...preparedResults.querySelectorAll(".card-result")].map((item) => item.dataset.preparedCardId),
  );
  const missing = foundCards.filter(({ card }) => !preparedIds.has(card.id)).length;
  pdfSummary.textContent =
    `${total} ${total === 1 ? "card" : "cards"} on ${sheets} ${sheets === 1 ? "sheet" : "sheets"}.` +
    (missing && selectedOutputs.size === 0 && activeController === null
      ? ` ${missing} more ${missing === 1 ? "card isn't" : "cards aren't"} prepared yet, so won't be in the PDF.`
      : "");
}

// Cuts a prepared MPC image down to the card plus the thin home-print bleed.
async function homePrintImage(blob, bleedMm, guides) {
  const bitmap = await createImageBitmap(blob);
  try {
    const crop = homePrintCrop(bitmap.width, bitmap.height, bleedMm);
    const scale = Math.min(1, outputSize(PDF_MAX_DPI).width / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(crop.width * scale);
    canvas.height = Math.round(crop.height * scale);
    const context = canvas.getContext("2d");
    // JPEG has no transparency; see-through art prints on white paper.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(
      bitmap,
      crop.x, crop.y, crop.width, crop.height,
      0, 0, canvas.width, canvas.height,
    );
    const jpeg = await new Promise((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", PDF_JPEG_QUALITY);
    });
    if (!jpeg) throw new Error("the browser could not encode an image");
    const image = {
      jpeg,
      width: canvas.width,
      height: canvas.height,
      lightMarks: lightUnderMarks(
        context.getImageData(0, 0, canvas.width, canvas.height),
        bleedMm,
        guides,
      ),
    };
    canvas.width = 0;
    canvas.height = 0;
    return image;
  } finally {
    bitmap.close();
  }
}

async function createHomePrintPdf() {
  const faces = homePrintFaces();
  if (activeController || downloadsInProgress || faces.length === 0) return;
  const { paper, bleedMm, guides } = getHomePrintOptions();
  downloadsInProgress = true;
  updateSelectionControls();
  try {
    const images = [];
    const order = [];
    for (const [index, { url, name, copies }] of faces.entries()) {
      preparedStatus.textContent = `Adding card ${index + 1} of ${faces.length} to the PDF…`;
      const blob = outputBlobs.get(url);
      if (!blob) throw new Error(`${name} is no longer available. Prepare it again.`);
      images.push(await homePrintImage(blob, bleedMm, guides));
      for (let copy = 0; copy < copies; copy += 1) order.push(index);
    }
    const { blob, pageCount } = buildPdf({
      images,
      order,
      paper: PAPER_SIZES[paper],
      bleedMm,
      guides,
    });
    const fileName = `proxy-sheets-${paper}-${archiveDate()}.pdf`;
    const url = URL.createObjectURL(blob);
    startDownload(url, fileName);
    window.setTimeout(() => URL.revokeObjectURL(url), ZIP_URL_LIFETIME_MS);
    preparedStatus.textContent =
      `Downloading ${fileName} (${order.length} ${order.length === 1 ? "card" : "cards"}, ` +
      `${pageCount} ${pageCount === 1 ? "sheet" : "sheets"}, ${formatBytes(blob.size)}). ` +
      "Print it at 100% or “Actual size”.";
  } catch (error) {
    preparedStatus.textContent = `Could not create the PDF: ${error.message}`;
  } finally {
    downloadsInProgress = false;
    updateSelectionControls();
  }
}

// Opens a Scryfall PNG for viewing in a new tab instead of downloading it:
// the tab opens at once (so popup blockers allow it), then shows the image
// from a local copy, which the browser displays rather than saves.
async function openImageInTab(pngUrl, fallbackUrl) {
  const tab = window.open("", "_blank");
  if (!tab) {
    window.open(fallbackUrl, "_blank", "noopener");
    return;
  }
  tab.opener = null;
  try {
    const response = await fetch(pngUrl, { mode: "cors" });
    if (!response.ok) throw new Error(`image request failed (${response.status})`);
    const url = URL.createObjectURL(await response.blob());
    tab.location.href = url;
    // The tab has loaded the image well before this.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch {
    tab.location.href = fallbackUrl;
  }
}

function makeCardResult(card, query, note = "") {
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
    cardSubtitle(card),
  );
  const badge = appendText(header, "span", "scan-badge", "");
  showScanQuality(badge, hasCustomImage(card) ? { quiet: true, level: "none", label: "", hint: "" } : scanQuality(card));
  header.append(
    makeRemoveButton(card, card.name || query, () => ({ query, article })),
  );
  article.append(header);
  if (note) appendText(article, "p", "card-result-note", note);
  if (!hasCustomImage(card)) article.append(makePrintingSelector(card, query, article));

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
    // Scryfall serves its PNGs as downloads; its large JPG opens in the
    // browser, so it backs middle-clicks and "open in new tab".
    const custom = face.custom_image;
    imageLink.href = face.image_uris.large || imageUrl;
    imageLink.target = "_blank";
    imageLink.rel = "noopener noreferrer";
    if (face.image_uris.png && !custom) {
      imageLink.addEventListener("click", (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openImageInTab(face.image_uris.png, imageLink.href);
      });
    }
    imageLink.setAttribute("aria-label", `Open original image for ${face.name || card.name}`);

    const image = document.createElement("img");
    image.className = "card-image";
    if (custom) image.classList.add("card-image--custom");
    image.src = imageUrl;
    image.alt = custom
      ? `Your image for ${face.name || card.name}`
      : `Unaltered Scryfall scan of ${face.name || card.name}`;
    image.loading = "lazy";
    image.decoding = "async";
    image.addEventListener("error", () => {
      const fallback = document.createElement("span");
      fallback.className = "image-unavailable";
      fallback.textContent = custom
        ? "Your image could not be shown. Add the file again."
        : "Original image unavailable. Open Scryfall for details.";
      image.replaceWith(fallback);
    }, { once: true });
    imageLink.append(image);
    facePanel.append(imageLink);
    if (custom) facePanel.append(makeCustomImageControls(card, faceIndex));
    if (!card.custom) facePanel.append(makeReplaceArtButton(card, faceIndex));
    article.append(facePanel);
  }
  if (card.original) article.append(makeRestoreScanButton(card));

  checkScanQuality(card, article, badge);

  if (facePanels.length > 1) {
    const flipButton = makeFaceFlipButton(card, facePanels.length, (activeIndex) => {
      facePanels.forEach((panel, index) => {
        panel.hidden = index !== activeIndex;
      });
    });
    article.append(flipButton);
  }

  if (card.custom) return article;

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
  item.dataset.query = query;
  appendText(item, "strong", "", `Could not find: ${query}`);
  appendText(item, "p", "", error.message || String(error));
  const actions = document.createElement("div");
  actions.className = "error-actions";
  const remove = appendText(actions, "button", "button button-ghost button-sm", "Remove from list");
  remove.type = "button";
  remove.addEventListener("click", () => removeMissingQuery(query, item));
  item.append(actions);
  results.append(item);
  // A network failure is not a misspelling; only look up names for misses.
  if (!(error instanceof ScryfallFetchError)) showNameSuggestions(query, item, actions);
}

async function showNameSuggestions(query, item, actions) {
  let names;
  try {
    names = await fetchNameSuggestions(query, undefined, {
      beforeFetch: waitForScryfallRequest,
    });
  } catch {
    return;
  }
  if (!names.length || !item.isConnected) return;
  const label = document.createElement("span");
  label.className = "error-suggest-label";
  label.textContent = "Did you mean";
  const list = document.createElement("div");
  list.className = "error-suggestions";
  for (const name of names) {
    const button = appendText(list, "button", "button button-secondary button-sm", name);
    button.type = "button";
    button.disabled = activeController !== null;
    button.addEventListener("click", () => useSuggestedName(query, name, item));
  }
  actions.before(label, list);
}

// Swaps one line of the search list without discarding the other results.
function replaceQueryLine(query, replacement) {
  const searchKeyWasCurrent = cachedSearchKey === JSON.stringify(getQueries());
  const lines = queryInput.value.split(/\r?\n/);
  const index = lines.findIndex(
    (line) => line.trim().toLocaleLowerCase() === query.toLocaleLowerCase(),
  );
  if (index < 0) return false;
  if (replacement === null) lines.splice(index, 1);
  else lines[index] = replacement;
  queryInput.value = lines.join("\n");
  saveSearches();
  if (searchKeyWasCurrent) cachedSearchKey = JSON.stringify(getQueries());
  return true;
}

function removeMissingQuery(query, item) {
  if (activeController) return;
  replaceQueryLine(query, null);
  item.remove();
  if (results.childElementCount === 0) appendEmptyState();
  setStatus(`Removed “${query}” from your list.`, "info");
  updateQueryCount();
}

async function useSuggestedName(query, name, item) {
  if (activeController) return;
  for (const button of item.querySelectorAll("button")) button.disabled = true;
  setStatus(`Looking up ${name}…`);
  let card;
  try {
    card = await findCard(name, undefined, { beforeFetch: waitForScryfallRequest });
  } catch (error) {
    for (const button of item.querySelectorAll("button")) button.disabled = false;
    setStatus(`Could not load ${name}: ${error.message}`, "error");
    return;
  }
  if (!item.isConnected) return;
  const alreadyFound = foundCards.some((result) => result.card.id === card.id);
  if (!replaceQueryLine(query, alreadyFound ? null : name)) return;
  if (alreadyFound) {
    item.remove();
    setStatus(`${name} is already in your results, so “${query}” was removed.`, "info");
  } else {
    saveCopies(name, copiesForQuery(query));
    foundCards.push({ card, query: name, copies: copiesForQuery(name) });
    item.replaceWith(makeCardResult(card, name));
    sortResults();
    setStatus(`Replaced “${query}” with ${name}.`, "success");
  }
  reconcilePreparedResults(getQueries());
  updateQueryCount();
}

function appendEmptyState() {
  const empty = document.createElement("div");
  empty.className = "empty-state";
  appendText(empty, "h3", "", "No cards yet");
  appendText(empty, "p", "", "Search your list to see each card's original Scryfall scan.");
  const sample = appendText(empty, "button", "button button-secondary button-sm", "Try a sample list");
  sample.type = "button";
  sample.dataset.sampleDeck = "";
  results.append(empty);
}

function clearPreparedResults() {
  for (const url of outputUrls) URL.revokeObjectURL(url);
  outputUrls.clear();
  outputBlobs.clear();
  baseImages.clear();
  selectedOutputs.clear();
  preparedImageKeys.clear();
  curveModeOverrides.clear();
  stampModeOverrides.clear();
  copyrightModeOverrides.clear();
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

  removeEmptyFaceGroups();
  pruneBaseImages();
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

  removeEmptyFaceGroups();
  if (removed === 0) return 0;

  pruneBaseImages();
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

function makeOutputName(card, faceIndex, faceCount, { upscaler, dpi, aiSkipped }, extension = "png") {
  const cardName = (card.name || "card").replaceAll("//", "&");
  const facePart = faceCount > 1 ? `#${faceSideName(faceIndex).toLowerCase().replace(" ", "")}` : "";
  const method = upscaler === RESIZE_ONLY || aiSkipped ? "resize" : "ai";
  return safeFileName(
    `${cardName}#${(card.set || "unknown").toUpperCase()}#${card.collector_number || "card"}` +
      `${facePart}#${dpi}dpi-${method}.${extension}`,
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
    output,
    curveMode = "auto",
    curveEnabled = curveMode === "on",
    stampMode = "auto",
    stampRemoved = stampMode === "on",
    copyrightRemoval = false,
    copyrightMode = "auto",
    copyrightRemoved = false,
    copyrightAvailable = false,
    insertBefore = null,
    placeBefore = null,
    baseKey = null,
  } = {},
) {
  const url = URL.createObjectURL(blob);
  outputUrls.add(url);
  outputBlobs.set(url, blob);
  const fileName = makeOutputName(card, faceIndex, faceCount, output);
  const imageName = face.name || card.name;

  const article = document.createElement("article");
  article.className = "card-result";
  article.dataset.preparedCardId = card.id;
  article.dataset.preparedQuery = query;
  article.dataset.preparedImageKey = preparedKey;
  article.dataset.preparedFaceIndex = String(faceIndex);
  if (baseKey) article.dataset.baseImageKey = baseKey;
  article.dataset.curveMode = curveMode;
  article.dataset.curveEnabled = String(curveEnabled);
  article.dataset.stampMode = stampMode;
  article.dataset.stampRemoved = String(stampRemoved);
  article.dataset.copyrightMode = copyrightMode;
  article.dataset.copyrightRemoved = String(copyrightRemoved);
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
    cardSubtitle(card),
  );
  if (faceCount === 1) {
    header.append(makePreparedRemoveButton(card, () => article));
  }
  article.append(header);
  appendText(article, "p", "card-result-note prepared-output", describeOutput(output));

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
  const artistCredit = face.custom_image ? "Your own art" : artist ? `Artist: ${artist}` : "Artist credit unavailable";
  image.src = url;
  image.alt = `${output.upscaler === RESIZE_ONLY || output.aiSkipped ? "Resized" : "AI-upscaled"} ` +
    `${output.dpi} DPI print image of ${imageName}; ${artistCredit}`;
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

  article.append(makeCopiesControl(card));

  const footer = document.createElement("footer");
  footer.className = "card-result-footer";
  appendText(footer, "span", "artist-credit", artistCredit);
  const options = [];
  if (
    face.custom_image
      // An upload with a solid edge, or its own bleed, has no mirrored
      // bottom to fill.
      ? baseImages.get(baseKey)?.maskInfo.mirrored
      : card.border_color === "borderless" ||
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
        copyrightRemoval,
        output,
        curveMode: enabled ? "on" : "off",
      }),
    ));
  }
  if (supportsSecurityStampRemoval(pipelineCard(card, face), faceIndex)) {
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
        copyrightRemoval,
        output,
        stampMode: enabled ? "on" : "off",
      }),
    ));
  }
  if (copyrightAvailable) {
    options.push(makePreparedOptionToggle(
      "Remove copyright line",
      "copyright",
      copyrightRemoved,
      imageName,
      (enabled) => reprocessPreparedImage({
        article,
        card,
        query,
        face,
        faceIndex,
        faceCount,
        stampOptions,
        copyrightRemoval,
        output,
        copyrightMode: enabled ? "on" : "off",
      }),
    ));
  }
  footer.append(...options);
  const selectButton = document.createElement("button");
  selectButton.className = "button button-secondary button-sm selection-button";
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
  download.className = "button button-secondary button-sm";
  download.textContent = "Download";
  download.setAttribute(
    "aria-label",
    faceCount > 1
      ? `Download both faces of ${card.name || query} as a ZIP file`
      : `Download ${imageName} as PNG`,
  );
  download.addEventListener("click", (event) => {
    event.preventDefault();
    requestDownloads(
      expandDoubleFaceDownloads([[download.href, download.download]]),
      makeOutputName(card, faceIndex, 1, output, "zip"),
    );
  });
  footer.append(download);
  article.append(footer);
  appendPreparedItem(container, article, insertBefore, placeBefore);
  updateSelectionControls();
  return article;
}

// `placeBefore` positions a new top-level prepared item (a card, or the group
// holding a double-faced card) in the prepared list, e.g. where an older
// version of the same card was.
function appendPreparedItem(container, item, insertBefore = null, placeBefore = null) {
  const anchor = placeBefore?.parentNode === preparedResults ? placeBefore : null;
  if (container !== preparedResults) {
    const group = container.parentElement;
    if (group && !group.isConnected) preparedResults.insertBefore(group, anchor);
    container.insertBefore(item, insertBefore);
    return;
  }
  container.insertBefore(item, insertBefore || anchor);
}

function findPreparedFaces(cardId, faceIndex) {
  return [...preparedResults.querySelectorAll(".card-result")].filter(
    (article) =>
      article.dataset.preparedCardId === cardId &&
      article.dataset.preparedFaceIndex === String(faceIndex),
  );
}

// A group is kept while it shows a face, a face still being prepared, or an
// error saying why a face could not be prepared.
function removeEmptyFaceGroups() {
  for (const group of preparedResults.querySelectorAll(".double-face-card")) {
    if (!group.querySelector(".card-result, .prepare-placeholder, .error-result")) group.remove();
  }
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
  copyrightRemoval = false,
  output,
  curveMode,
  stampMode,
  copyrightMode,
}) {
  if (activeController || article.isConnected === false) return;

  const previousCurveMode = article.dataset.curveMode || "auto";
  const previousStampMode = article.dataset.stampMode || "auto";
  const previousCopyrightMode = article.dataset.copyrightMode || "auto";
  const nextCurveMode = curveMode ?? previousCurveMode;
  const nextStampMode = stampMode ?? previousStampMode;
  const nextCopyrightMode = copyrightMode ?? previousCopyrightMode;
  const autoKey = preparedImageKey(
    card,
    face,
    faceIndex,
    stampOptions,
    "auto",
    "auto",
    null,
    { removal: copyrightRemoval },
  );
  const preparedKey = preparedImageKey(
    card,
    face,
    faceIndex,
    stampOptions,
    nextCurveMode,
    nextStampMode,
    output,
    { removal: copyrightRemoval, mode: nextCopyrightMode },
  );
  const imageName = face.name || card.name;
  const wasSelected = article.dataset.selected === "true";

  activeController = new AbortController();
  const { signal } = activeController;
  curveModeOverrides.set(autoKey, nextCurveMode);
  stampModeOverrides.set(autoKey, nextStampMode);
  copyrightModeOverrides.set(autoKey, nextCopyrightMode);
  cancelButton.hidden = false;
  preparedStatus.textContent = `Updating image options for ${imageName}…`;
  updateSelectionControls();
  updateQueryCount();

  try {
    const prefix = `Updating image options for ${imageName}`;
    const {
      blob,
      curveEnabled,
      stampRemoved,
      copyrightRemoved,
      copyrightAvailable,
      backend,
      aiSkipped,
      baseKey,
    } = await prepareFaceImage({
      card,
      face,
      faceIndex,
      signal,
      output,
      options: {
        stampOptions,
        curveMode: nextCurveMode,
        stampMode: nextStampMode,
        copyrightRemoval,
        copyrightMode: nextCopyrightMode,
        faceIndex,
        upscaler: output.upscaler,
        dpi: output.dpi,
      },
      onProgress: (progress) => {
        preparedStatus.textContent = describePrepareProgress(prefix, progress, output);
      },
    });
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
        output: { ...output, backend, aiSkipped },
        curveMode: nextCurveMode,
        curveEnabled,
        stampMode: nextStampMode,
        stampRemoved,
        copyrightRemoval,
        copyrightMode: nextCopyrightMode,
        copyrightRemoved,
        copyrightAvailable,
        baseKey,
      },
    );
    article.replaceWith(replacement);
    removePreparedArticle(article);
    if (wasSelected) {
      replacement.querySelector(".selection-button").applySelection(true);
    }
    // The fill is checked again at print resolution and can decline there.
    preparedStatus.textContent = copyrightMode === "on" && !copyrightRemoved
      ? `The copyright line on ${imageName} is not on a plain background here, so it was left as printed.`
      : `Updated image options for ${imageName}.`;
  } catch (error) {
    curveModeOverrides.set(autoKey, previousCurveMode);
    stampModeOverrides.set(autoKey, previousStampMode);
    copyrightModeOverrides.set(autoKey, previousCopyrightMode);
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
    const copyrightControl = article.querySelector('[data-option="copyright"]');
    if (copyrightControl) {
      copyrightControl.setAttribute("aria-checked", article.dataset.copyrightRemoved);
    }
    if (error.name !== "AbortError") {
      preparedStatus.textContent =
        `Could not update image options for ${imageName}: ${error.message}`;
    } else {
      preparedStatus.textContent = `Cancelled the image options update for ${imageName}.`;
    }
  } finally {
    activeController = null;
    cancelButton.hidden = true;
    pruneBaseImages();
    updateSelectionControls();
    updateQueryCount();
  }
}

function makePreparedFaceGroup(card, faceCount, groupKey) {
  const group = document.createElement("div");
  group.className = "double-face-card";
  group.dataset.preparedGroupKey = groupKey;
  group.dataset.preparedCardId = card.id;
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

function archiveDate(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function downloadSelectedImages() {
  const selected = [...selectedOutputs.entries()];
  if (selected.length === 0) return;

  requestDownloads(expandDoubleFaceDownloads(selected), `mpc-print-files-${archiveDate()}.zip`);
}

function downloadAllImages() {
  const all = expandDoubleFaceDownloads(
    [...preparedResults.querySelectorAll(".card-result a[download]")].map(
      (link) => [link.href, link.download],
    ),
  );
  if (all.length === 0) return;

  requestDownloads(all, `mpc-print-files-${archiveDate()}.zip`);
}

function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function startDownload(url, fileName) {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

// A single image downloads as its PNG. Two or more are packed into one ZIP
// file named `archiveName`, so the browser saves one file instead of asking
// to allow many downloads.
async function requestDownloads(downloads, archiveName) {
  if (downloadsInProgress || downloads.length === 0) return;
  if (downloads.length === 1) {
    const [[url, fileName]] = downloads;
    startDownload(url, fileName);
    preparedStatus.textContent = `Downloading ${fileName}.`;
    return;
  }

  downloadsInProgress = true;
  updateSelectionControls();
  const count = `${downloads.length} images`;
  try {
    const entries = downloads.map(([url, name]) => {
      const blob = outputBlobs.get(url);
      if (!blob) throw new Error(`${name} is no longer available. Prepare it again.`);
      return { name, data: blob };
    });
    let shownPercent = -1;
    const zip = await createZip(entries, {
      onProgress: ({ processedBytes, totalBytes }) => {
        const percent = Math.floor((processedBytes / Math.max(1, totalBytes)) * 100);
        if (percent === shownPercent) return;
        shownPercent = percent;
        preparedStatus.textContent = `Packing ${count} into ${archiveName}… ${percent}%`;
      },
    });
    const url = URL.createObjectURL(zip);
    startDownload(url, archiveName);
    // The archive only references the prepared images, so keeping its URL
    // until the browser has read it costs little memory.
    window.setTimeout(() => URL.revokeObjectURL(url), ZIP_URL_LIFETIME_MS);
    preparedStatus.textContent =
      `Downloading ${archiveName} (${count}, ${formatBytes(zip.size)}).`;
  } catch (error) {
    preparedStatus.textContent = `Could not create the ZIP file: ${error.message}`;
  } finally {
    downloadsInProgress = false;
    updateSelectionControls();
  }
}

function makePreparedError(label, error) {
  const item = document.createElement("article");
  item.className = "error-result";
  appendText(item, "strong", "", `Could not prepare: ${label}`);
  appendText(item, "p", "", error.message || String(error));
  return item;
}

// Card images are prepared by a pool of module workers (worker-pool.mjs),
// several at once; each worker keeps its AI model loaded between cards, and
// one stays warm when the queue is empty. Cancelling a job terminates the
// worker running it.
const imagePool = new WorkerPool({
  createWorker: () =>
    new Worker(new URL("./image-worker.js?v=70", import.meta.url), { type: "module" }),
  stallTimeoutMs: WORKER_IDLE_TIMEOUT_MS,
  stallMessage: "Image processing stopped responding. Try again, or choose Standard resize.",
});
// Where the AI model runs ("webgpu" or "wasm"), learnt from the first AI job.
// It decides how many faces are prepared at once.
let aiBackend = null;
// Without workers, images are prepared on the page itself, one at a time.
let mainThreadJobs = Promise.resolve();

function isMobileDevice() {
  if (typeof navigator.userAgentData?.mobile === "boolean") {
    return navigator.userAgentData.mobile;
  }
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    // iPadOS reports itself as a Mac.
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
}

function preparedWorkerCount(output, jobs) {
  return planWorkerCount({
    ai: output.upscaler !== RESIZE_ONLY,
    backend: aiBackend,
    dpi: output.dpi,
    jobs,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory,
    mobile: isMobileDevice(),
    threadedWasm: globalThis.crossOriginIsolated === true,
  });
}

function describePrepareProgress(prefix, progress, output) {
  const { width, height } = outputSize(output.dpi);
  switch (progress.phase) {
    case "downloading":
      return `${prefix}: loading the image…`;
    case "loading-model":
      return `${prefix}: loading the AI upscaler (the first use downloads about 36 MB)…`;
    case "upscaling": {
      const percent = Math.round((progress.completed / Math.max(1, progress.total)) * 100);
      const device = progress.backend === "webgpu"
        ? "on the GPU"
        : "on the CPU; the GPU is not available to this browser, so this is slow";
      return `${prefix}: AI upscaling ${percent}% ${device}…`;
    }
    case "finishing":
      return `${prefix}: sizing to ${width} × ${height} px and saving as PNG…`;
    case "masking":
      return `${prefix}: redrawing the card options (no upscaling needed)…`;
    default:
      return `${prefix}…`;
  }
}

const canUseImageWorker = () =>
  typeof Worker === "function" && typeof OffscreenCanvas === "function";

function runOnMainThread(signal, onStart, task) {
  const job = mainThreadJobs.then(() => {
    if (signal?.aborted) throw new DOMException("Image processing cancelled.", "AbortError");
    onStart?.();
    return task();
  });
  mainThreadJobs = job.catch(() => {});
  return job;
}

// `callbacks` is { onStart, onProgress }: onStart runs when a worker takes
// the job, which may be after other faces in the batch.
function processImageInBrowser(imageUrl, card, signal, options, callbacks = {}) {
  if (!canUseImageWorker()) {
    if (options.upscaler !== RESIZE_ONLY) {
      return Promise.reject(new Error(
        "AI upscaling needs a browser with module workers and OffscreenCanvas " +
          "(current Chrome, Edge, Firefox or Safari). Choose Standard resize instead.",
      ));
    }
    return runOnMainThread(signal, callbacks.onStart, () =>
      prepareCardImage(imageUrl, card, { ...options, signal, onProgress: callbacks.onProgress }));
  }
  return imagePool.run({ type: "prepare", imageUrl, card, options }, { signal, ...callbacks });
}

function applyMasksInBrowser(base, card, signal, options, callbacks = {}) {
  if (!canUseImageWorker()) {
    return runOnMainThread(signal, callbacks.onStart, () =>
      applyCardMasks(base.blob, card, base.maskInfo, options));
  }
  return imagePool.run(
    { type: "mask", baseBlob: base.blob, card, maskInfo: base.maskInfo, options },
    { signal, ...callbacks },
  );
}

const baseImageKey = (card, faceIndex, { upscaler, dpi }) =>
  JSON.stringify([card.id, faceIndex, upscaler, dpi]);

// Prepares one face. When this face was already upscaled with the same
// upscaler and DPI, only the curve and stamp options are redrawn.
async function prepareFaceImage({
  card,
  face,
  faceIndex,
  signal,
  options,
  output,
  onStart,
  onProgress,
}) {
  const key = baseImageKey(card, faceIndex, output);
  const base = baseImages.get(key);
  const imageCard = pipelineCard(card, face);
  if (base) {
    const result = await applyMasksInBrowser(base, imageCard, signal, options, {
      onStart: () => {
        onStart?.();
        onProgress?.({ phase: "masking" });
      },
    });
    return { ...result, backend: base.backend, aiSkipped: base.aiSkipped, baseKey: key };
  }
  const imageUrl = face.image_uris?.png || face.image_uris?.large;
  if (!imageUrl) throw new Error("Scryfall did not provide an original image.");
  const result = await processImageInBrowser(imageUrl, imageCard, signal, options, {
    onStart,
    onProgress: (progress) => {
      if (progress.backend) aiBackend = progress.backend;
      onProgress?.(progress);
    },
  });
  baseImages.set(key, {
    blob: result.baseBlob,
    maskInfo: result.maskInfo,
    backend: result.backend,
    aiSkipped: result.aiSkipped,
  });
  return { ...result, baseKey: key };
}

// Drops cached upscales that no prepared face (shown, or held for undo) uses.
function pruneBaseImages() {
  const roots = [preparedResults];
  for (const entry of undoStack) {
    for (const { node } of entry.prepared?.nodes || []) roots.push(node);
  }
  const inUse = new Set();
  for (const root of roots) {
    if (root.dataset?.baseImageKey) inUse.add(root.dataset.baseImageKey);
    for (const article of root.querySelectorAll("[data-base-image-key]")) {
      inUse.add(article.dataset.baseImageKey);
    }
  }
  for (const key of baseImages.keys()) {
    if (!inUse.has(key)) baseImages.delete(key);
  }
}

// Share of one face's work done at each progress phase, for progress bars.
function progressFraction(progress) {
  switch (progress.phase) {
    case "downloading":
      return 0.05;
    case "loading-model":
      return 0.08;
    case "upscaling":
      return 0.1 + 0.8 * (progress.completed / Math.max(1, progress.total));
    case "finishing":
      return 0.92;
    case "masking":
      return 0.5;
    default:
      return 0;
  }
}

function describePlaceholderProgress(progress) {
  switch (progress.phase) {
    case "queued":
      return "Waiting…";
    case "starting":
      return "Starting…";
    case "downloading":
      return "Loading image…";
    case "loading-model":
      return "Loading AI model…";
    case "upscaling": {
      const percent = Math.round((progress.completed / Math.max(1, progress.total)) * 100);
      const device = progress.backend === "webgpu" ? " · GPU" : progress.backend === "wasm" ? " · CPU" : "";
      return `Upscaling ${percent}%${device}`;
    }
    case "finishing":
      return "Saving PNG…";
    case "masking":
      return "Applying options…";
    default:
      return "Working…";
  }
}

// Stands in for a face while it waits or is prepared: the Scryfall scan,
// dimmed, with the face's own progress.
function makePreparePlaceholder({ card, query, face, faceIndex, faceCount }) {
  const item = document.createElement("article");
  item.className = "prepare-placeholder";
  item.dataset.preparedCardId = card.id;
  item.dataset.phase = "queued";
  item.setAttribute("aria-busy", "true");

  const header = document.createElement("header");
  header.className = "card-result-header";
  const faceTitle = faceCount > 1 ? ` — ${faceSideName(faceIndex)}` : "";
  appendText(header, "h3", "", `${card.name || query}${faceTitle}`);
  appendText(
    header,
    "p",
    "",
    cardSubtitle(card),
  );
  item.append(header);

  const panel = document.createElement("div");
  panel.className = "face-panel";
  const frame = document.createElement("div");
  frame.className = "prepare-placeholder-frame";
  const preview = face.image_uris?.normal || face.image_uris?.large || face.image_uris?.png;
  if (preview) {
    const image = document.createElement("img");
    image.src = preview;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.addEventListener("error", () => image.remove(), { once: true });
    frame.append(image);
  }
  const status = document.createElement("div");
  status.className = "prepare-placeholder-status";
  appendText(status, "span", "prepare-placeholder-label", describePlaceholderProgress({ phase: "queued" }));
  const bar = document.createElement("progress");
  bar.className = "search-progress";
  bar.max = 1;
  bar.value = 0;
  bar.setAttribute("aria-label", `Progress for ${face.name || card.name || query}`);
  status.append(bar);
  frame.append(status);
  panel.append(frame);
  item.append(panel);
  return item;
}

function updatePlaceholder(placeholder, progress) {
  placeholder.dataset.phase = progress.phase;
  placeholder.querySelector(".prepare-placeholder-label").textContent =
    describePlaceholderProgress(progress);
  placeholder.querySelector("progress").value = progressFraction(progress);
}

function formatDuration(milliseconds) {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
}

// Faces being worked on right now. The pool's own count is exact: a finished
// job stays in `batch.running` until its result has been placed, by which
// time the pool may already have started the next job.
function activeJobCount(batch) {
  return canUseImageWorker() ? imagePool.running : batch.running.size;
}

function renderBatchProgress(batch) {
  const { output, total, completed, failed, running } = batch;
  const done = completed + failed;
  const active = activeJobCount(batch);
  let partial = 0;
  let loadingModel = false;
  let slowDownloads = 0;
  const now = performance.now();
  for (const [job, progress] of running) {
    partial += progressFraction(progress);
    loadingModel ||= progress.phase === "loading-model";
    const slow = progress.phase === "downloading" && now - progress.since > SLOW_DOWNLOAD_MS;
    slowDownloads += slow;
    const bar = job.placeholder.querySelector("progress");
    if (slow) bar.dataset.waiting = "true";
    else delete bar.dataset.waiting;
  }
  prepareProgress.hidden = false;
  prepareProgress.max = total;
  prepareProgress.value = Math.min(total, done + partial);
  batch.clock ??= makeProgressClock();

  let activity = "";
  // Only the page's first load downloads the model; workers added later
  // load it from the browser's cache while the others keep upscaling.
  if (loadingModel && !aiBackend) {
    activity = " Loading the AI upscaler (the first use downloads about 36 MB)…";
  } else if (active > 0) {
    const device = output.upscaler === RESIZE_ONLY
      ? ""
      : aiBackend === "webgpu"
        ? " on the GPU"
        : aiBackend === "wasm"
          ? " on the CPU (the GPU is not available to this browser, so this is slower)"
          : "";
    activity = `Working on ${active} ${active === 1 ? "image" : "images"}${device}…`;
  }
  if (slowDownloads > 0) {
    activity = `Scryfall's image server is slow to respond; still waiting on ` +
      `${slowDownloads} ${slowDownloads === 1 ? "scan" : "scans"}. ` +
      "They continue automatically when they arrive.";
  }
  preparedStatus.dataset.kind = slowDownloads > 0 ? "warning" : "info";
  preparedStatus.textContent = activity.trim() ||
    (done < total ? "Waiting for a free worker…" : "Finishing…");
  renderProgressMeta(prepareProgressMeta, {
    done,
    total,
    unit: total === 1 ? "image" : "images",
    details: [
      failed > 0 ? `${failed} failed` : "",
      // Needs one whole image done: early partial progress (a scan still
      // downloading) says little about the pace.
      done > 0 && slowDownloads === 0
        ? estimateRemaining(batch.clock, done + partial, total)
        : "",
    ],
  });
}

// Progress messages can arrive many times a second from several workers, so
// the summary is redrawn at most once per frame.
function scheduleBatchRender(batch) {
  if (batch.renderPending) return;
  batch.renderPending = true;
  window.requestAnimationFrame(() => {
    batch.renderPending = false;
    if (!batch.finished) renderBatchProgress(batch);
  });
}

// The first top-level prepared item (card, double-faced group or placeholder)
// for a card that comes after `cardId` in the card list, or null.
function nextPreparedItem(listOrder, cardId) {
  const position = listOrder.get(cardId);
  return [...preparedResults.children].find((item) => {
    const index = listOrder.get(item.dataset.preparedCardId);
    return index !== undefined && index > position;
  }) || null;
}

// Prepares one face of a batch and puts the result where its placeholder is.
async function prepareBatchJob(job, batch, { stampOptions, copyrightRemoval }, signal) {
  const {
    card,
    query,
    face,
    faceIndex,
    faceCount,
    preparedKey,
    curveMode,
    stampMode,
    copyrightMode,
    container,
    placeholder,
  } = job;
  const { output } = batch;
  const track = (progress) => {
    const previous = batch.running.get(job);
    const since = previous?.phase === progress.phase ? previous.since : performance.now();
    batch.running.set(job, { ...progress, since });
    batch.peakRunning = Math.max(batch.peakRunning, activeJobCount(batch));
    updatePlaceholder(placeholder, progress);
    scheduleBatchRender(batch);
  };

  try {
    const result = await prepareFaceImage({
      card,
      face,
      faceIndex,
      signal,
      output,
      options: {
        stampOptions,
        curveMode,
        stampMode,
        copyrightRemoval,
        copyrightMode,
        faceIndex,
        ...output,
      },
      onStart: () => track({ phase: "starting" }),
      onProgress: (progress) => {
        // The first AI job reveals GPU or CPU; size the pool for it.
        if (progress.backend && progress.backend !== batch.backend) {
          batch.backend = progress.backend;
          imagePool.size = preparedWorkerCount(output, batch.total - batch.completed - batch.failed);
        }
        track(progress);
      },
    });
    if (signal.aborted) return;
    if (result.backend === "wasm") batch.usedCpu = true;
    // An earlier version of this face (other settings) is replaced in place.
    const previous = findPreparedFaces(card.id, faceIndex).filter(
      (article) => article.dataset.preparedImageKey !== preparedKey,
    );
    const wasSelected = previous.some((article) => article.dataset.selected === "true");
    const article = appendPreparedImage(
      card,
      query,
      face,
      faceIndex,
      faceCount,
      result.blob,
      container,
      preparedKey,
      {
        stampOptions,
        output: { ...output, backend: result.backend, aiSkipped: result.aiSkipped },
        curveMode,
        curveEnabled: result.curveEnabled,
        stampMode,
        stampRemoved: result.stampRemoved,
        copyrightRemoval,
        copyrightMode,
        copyrightRemoved: result.copyrightRemoved,
        copyrightAvailable: result.copyrightAvailable,
        insertBefore: placeholder,
        baseKey: result.baseKey,
      },
    );
    placeholder.remove();
    for (const stale of previous) removePreparedArticle(stale);
    removeEmptyFaceGroups();
    if (wasSelected) article.querySelector(".selection-button").applySelection(true);
    batch.completed += 1;
  } catch (error) {
    if (error.name === "AbortError" || signal.aborted) return;
    placeholder.replaceWith(makePreparedError(
      `${card.name || query}${faceCount > 1 ? ` (${faceSideName(faceIndex).toLowerCase()})` : ""}`,
      error,
    ));
    batch.failed += 1;
  } finally {
    batch.running.delete(job);
    scheduleBatchRender(batch);
  }
}

async function prepareAllImages() {
  if (activeController) return;
  const stampOptions = {
    enabled: stampRemovalToggle.checked,
    oval: ovalStampToggle.checked,
    triangle: triangleStampToggle.checked,
  };
  const copyrightRemoval = copyrightRemovalToggle.checked;
  const output = getOutputOptions();
  // Faces that failed last time are tried again below, so their errors go.
  for (const item of preparedResults.querySelectorAll(".error-result")) item.remove();
  removeEmptyFaceGroups();
  const faceGroups = new Map();
  const jobKeys = new Set();
  let retained = 0;
  const jobs = foundCards.flatMap(({ card, query }) => {
    const faces = cardFaces(card);
    const groupKey = faces.length > 1
      ? preparedFaceGroupKey(card, stampOptions, output, copyrightRemoval)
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
        null,
        { removal: copyrightRemoval },
      );
      const curveMode = curveModeOverrides.get(autoKey) || "auto";
      const stampMode = stampModeOverrides.get(autoKey) || "auto";
      const copyrightMode = copyrightModeOverrides.get(autoKey) || "auto";
      const preparedKey = preparedImageKey(
        card,
        face,
        faceIndex,
        stampOptions,
        curveMode,
        stampMode,
        output,
        { removal: copyrightRemoval, mode: copyrightMode },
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
        copyrightMode,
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
    setStatus("Search for cards or add your own art before preparing.", "error");
    return;
  }

  preparedSection.hidden = false;
  activeController = new AbortController();
  const { signal } = activeController;
  cancelButton.hidden = false;

  // Every face gets a placeholder where its image will go, so the list keeps
  // its order however the faces being prepared at once finish: in place of
  // an earlier version of the face, or else in the card list's order.
  const listOrder = new Map(foundCards.map(({ card }, index) => [card.id, index]));
  for (const job of jobs) {
    const previous = findPreparedFaces(job.card.id, job.faceIndex).filter(
      (article) => article.dataset.preparedImageKey !== job.preparedKey,
    );
    job.placeholder = makePreparePlaceholder(job);
    appendPreparedItem(
      job.container,
      job.placeholder,
      null,
      previous[0]?.closest(".double-face-card") ||
        previous[0] ||
        nextPreparedItem(listOrder, job.card.id),
    );
  }
  // After the placeholders, so new double-faced groups' controls are disabled too.
  updateSelectionControls();
  updateQueryCount();

  const batch = {
    output,
    total: jobs.length,
    completed: 0,
    failed: 0,
    usedCpu: false,
    backend: null,
    running: new Map(),
    peakRunning: 0,
    renderPending: false,
    finished: false,
  };
  const startedAt = performance.now();
  imagePool.size = preparedWorkerCount(output, jobs.length);
  renderBatchProgress(batch);
  // Keeps the time left and slow-download notices current between
  // progress messages.
  const ticker = setInterval(() => scheduleBatchRender(batch), 1000);

  const settings = { stampOptions, copyrightRemoval };
  await Promise.allSettled(jobs.map((job) => prepareBatchJob(job, batch, settings, signal)));
  batch.finished = true;
  clearInterval(ticker);
  delete preparedStatus.dataset.kind;

  // Faces left unprepared by cancelling lose their placeholders.
  for (const job of jobs) job.placeholder.remove();
  removeEmptyFaceGroups();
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
  prepareProgress.hidden = true;
  prepareProgressMeta.hidden = true;
  pruneBaseImages();
  updateSelectionControls();
  const { completed, failed } = batch;
  const cpuMessage = batch.usedCpu
    ? " AI upscaling ran on the CPU because the GPU was not available to this browser; " +
      "current Chrome, Edge, Firefox and Safari can use it and are much faster."
    : "";
  if (signal.aborted || failed > 0) updateQueryCount();
  if (signal.aborted) {
    preparedStatus.textContent = `Cancelled. ${completed} prepared, ${failed} failed.`;
  } else if (failed > 0) {
    preparedStatus.textContent =
      `Finished: ${completed} prepared, ${failed} failed.${cpuMessage}`;
  } else {
    if (completed > 0) savePrepareCost(output, (performance.now() - startedAt) / completed);
    const retainedMessage = retained > 0 ? ` ${retained} already prepared.` : "";
    const parallelMessage = batch.peakRunning > 1 ? `, up to ${batch.peakRunning} at a time` : "";
    const backend = output.upscaler === RESIZE_ONLY ? null : aiBackend;
    updateQueryCount();
    preparedStatus.textContent =
      `Finished: ${completed} ${completed === 1 ? "image" : "images"} prepared in ` +
      `${formatDuration(performance.now() - startedAt)}${parallelMessage} ` +
      `(${describeOutput({ ...output, backend })}).${retainedMessage}${cpuMessage}`;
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
      `No card rows found. Rows should look like 4 Lightning Bolt or 1x Sol Ring (CMM) 410.${sanitized.skippedLines.length ? ` ${sanitized.skippedLines.length} line(s) were skipped.` : ""}`,
      "error",
    );
    return;
  }

  const queries = sanitized.queries;
  if (sanitized.type === "deck-list") rememberDeckCopies(sanitized.cards);
  pruneCopies(queries);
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
    searchNotes.push("Copies share one image; their number is kept for printing at home.");
  }
  if (sanitized.duplicateQueries > 0) {
    searchNotes.push(`Removed ${sanitized.duplicateQueries} duplicate search lines.`);
  }
  if (sanitized.setOnlyCount > 0) {
    searchNotes.push(
      `${sanitized.setOnlyCount} name-and-set row(s) have no collector number; verify the selected printing.`,
    );
  }
  if (sanitized.skippedSectionCopies > 0) {
    searchNotes.push(`Left out ${sanitized.skippedSectionCopies} maybeboard card(s).`);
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
    ? new Set(foundCards.filter(({ card }) => !card.custom).map(({ query }) => query))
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
    keepOnlyUploads();
  }
  if (!isResuming) {
    completedQueries.clear();
  }
  updateQueryCount();
  cancelButton.hidden = false;

  let found = completedQueries.size;
  let failed = 0;
  searchMeter.clock = null;
  searchMeter.found = found;
  searchMeter.failed = 0;
  const countResults = () => {
    searchMeter.found = found;
    searchMeter.failed = failed;
    return found + failed;
  };
  let duplicateCards = 0;
  let stopReason = null;
  let cacheHits = 0;
  let batchResults = new Map();
  let batchErrors = new Map();
  let batchStopped = false;
  const matchNotes = new Map();
  let fuzzyMatches = 0;
  let broadSearches = 0;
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
          onRetry: (retry) => showSearchRetry(retry, countResults(), queries.length),
          onProgress: ({ completedQueries }) => {
            setStatus(`Looking up ${batchableQueries.length} set-specific cards in batches…`);
            updateSearchProgress(countResults() + completedQueries, queries.length);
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
      setStatus(`Searching: ${query}`);
      updateSearchProgress(countResults(), queries.length);

      try {
        const scryfallCard = batchResults.has(query)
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
              onRetry: (retry) => showSearchRetry(retry, countResults(), queries.length),
              beforeFetch: waitForScryfallRequest,
              onFuzzyMatch: ({ name }) => {
                fuzzyMatches += 1;
                matchNotes.set(
                  query,
                  `No exact name match for “${query}”; using the closest match, ${name}.`,
                );
              },
              onMultipleMatches: ({ total }) => {
                broadSearches += 1;
                matchNotes.set(
                  query,
                  `This search matched ${total} cards; only the first is used. ` +
                    "Narrow the search to choose a different card.",
                );
              },
            });
        // Art chosen for this exact printing earlier in the visit still applies.
        const card = artOverrides.get(scryfallCard.id) || scryfallCard;
        const duplicateCard = foundCards.find(
          (result) => result.card.id === card.id,
        );
        if (duplicateCard) {
          mergeEntryCopies(duplicateCard, query);
          duplicateCards += 1;
          completedQueries.add(query);
          continue;
        }
        foundCards.push({ card, query, copies: copiesForQuery(query) });
        completedQueries.add(query);
        results.append(makeCardResult(card, query, matchNotes.get(query)));
        found += 1;
        updateSearchProgress(countResults(), queries.length);
      } catch (error) {
        if (error.name === "AbortError") break;
        appendError(query, error);
        failed += 1;
        updateSearchProgress(countResults(), queries.length);
        if (error instanceof ScryfallFetchError) {
          stopReason = error;
          break;
        }
      }
    }
  } finally {
    activeController = null;
    cancelButton.hidden = true;
    updateSearchProgress(0, 0);
    updateQueryCount();
  }

  // Uploads follow the searched cards in list order.
  foundCards = [
    ...foundCards.filter(({ card }) => !card.custom),
    ...foundCards.filter(({ card }) => card.custom),
  ];
  cachedSearchKey = foundCards.some(({ card }) => !card.custom) ? searchKey : null;
  const finalSearchNote =
    searchNote +
    (duplicateCards
      ? ` Removed ${duplicateCards} duplicate resolved ${duplicateCards === 1 ? "card" : "cards"}; each printing is prepared once.`
      : "") +
    (fuzzyMatches
      ? ` ${fuzzyMatches} name(s) had no exact match and used the closest card; check them below.`
      : "") +
    (broadSearches
      ? ` ${broadSearches} search(es) matched several cards and used only the first.`
      : "") +
    (cacheHits ? ` Used ${cacheHits} cached card result(s).` : "") +
    (cacheWarning ? ` ${cacheWarning}` : "");
  if (stopReason instanceof ScryfallFetchError) {
    setStatus(
      `Couldn't reach Scryfall after several tries, so the search stopped. Scryfall may be down for maintenance or busy; check scryfall.com, then click Search to pick up where this left off. ${found} found, ${failed} failed. Click Search to resume the remaining cards.${finalSearchNote}`,
      "error",
    );
  } else if (signal.aborted) {
    setStatus(`Search cancelled. ${found} found, ${failed} failed.${finalSearchNote}`);
  } else if (failed > 0) {
    setStatus(`Finished: ${found} found, ${failed} failed.${finalSearchNote}`, "error");
  } else {
    setStatus(
      `Finished: ${found} ${found === 1 ? "card" : "cards"} found.${finalSearchNote}`,
      sanitized.skippedLines?.length
        ? "error"
        : sanitized.setOnlyCount || fuzzyMatches || broadSearches
          ? "info"
          : "success",
    );
  }
  if (results.childElementCount === 0) appendEmptyState();
  sortResults();
  reconcilePreparedResults(queries);
  // Tiles that were kept may have a new number of copies.
  updateSelectionControls();
}

function invalidateSearchResults() {
  clearRemovalHistory();
  cachedSearchKey = null;
  keepOnlyUploads();
  if (foundCards.length === 0) appendEmptyState();
  updateQueryCount();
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
results.addEventListener("click", (event) => {
  if (!event.target.closest("[data-sample-deck]") || activeController) return;
  queryInput.value = SAMPLE_DECK;
  queryInput.dispatchEvent(new Event("input"));
  searchCards();
});
prepareButton.addEventListener("click", prepareAllImages);
stampRemovalToggle.addEventListener("change", updateQueryCount);
upscalerSelect.addEventListener("change", () => {
  saveOutputSettings();
  updatePrepareSummary();
});
outputDpiSelect.addEventListener("change", () => {
  saveOutputSettings();
  updatePrepareSummary();
});
selectAllButton.addEventListener("click", toggleSelectAllOutputs);
downloadAllButton.addEventListener("click", downloadAllImages);
pdfButton.addEventListener("click", createHomePrintPdf);
for (const control of [pdfPaperSelect, pdfBleedSelect, pdfGuidesSelect]) {
  control.addEventListener("change", saveHomePrintSettings);
}
customArtButton.addEventListener("click", () => customArtInput.click());
customArtInput.addEventListener("change", async () => {
  const files = [...(customArtInput.files || [])];
  customArtInput.value = "";
  if (files.length > 0) await addCustomCards(files);
});
cancelButton.addEventListener("click", () => activeController?.abort());
exportButton.addEventListener("click", exportSearches);
downloadSelectedButton.addEventListener("click", downloadSelectedImages);
function describeDeckImport(imported, source) {
  const count = imported.cards.length;
  const notes = [];
  if (imported.duplicateCopies) {
    notes.push(
      "Copies share one image; their number is kept for printing at home.",
    );
  }
  const nameOnly = imported.cards.filter(({ hasSetCode }) => !hasSetCode).length;
  const setOnly = imported.cards.filter(
    ({ hasSetCode, hasCollectorNumber }) => hasSetCode && !hasCollectorNumber,
  ).length;
  if (nameOnly) {
    notes.push(
      `${nameOnly} ${nameOnly === 1 ? "row has" : "rows have"} no set, so Scryfall's default printing will be used.`,
    );
  }
  if (setOnly) {
    notes.push(
      `${setOnly} ${setOnly === 1 ? "row has" : "rows have"} no collector number; check the printing in the results.`,
    );
  }
  if (imported.skippedSectionCopies) {
    notes.push(`Left out ${imported.skippedSectionCopies} maybeboard ${imported.skippedSectionCopies === 1 ? "card" : "cards"}.`);
  }
  if (imported.skippedLines.length) {
    const sample = imported.skippedLines.slice(0, 2).map((line) => `"${line}"`).join(", ");
    notes.push(
      `Skipped ${imported.skippedLines.length} unrecognized ${imported.skippedLines.length === 1 ? "line" : "lines"} (${sample}${imported.skippedLines.length > 2 ? ", …" : ""}).`,
    );
  }
  return {
    message: `Added ${count} unique ${count === 1 ? "card" : "cards"} from ${source}.${notes.length ? ` ${notes.join(" ")}` : ""}`,
    kind: imported.skippedLines.length ? "error" : nameOnly || setOnly ? "info" : "success",
  };
}

function applyQueryText(text) {
  queryInput.value = text;
  saveSearches();
  invalidateSearchResults();
}

function importDeckText(text, source) {
  const imported = parseDeckText(text);
  if (imported.type !== "deck-list") {
    applyQueryText(text);
    setStatus(`Imported ${source}.`, "success");
    return;
  }
  if (imported.cards.length === 0) {
    throw new Error("No card rows found. Rows should look like 4 Lightning Bolt or 1x Sol Ring (CMM) 410.");
  }
  rememberDeckCopies(imported.cards);
  applyQueryText(imported.cards.map(({ query }) => query).join("\n"));
  const { message, kind } = describeDeckImport(imported, source);
  setStatus(message, kind);
}

async function importDeckFile(file) {
  try {
    importDeckText(await file.text(), file.name);
  } catch (error) {
    setStatus(`Could not import ${file.name}: ${error.message}`, "error");
  }
}

importInput.addEventListener("change", async () => {
  const [file] = importInput.files || [];
  if (!file) return;
  await importDeckFile(file);
  importInput.value = "";
});

// Pasted deck exports (Moxfield, Archidekt, Arena, MTGO, …) are converted
// to one search per card straight away, at the cursor, so the box shows what
// will be searched and anything already typed is left alone.
queryInput.addEventListener("paste", (event) => {
  const text = event.clipboardData?.getData("text/plain");
  if (!text || activeController) return;
  const imported = parseDeckText(text);
  if (imported.type !== "deck-list" || imported.cards.length === 0) return;
  event.preventDefault();
  rememberDeckCopies(imported.cards);
  const queries = imported.cards.map(({ query }) => query).join("\n");
  const { selectionStart, selectionEnd, value } = queryInput;
  const before = value.slice(0, selectionStart);
  const after = value.slice(selectionEnd);
  const lead = before && !before.endsWith("\n") ? "\n" : "";
  const trail = after && !after.startsWith("\n") ? "\n" : "";
  queryInput.setRangeText(`${lead}${queries}${trail}`, selectionStart, selectionEnd, "end");
  queryInput.dispatchEvent(new Event("input"));
  const { message, kind } = describeDeckImport(imported, "your pasted list");
  setStatus(message, kind);
});

// Drop a decklist file onto the card list.
const cardListPanel = queryInput.closest(".panel") || queryInput;
cardListPanel.addEventListener("dragover", (event) => {
  if (activeController || !event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  cardListPanel.classList.add("is-drop-target");
});
cardListPanel.addEventListener("dragleave", (event) => {
  if (!cardListPanel.contains(event.relatedTarget)) {
    cardListPanel.classList.remove("is-drop-target");
  }
});
cardListPanel.addEventListener("drop", async (event) => {
  cardListPanel.classList.remove("is-drop-target");
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length === 0) return;
  event.preventDefault();
  if (activeController) return;
  const images = files.filter(isImageFile);
  if (images.length > 0) await addCustomCards(images);
  else await importDeckFile(files[0]);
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

loadOutputSettings();
loadHomePrintSettings();
loadSearches();
updateSelectionControls();
