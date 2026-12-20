// How many card faces to prepare at once. Each worker runs the whole
// pipeline for one face (download, bleed, upscale, resample, PNG encode), so
// several workers overlap one card's CPU stages with another's AI pass.
//
// - WebGPU: the GPU is the bottleneck, so a second worker mainly fills the
//   GPU's idle time while the first resamples and encodes. More workers would
//   only compete for the same GPU and its memory.
// - CPU (WebAssembly): GitHub Pages cannot enable cross-origin isolation, so
//   ONNX Runtime runs single-threaded and one worker uses one core. Separate
//   workers are the only way to use more cores.
// - Standard resize: short jobs dominated by download and PNG encoding.
//
// Each worker holds a 4x-upscaled card and the print image in memory, so the
// count is also limited by the device's memory at the chosen DPI.

import { outputSize } from "./print-geometry.mjs?v=4";

export const MAX_GPU_WORKERS = 2;
export const MAX_CPU_WORKERS = 4;
// Share of the device's memory the workers together may use.
const MEMORY_SHARE = 0.4;
// Browsers that do not report memory are assumed to have this much (GB).
const ASSUMED_MEMORY_GB = 4;
// Mobile browsers close tabs well before using the whole device's memory.
const MOBILE_MEMORY_GB = 1;

// Rough peak memory of one worker in MB: the AI runtime and its 4x image
// (about 210 MB together), plus roughly four copies of the print image while
// it is resampled, finished and encoded (16 bytes per output pixel).
export function workerMemoryMb({ ai, dpi }) {
  const { width, height } = outputSize(dpi);
  return (ai ? 210 : 30) + (width * height * 16) / 1e6;
}

// `backend` is where the AI model runs ("webgpu" or "wasm"), or null while
// unknown: one worker then finds out before more are started.
export function planWorkerCount({
  ai = true,
  backend = null,
  dpi,
  jobs = Infinity,
  hardwareConcurrency,
  deviceMemory,
  mobile = false,
  threadedWasm = false,
} = {}) {
  if (!(jobs > 1)) return 1;
  const cores = hardwareConcurrency > 0 ? hardwareConcurrency : 4;
  // Leave a core or two for the page itself and the browser.
  const spareCores = Math.max(1, cores - 2);

  let limit;
  if (!ai) {
    limit = Math.min(MAX_CPU_WORKERS, Math.max(2, spareCores));
  } else if (backend === "webgpu") {
    limit = MAX_GPU_WORKERS;
  } else if (backend === "wasm") {
    // Multi-threaded WebAssembly already spreads one card over several cores.
    limit = threadedWasm ? 2 : Math.min(MAX_CPU_WORKERS, spareCores);
  } else {
    limit = 1;
  }

  const memoryGb = mobile ? MOBILE_MEMORY_GB : deviceMemory > 0 ? deviceMemory : ASSUMED_MEMORY_GB;
  const byMemory = Math.floor((memoryGb * 1024 * MEMORY_SHARE) / workerMemoryMb({ ai, dpi }));
  return Math.max(1, Math.min(limit, byMemory, jobs));
}
