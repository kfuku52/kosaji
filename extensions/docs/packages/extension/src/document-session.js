// @ts-check
import { KosajiError, remainingTime, validateDeadline, withinDeadline } from "./lib/core.js";

/** @typedef {{documentId: string, chromeTabId: number}} DocumentContext */

/** Pin an in-flight Zotero operation to one document and Chrome tab. */
export class DocumentSession {
  /** @param {(expected: Readonly<DocumentContext>) => Promise<DocumentContext>} readContext */
  constructor(readContext) {
    this.readContext = readContext;
    /** @type {{context: Readonly<DocumentContext>, deadlineAt: number, controller: AbortController} | undefined} */
    this.current = undefined;
  }

  /** @param {DocumentContext} context @param {number} deadlineAt */
  begin(context, deadlineAt) {
    if (this.current) throw new KosajiError("INTEGRATION_BUSY", "A document operation is already active.");
    if (!context || typeof context.documentId !== "string" || !/^[A-Za-z0-9_-]{10,256}$/.test(context.documentId) ||
        !Number.isSafeInteger(context.chromeTabId) || context.chromeTabId < 0) {
      throw new KosajiError("NO_ACTIVE_DOCUMENT", "A valid Google Docs tab is required.");
    }
    validateDeadline(deadlineAt);
    remainingTime(deadlineAt);
    this.current = { context: Object.freeze({ ...context }), deadlineAt, controller: new AbortController() };
  }

  end() { this.current?.controller.abort(); this.current = undefined; }

  requestOptions() {
    const session = this.current;
    if (!session) throw new KosajiError("CANCELLED", "The document operation ended.");
    remainingTime(session.deadlineAt, session.controller.signal);
    return { deadlineAt: session.deadlineAt, signal: session.controller.signal };
  }

  async context() {
    const session = this.current;
    if (!session) throw new KosajiError("INTEGRATION_NOT_STARTED", "Start a document operation first.");
    remainingTime(session.deadlineAt);
    let active;
    try {
      active = await withinDeadline(() => this.readContext(session.context), { deadlineAt: session.deadlineAt, signal: session.controller.signal });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error
        && error.code === "DOCUMENT_MISMATCH" && this.current === session) this.end();
      throw error;
    }
    if (this.current !== session) throw new KosajiError("CANCELLED", "The document operation ended.");
    remainingTime(session.deadlineAt);
    if (active?.documentId !== session.context.documentId || active.chromeTabId !== session.context.chromeTabId) {
      // A changed tab identity poisons the session even if it later returns.
      this.end();
      throw new KosajiError("DOCUMENT_MISMATCH", "The selected Google Docs tab changed. Restart the operation in the intended document.");
    }
    return session.context;
  }
}
