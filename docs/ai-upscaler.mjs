// Real-ESRGAN super-resolution in the browser through ONNX Runtime Web.
// The model runs on the GPU through WebGPU when the browser offers it, and on
// the CPU (WebAssembly) otherwise. Images are processed in overlapping tiles
// so that GPU memory stays bounded and tile seams are invisible.

const ORT_MODULE_URL = new URL(
  "./vendor/onnxruntime-web/ort.webgpu.bundle.min.mjs",
  import.meta.url,
).href;
const ORT_WASM_URL = new URL(
  "./vendor/onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm",
  import.meta.url,
).href;

export const AI_UPSCALERS = {
  "realesr-general-x4v3": {
    label: "Real-ESRGAN general",
    file: "./models/realesr-general-x4v3.onnx",
    scale: 4,
  },
  "realesr-animevideov3": {
    label: "Real-ESRGAN illustration",
    file: "./models/realesr-animevideov3.onnx",
    scale: 4,
  },
};
export const DEFAULT_UPSCALER = "realesr-general-x4v3";

// Each output pixel of these models depends on a 34-pixel neighbourhood;
// 16 pixels of real (or mirrored) context per side hides tile boundaries.
const TILE_OVERLAP = 16;
const MAX_TILE_SIZE = { webgpu: 384, wasm: 256 };

function reflect(index, length) {
  if (length === 1) return 0;
  while (index < 0 || index >= length) {
    index = index < 0 ? -index : 2 * length - 2 - index;
  }
  return index;
}

export function planTiles(width, height, { maxTileSize = 384, overlap = TILE_OVERLAP } = {}) {
  const maxCore = Math.max(1, maxTileSize - overlap * 2);
  const columns = Math.ceil(width / maxCore);
  const rows = Math.ceil(height / maxCore);
  const tiles = [];
  for (let row = 0; row < rows; row += 1) {
    const y = Math.floor((row * height) / rows);
    const tileHeight = Math.floor(((row + 1) * height) / rows) - y;
    for (let column = 0; column < columns; column += 1) {
      const x = Math.floor((column * width) / columns);
      const tileWidth = Math.floor(((column + 1) * width) / columns) - x;
      tiles.push({ x, y, width: tileWidth, height: tileHeight });
    }
  }
  // Every tile is fed to the model at one fixed size, so the GPU compiles its
  // shaders once per card rather than once per tile shape.
  return {
    inputWidth: Math.ceil(width / columns) + overlap * 2,
    inputHeight: Math.ceil(height / rows) + overlap * 2,
    overlap,
    tiles,
  };
}

function fillTileInput(input, source, tile, plan) {
  const { inputWidth, inputHeight, overlap } = plan;
  const plane = inputWidth * inputHeight;
  for (let y = 0; y < inputHeight; y += 1) {
    const sourceY = reflect(tile.y - overlap + y, source.height);
    for (let x = 0; x < inputWidth; x += 1) {
      const sourceX = reflect(tile.x - overlap + x, source.width);
      const offset = (sourceY * source.width + sourceX) * 4;
      const index = y * inputWidth + x;
      input[index] = source.data[offset] / 255;
      input[plane + index] = source.data[offset + 1] / 255;
      input[plane * 2 + index] = source.data[offset + 2] / 255;
    }
  }
}

function writeTileOutput(output, outputWidth, result, tile, plan, scale) {
  const resultWidth = plan.inputWidth * scale;
  const plane = resultWidth * plan.inputHeight * scale;
  const margin = plan.overlap * scale;
  for (let y = 0; y < tile.height * scale; y += 1) {
    const resultRow = (margin + y) * resultWidth + margin;
    const outputRow = (tile.y * scale + y) * outputWidth + tile.x * scale;
    for (let x = 0; x < tile.width * scale; x += 1) {
      const index = resultRow + x;
      const target = (outputRow + x) * 4;
      // Uint8ClampedArray rounds and clamps the model's 0-1 floats.
      output[target] = result[index] * 255;
      output[target + 1] = result[plane + index] * 255;
      output[target + 2] = result[plane * 2 + index] * 255;
      output[target + 3] = 255;
    }
  }
}

