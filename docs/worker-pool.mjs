// Runs jobs on a pool of identical workers, one job per worker at a time.
// Jobs wait in a queue and start in order as workers become free. A worker
// that is cancelled, crashes or stops responding is terminated and replaced,
// so one bad job never holds up the rest.
//
// Messages follow image-worker.js: a job is posted as { id, ...message }; the
// worker replies { id, type: "progress", progress } any number of times, then
// { id, type: "result", ok, result } or { id, type: "result", ok: false, error }.

const abortError = () => new DOMException("Image processing cancelled.", "AbortError");

export class WorkerPool {
  #createWorker;
  #size;
  #keepIdle;
  #stallTimeoutMs;
  #stallMessage;
  #slots = [];
  #queue = [];
  #nextId = 1;

  // `size` is how many jobs may run at once. When the queue empties, idle
  // workers beyond `keepIdle` are closed to free their memory; the ones kept
  // stay warm (an AI worker keeps its model loaded). A job whose worker sends
  // nothing for `stallTimeoutMs` fails with `stallMessage` (0 waits forever).
  constructor({
    createWorker,
    size = 1,
    keepIdle = 1,
    stallTimeoutMs = 0,
    stallMessage = "The worker stopped responding.",
  }) {
    this.#createWorker = createWorker;
    this.#size = WorkerPool.#validSize(size);
    this.#keepIdle = Math.max(0, keepIdle);
    this.#stallTimeoutMs = stallTimeoutMs;
    this.#stallMessage = stallMessage;
  }

  static #validSize(size) {
    return Math.max(1, Math.floor(size) || 1);
  }

  get size() {
    return this.#size;
  }

  // Resizing applies at once: growing starts queued jobs on new workers;
  // shrinking lets running jobs finish and closes the extra workers after.
  set size(size) {
    this.#size = WorkerPool.#validSize(size);
    this.#pump();
    this.#trim();
  }

  get workerCount() {
    return this.#slots.length;
  }

  get running() {
    return this.#slots.filter((slot) => slot.job).length;
  }

  get queued() {
    return this.#queue.length;
  }

  // Resolves with the worker's result. `onStart()` is called when a worker
  // takes the job and `onProgress(progress)` for each progress message.
  // Aborting `signal` removes a queued job, or terminates the job's worker.
  run(message, { signal, onStart, onProgress } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const job = {
        id: this.#nextId,
        message,
        signal,
        onStart,
        onProgress,
        resolve,
        reject,
        slot: null,
        timer: null,
        settled: false,
      };
      this.#nextId += 1;
      job.onAbort = () => this.#abort(job);
      signal?.addEventListener("abort", job.onAbort, { once: true });
      this.#queue.push(job);
      this.#pump();
    });
  }

  // Cancels every job and closes every worker.
  terminate() {
    for (const job of this.#queue.splice(0)) this.#settle(job, job.reject, abortError());
    for (const slot of [...this.#slots]) {
      if (slot.job) this.#settle(slot.job, slot.job.reject, abortError());
      this.#remove(slot);
    }
  }

  #pump() {
    while (this.#queue.length > 0 && this.running < this.#size) {
      let slot = this.#slots.find((candidate) => !candidate.job);
      if (!slot) {
        try {
          slot = this.#spawn();
        } catch (error) {
          const job = this.#queue.shift();
          this.#settle(job, job.reject, error);
          continue;
        }
      }
      this.#start(slot, this.#queue.shift());
    }
  }

  #spawn() {
    const slot = { worker: this.#createWorker(), job: null };
    slot.worker.addEventListener("message", (event) => this.#onMessage(slot, event.data));
    slot.worker.addEventListener("error", (event) => {
      event.preventDefault?.();
      this.#fail(slot, event.message || "Image processing worker failed.");
    });
    this.#slots.push(slot);
    return slot;
  }

  #start(slot, job) {
    slot.job = job;
    job.slot = slot;
    try {
      slot.worker.postMessage({ id: job.id, ...job.message });
    } catch (error) {
      // The message could not be cloned; the worker itself is fine.
      slot.job = null;
      this.#settle(job, job.reject, error);
      return;
    }
    this.#watch(job);
    job.onStart?.();
  }

  #watch(job) {
    if (!this.#stallTimeoutMs) return;
    globalThis.clearTimeout(job.timer);
    job.timer = globalThis.setTimeout(() => {
      if (job.slot) this.#fail(job.slot, this.#stallMessage);
    }, this.#stallTimeoutMs);
  }

  #onMessage(slot, data) {
    const job = slot.job;
    if (!job || data?.id !== job.id) return;
    if (data.type === "progress") {
      this.#watch(job);
      job.onProgress?.(data.progress);
      return;
    }
    slot.job = null;
    if (data.ok) this.#settle(job, job.resolve, data.result);
    else this.#settle(job, job.reject, new Error(data.error));
    this.#pump();
    this.#trim();
  }

  // The worker can no longer be trusted: close it and fail its job.
  #fail(slot, message) {
    const job = slot.job;
    this.#remove(slot);
    if (job) this.#settle(job, job.reject, new Error(message));
    this.#pump();
  }

  #abort(job) {
    if (job.settled) return;
    const queued = this.#queue.indexOf(job);
    if (queued >= 0) this.#queue.splice(queued, 1);
    // A running job cannot be interrupted, so its worker is closed instead.
    if (job.slot) this.#remove(job.slot);
    this.#settle(job, job.reject, abortError());
    // Deferred: cancelling a batch aborts every job in one go, and replacement
    // workers should not start for jobs that are about to be aborted too.
    queueMicrotask(() => this.#pump());
  }

  #settle(job, callback, value) {
    if (job.settled) return;
    job.settled = true;
    globalThis.clearTimeout(job.timer);
    job.signal?.removeEventListener("abort", job.onAbort);
    job.slot = null;
    callback(value);
  }

  #remove(slot) {
    slot.worker.terminate();
    const index = this.#slots.indexOf(slot);
    if (index >= 0) this.#slots.splice(index, 1);
    slot.job = null;
  }

  // Busy workers always stay. Idle ones are kept up to `size` while jobs are
  // waiting, and up to `keepIdle` once the queue is empty.
  #trim() {
    const keep = this.#queue.length > 0 ? this.#size : this.#keepIdle;
    for (const slot of this.#slots.filter((candidate) => !candidate.job)) {
      if (this.#slots.length <= keep) break;
      this.#remove(slot);
    }
  }
}
