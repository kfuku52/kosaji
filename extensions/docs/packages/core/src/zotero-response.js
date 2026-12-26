import { KosajiError, invariant } from "./errors.js";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function zoteroDeadline(timeoutMs, parent) {
  invariant(Number.isInteger(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 2_147_483_647,
    "INVALID_DEADLINE", "The Zotero request timeout is invalid.");
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const expiresAt = Date.now() + timeoutMs;
  // Keep an otherwise idle Node process alive through cleanup. After sleep,
  // the next response may run before the timer callback.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal,
    expired: () => signal.aborted || Date.now() >= expiresAt,
    abort: () => controller.abort(),
    clear: () => clearTimeout(timer),
  };
}

export async function withZoteroSignal(action, signal) {
  const timeout = () => new KosajiError("ZOTERO_TIMEOUT", "Zotero request timed out.");
  if (signal.aborted) throw timeout();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(timeout());
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([Promise.resolve().then(() => {
      if (signal.aborted) throw timeout();
      return action();
    }), cancelled]);
  } finally { signal.removeEventListener("abort", abort); }
}

export function cancelBody(body) {
  // Do not let an unresponsive or rejected cancellation mask the original error.
  try { Promise.resolve(body?.cancel()).catch(() => {}); } catch { /* best effort */ }
}

export async function readZoteroJson(response, signal, { code, oversized, invalidJson }) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    cancelBody(response.body);
    throw new KosajiError(code, oversized);
  }

  const reader = response.body?.getReader?.();
  let text = "";
  if (reader) {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await withZoteroSignal(() => reader.read(), signal);
        if (!done) bytes += value.byteLength;
        invariant(bytes <= MAX_RESPONSE_BYTES, code, oversized);
        try {
          text += decoder.decode(value, { stream: !done });
        } catch {
          throw new KosajiError(code, invalidJson);
        }
        if (done) break;
      }
    } catch (error) {
      cancelBody(reader);
      throw error;
    } finally {
      reader.releaseLock?.();
    }
  } else {
    text = await withZoteroSignal(() => response.text(), signal);
    invariant(new TextEncoder().encode(text).byteLength <= MAX_RESPONSE_BYTES, code, oversized);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new KosajiError(code, invalidJson);
  }
}
