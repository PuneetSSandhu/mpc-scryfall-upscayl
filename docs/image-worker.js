import { extendAndUpscale } from "./image-processing.js?v=54";

self.addEventListener("message", async (event) => {
  try {
    const {
      imageUrl,
      card,
      stampOptions,
      curveMode,
      stampMode,
      faceIndex,
    } = event.data;
    const canvas = await extendAndUpscale(imageUrl, card, {
      stampOptions,
      curveMode,
      stampMode,
      faceIndex,
    });
    const blob = await canvas.convertToBlob({ type: "image/png" });
    self.postMessage({
      ok: true,
      blob,
      curveEnabled: canvas.curveEnabled,
      stampRemoved: canvas.stampRemoved,
    });
  } catch (error) {
    self.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