// Upscales RGBA pixels with `runTile(input, width, height)`, which receives a
// planar RGB Float32Array in 0-1 and returns one `scale` times larger.
export async function upscaleTiled(
  source,
  runTile,
  { scale = 4, maxTileSize = 384, overlap = TILE_OVERLAP, onProgress } = {},
) {
  const plan = planTiles(source.width, source.height, { maxTileSize, overlap });
  const width = source.width * scale;
  const height = source.height * scale;
  const data = new Uint8ClampedArray(width * height * 4);
  const input = new Float32Array(plan.inputWidth * plan.inputHeight * 3);
  onProgress?.({ completed: 0, total: plan.tiles.length });
  for (const [index, tile] of plan.tiles.entries()) {
    fillTileInput(input, source, tile, plan);
    const result = await runTile(input, plan.inputWidth, plan.inputHeight);
    writeTileOutput(data, width, result, tile, plan, scale);
    onProgress?.({ completed: index + 1, total: plan.tiles.length });
  }
  return { width, height, data };
}

// ONNX Runtime's shaders name the same array type twice, for example
// `alias input_indices_t = array<u32, 6>` and `alias output_indices_t =
// array<u32, 6>`. WGSL treats these as one type, but Firefox on macOS turns
// them into two incompatible Metal structs and rejects the shader, so the model
// would fall back to the much slower CPU. Pointing the later aliases at the
// first one means the same thing in every browser and compiles in Firefox.
export function mergeArrayAliases(code) {
  const firstAlias = new Map();
  return code.replace(
    /^([ \t]*alias\s+(\w+)\s*=\s*)(array<[^;]+>)(\s*;)/gm,
    (match, start, name, type, end) => {
      const key = type.replace(/\s/g, "");
      if (firstAlias.has(key)) return start + firstAlias.get(key) + end;
      firstAlias.set(key, name);
      return match;
    },
  );
}

let shadersPatched = false;

function patchShaderCompilation() {
  const prototype = globalThis.GPUDevice?.prototype;
  if (shadersPatched || !prototype) return;
  shadersPatched = true;
  const createShaderModule = prototype.createShaderModule;
  prototype.createShaderModule = function (descriptor) {
    return createShaderModule.call(this, {
      ...descriptor,
      code: mergeArrayAliases(descriptor.code),
    });
  };
}

let ortPromise = null;
const sessions = new Map();

function loadOrt() {
  patchShaderCompilation();
  ortPromise ??= import(ORT_MODULE_URL).then((ort) => {
    ort.env.wasm.wasmPaths = { wasm: ORT_WASM_URL };
    // GitHub Pages cannot enable cross-origin isolation, which threads need.
    if (!globalThis.crossOriginIsolated) ort.env.wasm.numThreads = 1;
    ort.env.logLevel = "error";
    return ort;
  }).catch((error) => {
    ortPromise = null;
    throw new Error(`Could not load the AI upscaler runtime: ${error.message}`);
  });
  return ortPromise;
}

async function runSession(ort, session, input, width, height) {
  const tensor = new ort.Tensor("float32", input, [1, 3, height, width]);
  try {
    const results = await session.run({ [session.inputNames[0]]: tensor });
    return results[session.outputNames[0]].data;
  } finally {
    tensor.dispose?.();
  }
}

async function createSession(modelId) {
  const model = AI_UPSCALERS[modelId];
  const ort = await loadOrt();
  const response = await fetch(new URL(model.file, import.meta.url));
  if (!response.ok) {
    throw new Error(`Could not download the ${model.label} model (${response.status}).`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());

  let gpuError = null;
  if (globalThis.navigator?.gpu) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ["webgpu"],
      });
      // Some GPUs only fail once work is submitted, so prove the device works.
      await runSession(ort, session, new Float32Array(3 * 16 * 16), 16, 16);
      return { ort, session, backend: "webgpu" };
    } catch (error) {
      gpuError = error;
      console.warn("AI upscaling could not use the GPU; using the CPU instead.", error);
    }
  }
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ["wasm"],
  });
  return { ort, session, backend: "wasm", gpuError };
}

function getSession(modelId) {
  if (!sessions.has(modelId)) {
    sessions.set(
      modelId,
      createSession(modelId).catch((error) => {
        sessions.delete(modelId);
        throw error;
      }),
    );
  }
  return sessions.get(modelId);
}

export async function aiUpscale(source, modelId, { onProgress } = {}) {
  const model = AI_UPSCALERS[modelId];
  if (!model) throw new Error(`Unknown upscaler: ${modelId}.`);
  if (!sessions.has(modelId)) onProgress?.({ phase: "loading-model", model: modelId });
  const { ort, session, backend } = await getSession(modelId);
  const result = await upscaleTiled(
    source,
    (input, width, height) => runSession(ort, session, input, width, height),
    {
      scale: model.scale,
      maxTileSize: MAX_TILE_SIZE[backend],
      onProgress: (progress) => onProgress?.({ phase: "upscaling", backend, ...progress }),
    },
  );
  return { ...result, backend, scale: model.scale };
}
