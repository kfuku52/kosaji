import { KosajiError } from "../../core/src/errors.js";

export function createBoundedSerialQueue(maxPending = 64) {
  // Legacy dispatch tasks report their own errors through the channel.
  return createBoundedQueue(maxPending, 1, { ignoreTaskErrors: true });
}

export function createBoundedQueue(maxPending, concurrency, { ignoreTaskErrors = false } = {}) {
  if (!Number.isInteger(maxPending) || maxPending < 1) {
    throw new TypeError("maxPending must be a positive integer.");
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > maxPending) {
    throw new TypeError("Concurrency must be between 1 and maxPending.");
  }
  // Keep waiting tasks removable even while the first task is waiting for
  // interactive confirmation. The active task owns its slot through cleanup.
  const waiting = new Set();
  let active = 0, workers = 0;

  async function drain() {
    while (waiting.size) {
      const entry = waiting.values().next().value;
      waiting.delete(entry);
      active++;
      const { task, signal, cancel, resolve, reject } = entry;
      signal?.removeEventListener("abort", cancel);
      try { resolve(await task()); }
      catch (error) {
        if (ignoreTaskErrors) resolve(undefined);
        else reject(error);
      }
      finally { active--; }
    }
    workers--;
  }

  return Object.freeze({
    enqueue(task, signal) {
      if (typeof task !== "function") throw new TypeError("Queued task must be a function.");
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (active + waiting.size >= maxPending) {
        throw new KosajiError("BRIDGE_BUSY", "The local bridge request queue is full.");
      }
      return new Promise((resolve, reject) => {
        const cancel = () => {
          waiting.delete(entry);
          reject(signal.reason);
        };
        const entry = { task, signal, resolve, reject, cancel };
        signal?.addEventListener("abort", cancel, { once: true });
        waiting.add(entry);
        if (workers < concurrency) {
          workers++;
          queueMicrotask(drain);
        }
      });
    },
    get pending() {
      return active + waiting.size;
    },
  });
}
