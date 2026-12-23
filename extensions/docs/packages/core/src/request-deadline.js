// @ts-check
import { KosajiError, invariant } from "./errors.js";

// The longer budget accommodates Zotero Refresh on large documents and an
// interactive confirmation. Other mutations retain their shorter default.
export const OPERATION_TIMEOUT_MS = 330_000;
export const DEFAULT_MUTATION_TIMEOUT_MS = 150_000;
export const ZOTERO_CITING_TIMEOUT_MS = 300_000;
export const CLEANUP_TIMEOUT_MS = 20_000;

/** @param {unknown} deadlineAt @param {number} [now] */
export function validateDeadline(deadlineAt, now = Date.now()) {
  invariant(typeof deadlineAt === "number" && Number.isSafeInteger(deadlineAt) && deadlineAt <= now + OPERATION_TIMEOUT_MS,
    "INVALID_DEADLINE", "The local request deadline is invalid.");
  return deadlineAt;
}

/** @param {number} deadlineAt @param {AbortSignal} [signal] @param {number} [now] */
export function remainingTime(deadlineAt, signal, now = Date.now()) {
  invariant(!signal?.aborted, "CANCELLED", "The local request was cancelled.");
  invariant(deadlineAt > now, "REQUEST_EXPIRED", "The local request expired; check its outcome before retrying.");
  return deadlineAt - now;
}

/**
 * Bound browser callbacks that do not accept an AbortSignal themselves.
 * @template T
 * @param {() => Promise<T>} action
 * @param {{deadlineAt: number, signal?: AbortSignal}} options
 * @returns {Promise<T>}
 */
export async function withinDeadline(action, { deadlineAt, signal }) {
  const milliseconds = remainingTime(deadlineAt, signal);
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let cancel = () => {};
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(new KosajiError("CANCELLED", "The local request was cancelled."));
      timer = setTimeout(() => reject(new KosajiError("REQUEST_EXPIRED", "The local request expired.")), milliseconds);
      signal?.addEventListener("abort", cancel, { once: true });
      Promise.resolve().then(() => { remainingTime(deadlineAt, signal); return action(); }).then(resolve, reject);
    });
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}
