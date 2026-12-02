import { extendAndUpscale } from "./image-processing.js?v=37";

self.addEventListener("message", async (event) => {
  try {
    const { imageUrl, card, stampOptions } = event.data;
    const canvas = await extendAndUpscale(imageUrl, card, {
      stampOptions,
    });
    const blob = await canvas.convertToBlob({ type: "image/png" });
    self.postMessage({
      ok: true,
      blob,
    });
  } catch (error) {
    self.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
