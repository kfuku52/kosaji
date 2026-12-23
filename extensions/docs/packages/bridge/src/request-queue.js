import { KosajiError } from "../../core/src/errors.js";

export function createBoundedSerialQueue(maxPending = 64) {
  if (!Number.isInteger(maxPending) || maxPending < 1) {
    throw new TypeError("maxPending must be a positive integer.");
  }
  let pending = 0;
  let chain = Promise.resolve();

  return Object.freeze({
    enqueue(task) {
      if (typeof task !== "function") throw new TypeError("Queued task must be a function.");
      if (pending >= maxPending) {
        throw new KosajiError("BRIDGE_BUSY", "The local bridge request queue is full.");
      }
      pending += 1;
      chain = chain
        .then(task)
        .catch(() => undefined)
        .finally(() => {
          pending -= 1;
        });
      return chain;
    },
    get pending() {
      return pending;
    },
  });
}
