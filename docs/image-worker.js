import { applyCardMasks, prepareCardImage } from "./image-processing.js?v=72";

// The page runs a pool of these workers (worker-pool.mjs) to prepare several
// cards at once. Each worker keeps its AI model and GPU shaders loaded
// between cards, and is given one job at a time; cancelling a job terminates
// the worker running it.
//   { type: "prepare", imageUrl, card, options }: the full pipeline.
//   { type: "mask", baseBlob, card, maskInfo, options }: only the curve,
//     stamp and copyright options, on an image a "prepare" job already upscaled.
self.addEventListener("message", async (event) => {
  const { id, type = "prepare", card, options } = event.data;
  try {
    const result = type === "mask"
      ? await applyCardMasks(event.data.baseBlob, card, event.data.maskInfo, options)
      : await prepareCardImage(event.data.imageUrl, card, {
          ...options,
          onProgress: (progress) => self.postMessage({ id, type: "progress", progress }),
        });
    self.postMessage({ id, type: "result", ok: true, result });
  } catch (error) {
    self.postMessage({
      id,
      type: "result",
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
