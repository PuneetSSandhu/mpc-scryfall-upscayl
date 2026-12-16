import { applyCardMasks, prepareCardImage } from "./image-processing.js?v=65";

// One long-lived worker prepares every card, so the AI model and its GPU
// shaders load once per page instead of once per image. Jobs arrive one at a
// time; cancelling a job terminates the worker.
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
