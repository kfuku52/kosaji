import { KosajiError } from "../../core/src/errors.js";

export function createBoundedSerialQueue(maxPending = 64) {
  if (!Number.isInteger(maxPending) || maxPending < 1) {
    throw new TypeError("maxPending must be a positive integer.");
  }
  // Keep waiting tasks removable even while the first task is waiting for
  // interactive confirmation. The active task owns its slot through cleanup.
  const pending = new Set();
  let draining = false;

  async function drain() {
    while (pending.size) {
      const entry = pending.values().next().value;
      const { task, signal, cancel, resolve } = entry;
      signal?.removeEventListener("abort", cancel);
      try { resolve(await task()); }
      catch { resolve(undefined); }
      finally { pending.delete(entry); }
    }
    draining = false;
  }

  return Object.freeze({
    enqueue(task, signal) {
      if (typeof task !== "function") throw new TypeError("Queued task must be a function.");
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (pending.size >= maxPending) {
        throw new KosajiError("BRIDGE_BUSY", "The local bridge request queue is full.");
      }
      return new Promise((resolve, reject) => {
        const cancel = () => {
          pending.delete(entry);
          reject(signal.reason);
        };
        const entry = { task, signal, resolve, cancel };
        signal?.addEventListener("abort", cancel, { once: true });
        pending.add(entry);
        if (!draining) {
          draining = true;
          queueMicrotask(drain);
        }
      });
    },
    get pending() {
      return pending.size;
    },
  });
}
