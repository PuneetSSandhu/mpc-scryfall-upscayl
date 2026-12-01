"use strict";

import { extendAndUpscale } from "./image-processing.js?v=8";

const STORAGE_KEY = "mpc-scryfall-library-searches-v1";
const API_ROOT = "https://api.scryfall.com";
const RATE_LIMIT_DELAY_MS = 110;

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
const preparedSection = document.querySelector("#prepared-section");
const preparedStatus = document.querySelector("#prepared-status");
const preparedResults = document.querySelector("#prepared-results");
const selectionCount = document.querySelector("#selection-count");
const selectAllButton = document.querySelector("#select-all-button");
const downloadAllButton = document.querySelector("#download-all-button");
const downloadSelectedButton = document.querySelector("#download-selected-button");

let activeController = null;
let foundCards = [];
const outputUrls = new Set();
const selectedOutputs = new Map();

function updateSelectionControls() {
  const count = selectedOutputs.size;
  const total = preparedResults.querySelectorAll(".selection-button").length;
  selectionCount.textContent = `${count} selected`;
  const allSelected = total > 0 && count === total;
  selectAllButton.textContent = allSelected ? "Deselect all" : "Select all";
  selectAllButton.disabled = total === 0 || activeController !== null;
  downloadAllButton.disabled = total === 0 || activeController !== null;
  downloadSelectedButton.disabled = count === 0;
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
}

function setStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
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

function makeSearchUrl(query) {
  const path = /[:=]/.test(query) ? "/cards/search" : "/cards/named";
  const params = new URLSearchParams();
  params.set(path.endsWith("/search") ? "q" : "exact", query);
  if (path.endsWith("/search")) params.set("unique", "cards");
  return `${API_ROOT}${path}?${params.toString()}`;
}

async function findCard(query, signal) {
  const response = await fetch(makeSearchUrl(query), {
    headers: { Accept: "application/json" },
    signal,
  });

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Scryfall returned an unreadable response (${response.status}).`);
  }

  if (!response.ok) {
    throw new Error(data.details || `Scryfall request failed (${response.status}).`);
  }

  if (data.object === "list") {
    const firstCard = data.data?.[0];
    if (!firstCard) throw new Error("Scryfall returned no matching cards.");
    return firstCard;
  }

  return data;
}

function cardFaces(card) {
  if (Array.isArray(card.card_faces) && card.layout !== "split") {
    return card.card_faces
      .map((face, index) => ({
        face,
        label: card.card_faces.length > 1 ? `Face ${index + 1}` : "",
      }))
      .filter(({ face }) => face.image_uris?.png || face.image_uris?.large);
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

function makeCardResult(card, query) {
  const article = document.createElement("article");
  article.className = "card-result";

  const header = document.createElement("header");
  header.className = "card-result-header";
  appendText(header, "h3", "", card.name || query);
  appendText(
    header,
    "p",
    "",
    `${card.set_name || card.set?.toUpperCase() || "Unknown set"} · ${card.collector_number || "—"}`,
  );
  article.append(header);

  const faces = cardFaces(card);
  if (faces.length === 0) {
    appendText(article, "p", "face-label", "Scryfall did not provide an image for this card.");
  }

  for (const { face, label } of faces) {
    const facePanel = document.createElement("div");
    facePanel.className = "face-panel";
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
  selectedOutputs.clear();
  preparedResults.replaceChildren();
  preparedSection.hidden = true;
  preparedStatus.textContent = "";
  updateSelectionControls();
}

function safeFileName(value) {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function makeOutputName(card, faceIndex, faceCount) {
  const cardName = (card.name || "card").replaceAll("//", "&");
  const facePart = faceCount > 1 ? `#face${faceIndex + 1}` : "";
  return safeFileName(
    `${cardName}#${(card.set || "unknown").toUpperCase()}#${card.collector_number || "card"}` +
      `${facePart}#cornerart-edge-v7.png`,
  );
}

