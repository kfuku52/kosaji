import { KosajiError, invariant } from "../../core/src/errors.js";

const HASH = /^[a-f0-9]{64}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const IDEMPOTENCY_COMPLETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_MAX_COMPLETED_ENTRIES = 5_000;
export const IDEMPOTENCY_MAX_ENTRIES = 6_000;

export function validateIdempotencyStore(value) {
  invariant(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "IDEMPOTENCY_STORE_CORRUPT",
    "The idempotency store is corrupt; insertion is disabled to prevent duplicates.",
  );
  for (const [keyHash, entry] of Object.entries(value)) {
    invariant(
      HASH.test(keyHash)
        && entry !== null
        && typeof entry === "object"
        && !Array.isArray(entry)
        && typeof entry.requestHash === "string" && HASH.test(entry.requestHash)
        && typeof entry.at === "string" && ISO_DATE.test(entry.at)
        && new Date(entry.at).toJSON() === entry.at,
      "IDEMPOTENCY_STORE_CORRUPT",
      "The idempotency store is corrupt; insertion is disabled to prevent duplicates.",
    );
    const state = entry.state === undefined ? "completed" : entry.state;
    const allowed = state === "pending"
      ? ["at", "state", "requestHash"]
      : entry.state === undefined
        ? ["at", "requestHash", "result"]
        : ["at", "state", "requestHash", "result"];
    invariant(
      ["pending", "completed"].includes(state)
        && Object.keys(entry).every((key) => allowed.includes(key))
        && (state !== "completed" || (entry.result !== null && typeof entry.result === "object" && !Array.isArray(entry.result))),
      "IDEMPOTENCY_STORE_CORRUPT",
      "The idempotency store is corrupt; insertion is disabled to prevent duplicates.",
    );
  }
  return value;
}

export function replayIdempotency(store, keyHash, requestHash) {
  const entry = store[keyHash];
  if (!entry) return undefined;
  invariant(
    entry.requestHash === requestHash,
    "IDEMPOTENCY_CONFLICT",
    "The idempotency key was already used for a different request.",
  );
  if (entry.state === "pending") {
    throw new KosajiError(
      "IDEMPOTENCY_INDETERMINATE",
      "A prior insertion may have completed. Reconcile the active document before using a new idempotency key.",
    );
  }
  return entry.result;
}

export function pruneIdempotencyStore(store, now = Date.now(), { write, reserveCompletion = false } = {}) {
  validateIdempotencyStore(store);
  invariant(Number.isFinite(now), "INVALID_TIME", "A valid pruning time is required.");
  const cutoff = now - IDEMPOTENCY_COMPLETED_RETENTION_MS;
  const limit = IDEMPOTENCY_MAX_COMPLETED_ENTRIES - (reserveCompletion ? 1 : 0);
  const completed = Object.entries(store)
    .filter(([, entry]) => (entry.state ?? "completed") === "completed")
    .sort(([leftKey, left], [rightKey, right]) => (
      Date.parse(right.at) - Date.parse(left.at) || leftKey.localeCompare(rightKey)
    ));
  const remove = new Set(
    completed
      .filter(([, entry], index) => Date.parse(entry.at) < cutoff || index >= limit)
      .map(([key]) => key),
  );
  if (remove.size && write) {
    const snapshot = { ...store };
    for (const key of remove) delete snapshot[key];
    try { write(snapshot); }
    catch {
      throw new KosajiError("IDEMPOTENCY_WRITE_FAILED",
        "Could not save receipt cleanup. Check local storage before retrying.");
    }
  }
  for (const key of remove) delete store[key];
  return remove.size;
}

export function startIdempotencyPruning(store, write, options = {}) {
  validateIdempotencyStore(store);
  invariant(
    typeof write === "function",
    "INVALID_IDEMPOTENCY_WRITER",
    "An idempotency writer is required.",
  );
  const intervalMs = options.intervalMs ?? IDEMPOTENCY_PRUNE_INTERVAL_MS;
  invariant(
    Number.isFinite(intervalMs) && intervalMs > 0,
    "INVALID_PRUNE_INTERVAL",
    "A positive idempotency pruning interval is required.",
  );
  const setIntervalFn = options.setIntervalFn ?? setInterval;
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval;
  const timer = setIntervalFn(() => {
    try { pruneIdempotencyStore(store, Date.now(), { write }); }
    catch {
      // Keep the last confirmed receipts available during a storage outage.
      process.emitWarning("Kosaji Cite could not prune local receipts. Cleanup will be retried.");
    }
  }, intervalMs);
  timer?.unref?.();
  return () => clearIntervalFn(timer);
}

export function ensureIdempotencyCapacity(store) {
  invariant(
    Object.keys(store).length < IDEMPOTENCY_MAX_ENTRIES,
    "IDEMPOTENCY_STORE_FULL",
    "The local duplicate-prevention store is full. Resolve pending operations or reinstall the companion before inserting again.",
  );
}

export function pendingIdempotency(requestHash) {
  return {
    at: new Date().toISOString(),
    state: "pending",
    requestHash,
  };
}

export function completedIdempotency(requestHash, result) {
  return {
    at: new Date().toISOString(),
    state: "completed",
    requestHash,
    result,
  };
}
