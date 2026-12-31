import { createBoundedQueue, createBoundedSerialQueue } from "./request-queue.js";
import { aiMethods, aiPanelMethods } from "../../core/src/ai-review.js";
import { exactObject } from "../../core/src/validate.js";
import { KosajiError, invariant, publicError } from "../../core/src/errors.js";
import { remainingTime, validateDeadline } from "../../core/src/request-deadline.js";

/** Local receipts must remain readable during writes and Zotero health checks. */
export function createRequestDispatcher(route, options = {}) {
  const queue = options.queue ?? createBoundedSerialQueue(64);
  const statusQueue = createBoundedSerialQueue(32);
  const receiptQueue = createBoundedSerialQueue(32);
  const aiQueue = createBoundedSerialQueue(32);
  const lookupQueue = createBoundedSerialQueue(12);
  const evidenceQueue = createBoundedQueue(12, 3);
  const now = options.now ?? Date.now;

  return async function dispatch(channel, request, extensionChannel) {
    let id;
    const fromPanel = channel === extensionChannel;
    const respond = (response) => {
      if (channel.closed) return;
      try { channel.send(fromPanel ? { type: "kosaji.panelResult", response } : response); }
      catch { channel.destroy(); }
    };
    try {
      exactObject(request, ["id", "method", "params", "deadlineAt"], "bridge request");
      invariant(typeof request.id === "string" && request.id.length > 0 && request.id.length <= 128,
        "INVALID_REQUEST", "Request ID is invalid.");
      id = request.id;
      invariant(typeof request.method === "string", "INVALID_REQUEST", "Method is required.");
      const deadlineAt = validateDeadline(request.deadlineAt, now());
      const controller = new AbortController();
      const abort = () => controller.abort();
      const context = {
        extensionChannel, deadlineAt, signal: controller.signal, fromPanel,
        remaining: () => remainingTime(deadlineAt, controller.signal, now()),
      };
      const milliseconds = context.remaining();
      if (channel.closed) return;
      channel.once("close", abort);
      const timer = setTimeout(() => controller.abort(
        new KosajiError("REQUEST_EXPIRED", "The local request expired."),
      ), milliseconds);
      try {
        const targetQueue = fromPanel && request.method === "aiEvidence" ? evidenceQueue
          : fromPanel && request.method === "aiSearch" ? lookupQueue
          : (fromPanel ? aiPanelMethods : aiMethods).includes(request.method) ? aiQueue
          : request.method === "requestStatus" ? receiptQueue
          : request.method === "status" ? statusQueue : queue;
        await targetQueue.enqueue(async () => {
          try {
            // In particular, never start an expired or disconnected queued write.
            context.remaining();
            const result = await route(request.method, request.params === undefined ? {} : request.params, context);
            respond({ id, ok: true, result });
          } catch (error) {
            respond({ id, ok: false, error: publicError(error) });
          }
        }, context.signal);
      } finally {
        clearTimeout(timer);
        channel.off("close", abort);
      }
    } catch (error) {
      respond({ id, ok: false, error: publicError(error) });
    }
  };
}