function appendPreparedImage(card, query, face, faceIndex, faceCount, blob) {
  const url = URL.createObjectURL(blob);
  outputUrls.add(url);
  const fileName = makeOutputName(card, faceIndex, faceCount);
  const imageName = face.name || card.name;

  const article = document.createElement("article");
  article.className = "card-result";
  const header = document.createElement("header");
  header.className = "card-result-header";
  const faceTitle = faceCount > 1 ? ` — Face ${faceIndex + 1}` : "";
  appendText(header, "h3", "", `${card.name || query}${faceTitle}`);
  appendText(
    header,
    "p",
    "",
    `${card.set_name || card.set?.toUpperCase() || "Unknown set"} · ${card.collector_number || "—"}`,
  );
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

  const footer = document.createElement("footer");
  footer.className = "card-result-footer";
  appendText(footer, "span", "", artistCredit);
  const selectButton = document.createElement("button");
  selectButton.className = "button button-secondary selection-button";
  selectButton.type = "button";
  selectButton.textContent = "Select";
  selectButton.setAttribute("aria-label", `Select ${imageName} for download`);
  selectButton.setAttribute("aria-pressed", "false");
  selectButton.addEventListener("click", () => {
    if (selectedOutputs.has(url)) {
      selectedOutputs.delete(url);
      selectButton.textContent = "Select";
      selectButton.setAttribute("aria-label", `Select ${imageName} for download`);
      selectButton.setAttribute("aria-pressed", "false");
      article.removeAttribute("data-selected");
    } else {
      selectedOutputs.set(url, fileName);
      selectButton.textContent = "Selected";
      selectButton.setAttribute("aria-label", `Remove ${imageName} from selection`);
      selectButton.setAttribute("aria-pressed", "true");
      article.dataset.selected = "true";
    }
    updateSelectionControls();
  });
  footer.append(selectButton);
  const download = document.createElement("a");
  download.href = url;
  download.download = fileName;
  download.textContent = "Download PNG";
  footer.append(download);
  article.append(footer);
  preparedResults.append(article);
  updateSelectionControls();
}

function downloadSelectedImages() {
  const selected = [...selectedOutputs.entries()];
  if (selected.length === 0) return;

  requestDownloads(selected, `selected ${selected.length} ${selected.length === 1 ? "item" : "items"}`);
}

function downloadAllImages() {
  const all = [...preparedResults.querySelectorAll(".card-result a[download]")].map(
    (link) => [link.href, link.download],
  );
  if (all.length === 0) return;

  requestDownloads(all, `all ${all.length} prepared ${all.length === 1 ? "image" : "images"}`);
}

function requestDownloads(downloads, description) {
  for (const [url, fileName] of downloads) {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  }

  preparedStatus.textContent =
    `Requested downloads for ${description}. ` +
    "Allow multiple downloads if your browser prompts.";
}

function appendPreparedError(label, error) {
  const item = document.createElement("article");
  item.className = "error-result";
  appendText(item, "strong", "", `Could not prepare: ${label}`);
  appendText(item, "p", "", error.message || String(error));
  preparedResults.append(item);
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

function processImageInBrowser(imageUrl, card, signal, stampOptions) {
  if (typeof Worker !== "function" || typeof OffscreenCanvas !== "function") {
    return extendAndUpscale(imageUrl, card, {
      signal,
      stampOptions,
    }).then(canvasToBlob);
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./image-worker.js?v=8", import.meta.url), {
      type: "module",
    });
    let settled = false;
    const cleanup = () => {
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
        if (event.data.ok) finish(resolve, event.data.blob);
        else finish(reject, new Error(event.data.error));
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
    else worker.postMessage({ imageUrl, card, stampOptions });
  });
}

