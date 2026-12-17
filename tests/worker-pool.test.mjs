import assert from "node:assert/strict";
import test from "node:test";

import { WorkerPool } from "../docs/worker-pool.mjs";

// A stand-in Worker whose jobs the test finishes by hand.
class FakeWorker extends EventTarget {
  received = [];
  terminated = false;

  postMessage(message) {
    this.received.push(message);
  }

  terminate() {
    this.terminated = true;
  }

  get job() {
    return this.received.at(-1);
  }

  reply(data) {
    if (!this.terminated) this.dispatchEvent(new MessageEvent("message", { data }));
  }

  progress(progress) {
    this.reply({ id: this.job.id, type: "progress", progress });
  }

  succeed(result = this.job.n) {
    this.reply({ id: this.job.id, type: "result", ok: true, result });
  }

  failWith(error) {
    this.reply({ id: this.job.id, type: "result", ok: false, error });
  }

  crash(message) {
    this.dispatchEvent(Object.assign(new Event("error", { cancelable: true }), { message }));
  }
}

function makePool(options = {}) {
  const workers = [];
  const pool = new WorkerPool({
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    ...options,
  });
  return { pool, workers };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("runs up to `size` jobs at once and starts queued jobs in order", async () => {
  const { pool, workers } = makePool({ size: 2 });
  const results = [1, 2, 3, 4].map((n) => pool.run({ n }));
  assert.equal(workers.length, 2);
  assert.equal(pool.running, 2);
  assert.equal(pool.queued, 2);
  assert.deepEqual(workers.map((worker) => worker.job.n), [1, 2]);

  workers[1].succeed();
  assert.equal(workers[1].job.n, 3, "a free worker takes the next queued job");
  workers[0].succeed();
  assert.equal(workers[0].job.n, 4);
  workers[0].succeed();
  workers[1].succeed();
  assert.deepEqual(await Promise.all(results), [1, 2, 3, 4]);
  assert.equal(workers.length, 2, "workers are reused rather than recreated");
});

test("reports when a job starts and its progress", async () => {
  const { pool, workers } = makePool({ size: 1 });
  const events = [];
  const first = pool.run({ n: 1 }, { onStart: () => events.push("start 1") });
  const second = pool.run({ n: 2 }, {
    onStart: () => events.push("start 2"),
    onProgress: (progress) => events.push(progress),
  });
  assert.deepEqual(events, ["start 1"]);
  workers[0].succeed();
  workers[0].progress({ phase: "upscaling", completed: 1, total: 2 });
  workers[0].reply({ id: 999, type: "progress", progress: "ignored: another job" });
  workers[0].succeed();
  await Promise.all([first, second]);
  assert.deepEqual(events, ["start 1", "start 2", { phase: "upscaling", completed: 1, total: 2 }]);
});

test("growing starts queued jobs at once; idle workers close when the queue drains", async () => {
  const { pool, workers } = makePool({ size: 1, keepIdle: 1 });
  const results = [1, 2, 3, 4].map((n) => pool.run({ n }));
  assert.equal(workers.length, 1);
  pool.size = 3;
  assert.equal(pool.running, 3);
  assert.deepEqual(workers.map((worker) => worker.job.n), [1, 2, 3]);

  workers[2].succeed();
  assert.equal(workers[2].job.n, 4);
  workers[0].succeed();
  assert.equal(workers[0].terminated, true, "nothing is queued, so an idle worker closes");
  workers[1].succeed();
  assert.equal(workers[1].terminated, true);
  workers[2].succeed();
  assert.equal(workers[2].terminated, false, "one worker stays warm");
  assert.equal(pool.workerCount, 1);
  assert.deepEqual(await Promise.all(results), [1, 2, 3, 4]);
});

test("shrinking lets running jobs finish, then closes the extra workers", async () => {
  const { pool, workers } = makePool({ size: 3 });
  const results = [1, 2, 3, 4, 5].map((n) => pool.run({ n }));
  pool.size = 1;
  workers[0].succeed();
  assert.equal(pool.running, 2, "no new job starts while two are still running");
  assert.equal(workers[0].terminated, true);
  workers[1].succeed();
  assert.equal(pool.running, 1);
  assert.equal(workers[1].terminated, true);
  workers[2].succeed();
  assert.equal(workers[2].job.n, 4);
  workers[2].succeed();
  workers[2].succeed();
  assert.deepEqual(await Promise.all(results), [1, 2, 3, 4, 5]);
  assert.equal(pool.workerCount, 1);
});

test("aborting removes queued jobs and closes the workers of running ones", async () => {
  const { pool, workers } = makePool({ size: 2 });
  const batch = new AbortController();
  const other = pool.run({ n: 0 });
  const results = [1, 2, 3].map((n) =>
    pool.run({ n }, { signal: batch.signal }).catch((error) => error.name));
  assert.deepEqual(workers.map((worker) => worker.job.n), [0, 1]);

  batch.abort();
  assert.deepEqual(await Promise.all(results), ["AbortError", "AbortError", "AbortError"]);
  assert.equal(workers[0].terminated, false, "a job from another batch keeps running");
  assert.equal(workers[1].terminated, true);
  await tick();
  assert.equal(workers.length, 2, "no worker is started for the cancelled jobs");
  workers[0].succeed();
  assert.equal(await other, 0);
  await assert.rejects(pool.run({ n: 9 }, { signal: batch.signal }), { name: "AbortError" });
});

test("a failed job rejects with the worker's message and the worker is reused", async () => {
  const { pool, workers } = makePool({ size: 1 });
  const failed = pool.run({ n: 1 });
  const next = pool.run({ n: 2 });
  workers[0].failWith("Could not load original card image (404).");
  await assert.rejects(failed, { message: "Could not load original card image (404)." });
  workers[0].succeed();
  assert.equal(await next, 2);
  assert.equal(workers.length, 1);
});

test("a crashed worker fails only its job and is replaced", async () => {
  const { pool, workers } = makePool({ size: 1 });
  const crashed = pool.run({ n: 1 });
  const next = pool.run({ n: 2 });
  workers[0].crash("out of memory");
  await assert.rejects(crashed, { message: "out of memory" });
  assert.equal(workers[0].terminated, true);
  assert.equal(workers[1].job.n, 2);
  workers[1].succeed();
  assert.equal(await next, 2);
});

test("a job that stops sending messages fails after the stall timeout", async () => {
  const { pool, workers } = makePool({ size: 1, stallTimeoutMs: 30, stallMessage: "stalled" });
  const stalled = pool.run({ n: 1 });
  const next = pool.run({ n: 2 });
  await assert.rejects(stalled, { message: "stalled" });
  assert.equal(workers[0].terminated, true);
  workers[1].progress({ phase: "upscaling" });
  workers[1].succeed();
  assert.equal(await next, 2);
});

test("terminate cancels everything and closes every worker", async () => {
  const { pool, workers } = makePool({ size: 2 });
  const results = [1, 2, 3].map((n) => pool.run({ n }).catch((error) => error.name));
  pool.terminate();
  assert.deepEqual(await Promise.all(results), ["AbortError", "AbortError", "AbortError"]);
  assert.ok(workers.every((worker) => worker.terminated));
  assert.equal(pool.workerCount, 0);
});
