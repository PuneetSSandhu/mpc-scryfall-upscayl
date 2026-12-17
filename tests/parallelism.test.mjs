import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_CPU_WORKERS,
  MAX_GPU_WORKERS,
  planWorkerCount,
  workerMemoryMb,
} from "../docs/parallelism.mjs";

const desktop = { hardwareConcurrency: 8, deviceMemory: 8, dpi: 600, jobs: 50 };

test("uses one worker until the AI backend is known", () => {
  assert.equal(planWorkerCount({ ...desktop, ai: true, backend: null }), 1);
});

test("runs two faces at once on the GPU", () => {
  assert.equal(planWorkerCount({ ...desktop, backend: "webgpu" }), MAX_GPU_WORKERS);
  assert.equal(
    planWorkerCount({ ...desktop, hardwareConcurrency: 32, backend: "webgpu" }),
    MAX_GPU_WORKERS,
  );
});

test("on the CPU, uses spare cores up to the cap", () => {
  const cpu = (hardwareConcurrency) =>
    planWorkerCount({ ...desktop, hardwareConcurrency, backend: "wasm" });
  assert.equal(cpu(2), 1);
  assert.equal(cpu(4), 2);
  assert.equal(cpu(6), 4);
  assert.equal(cpu(16), MAX_CPU_WORKERS);
  // Without a core count, four cores are assumed.
  assert.equal(cpu(undefined), 2);
});

test("multi-threaded WebAssembly needs fewer workers", () => {
  assert.equal(planWorkerCount({ ...desktop, backend: "wasm", threadedWasm: true }), 2);
});

test("standard resize runs at least two at once", () => {
  assert.equal(planWorkerCount({ ...desktop, ai: false, hardwareConcurrency: 2 }), 2);
  assert.equal(planWorkerCount({ ...desktop, ai: false, hardwareConcurrency: 12 }), MAX_CPU_WORKERS);
});

test("never plans more workers than jobs", () => {
  assert.equal(planWorkerCount({ ...desktop, backend: "wasm", jobs: 3 }), 3);
  assert.equal(planWorkerCount({ ...desktop, backend: "webgpu", jobs: 1 }), 1);
  assert.equal(planWorkerCount({ ...desktop, backend: "webgpu", jobs: 0 }), 1);
});

test("limits workers by memory at high DPI and on mobile", () => {
  assert.ok(workerMemoryMb({ ai: true, dpi: 1200 }) > workerMemoryMb({ ai: true, dpi: 600 }));
  assert.ok(workerMemoryMb({ ai: false, dpi: 600 }) < workerMemoryMb({ ai: true, dpi: 600 }));
  const cpu1200 = { ...desktop, backend: "wasm", dpi: 1200, hardwareConcurrency: 16 };
  assert.equal(planWorkerCount({ ...cpu1200, deviceMemory: 2 }), 1);
  assert.equal(planWorkerCount({ ...cpu1200, deviceMemory: 4 }), 3);
  assert.equal(planWorkerCount({ ...cpu1200, deviceMemory: 8 }), MAX_CPU_WORKERS);
  assert.equal(planWorkerCount({ ...desktop, backend: "webgpu", mobile: true }), 1);
  assert.equal(planWorkerCount({ ...desktop, ai: false, mobile: true }), MAX_CPU_WORKERS);
});