function yieldToBrowser() {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function prepareAllImages() {
  if (activeController) return;
  const jobs = foundCards.flatMap(({ card, query }) =>
    cardFaces(card).map(({ face }, faceIndex, faces) => ({
      card,
      query,
      face,
      faceIndex,
      faceCount: faces.length,
    })),
  );
  if (jobs.length === 0) {
    setStatus("Search for cards with images before preparing them.", "error");
    return;
  }

  clearPreparedResults();
  preparedSection.hidden = false;
  const stampOptions = {
    enabled: stampRemovalToggle.checked,
    oval: ovalStampToggle.checked,
    triangle: triangleStampToggle.checked,
  };
  activeController = new AbortController();
  const { signal } = activeController;
  cancelButton.hidden = false;
  updateSelectionControls();
  updateQueryCount();

  let completed = 0;
  let failed = 0;
  for (let index = 0; index < jobs.length; index += 1) {
    if (signal.aborted) break;
    const { card, query, face, faceIndex, faceCount } = jobs[index];
    preparedStatus.textContent =
      `Preparing ${index + 1} of ${jobs.length}: ${face.name || card.name}`;
    await yieldToBrowser();

    try {
      const imageUrl = face.image_uris?.png || face.image_uris?.large;
      if (!imageUrl) throw new Error("Scryfall did not provide an original image.");
      const blob = await processImageInBrowser(
        imageUrl,
        card,
        signal,
        stampOptions,
      );
      if (signal.aborted) break;
      appendPreparedImage(card, query, face, faceIndex, faceCount, blob);
      completed += 1;
    } catch (error) {
      if (error.name === "AbortError") break;
      appendPreparedError(
        `${card.name || query}${faceCount > 1 ? ` (face ${faceIndex + 1})` : ""}`,
        error,
      );
      failed += 1;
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
    preparedStatus.textContent =
      `Finished: ${completed} ${completed === 1 ? "image" : "images"} prepared.`;
  }
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const timeoutId = window.setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const onAbort = () => {
      window.clearTimeout(timeoutId);
      cleanup();
      reject(new DOMException("Search cancelled.", "AbortError"));
    };
    signal.addEventListener(
      "abort",
      onAbort,
      { once: true },
    );
    if (signal.aborted) onAbort();
  });
}

async function searchCards() {
  if (activeController) return;
  const queries = getQueries();
  if (queries.length === 0) {
    setStatus("Enter at least one card name or Scryfall search.", "error");
    return;
  }

  activeController = new AbortController();
  const { signal } = activeController;
  foundCards = [];
  clearPreparedResults();
  results.replaceChildren();
  updateQueryCount();
  cancelButton.hidden = false;

  let found = 0;
  let failed = 0;
  setStatus(`Searching 0 of ${queries.length}…`);

  try {
    for (let index = 0; index < queries.length; index += 1) {
      if (signal.aborted) break;
      const query = queries[index];
      setStatus(`Searching ${index + 1} of ${queries.length}: ${query}`);

      try {
        const card = await findCard(query, signal);
        foundCards.push({ card, query });
        results.append(makeCardResult(card, query));
        found += 1;
      } catch (error) {
        if (error.name === "AbortError") break;
        appendError(query, error);
        failed += 1;
      }

      if (index < queries.length - 1 && !signal.aborted) {
        try {
          await delay(RATE_LIMIT_DELAY_MS, signal);
        } catch (error) {
          if (error.name !== "AbortError") throw error;
          break;
        }
      }
    }
  } finally {
    activeController = null;
    cancelButton.hidden = true;
    updateQueryCount();
  }

  if (signal.aborted) {
    setStatus(`Search cancelled. ${found} found, ${failed} failed.`);
  } else if (failed > 0) {
    setStatus(`Finished: ${found} found, ${failed} failed.`, "error");
  } else {
    setStatus(`Finished: ${found} ${found === 1 ? "card" : "cards"} found.`, "success");
  }
  if (found === 0 && failed === 0) appendEmptyState();
}

function invalidateSearchResults() {
  foundCards = [];
  results.replaceChildren();
  appendEmptyState();
  clearPreparedResults();
  setStatus("Search list changed. Search again to refresh the results.");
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
    queryInput.value = await file.text();
    saveSearches();
    invalidateSearchResults();
    setStatus(`Imported ${file.name}.`, "success");
  } catch (error) {
    setStatus(`Could not read the selected file: ${error.message}`, "error");
  } finally {
    importInput.value = "";
  }
});

window.addEventListener("beforeunload", () => {
  for (const url of outputUrls) URL.revokeObjectURL(url);
});

loadSearches();
updateSelectionControls();
