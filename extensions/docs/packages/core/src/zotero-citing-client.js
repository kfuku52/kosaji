import { KosajiError, invariant } from "./errors.js";
import { ZOTERO_CITING_TIMEOUT_MS } from "./request-deadline.js";

const DEFAULT_BASE_URL = "http://127.0.0.1:23119/connector/document";
const COMMANDS = new Set(["addEditBibliography", "refresh", "setDocPrefs"]);
const PROCESSOR_COMMANDS = new Set([
  "Application.getActiveDocument",
  "Document.activate",
  "Document.canInsertField",
  "Document.complete",
  "Document.convert",
  "Document.convertPlaceholdersToFields",
  "Document.cursorInField",
  "Document.displayAlert",
  "Document.getDocumentData",
  "Document.getFields",
  "Document.insertField",
  "Document.insertText",
  "Document.setBibliographyStyle",
  "Document.setDocumentData",
  "Field.delete",
  "Field.getText",
  "Field.removeCode",
  "Field.select",
  "Field.setCode",
  "Field.setText",
]);
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
// Up to 1,000 fields may each require read/text/code commands, plus setup.
// The shared deadline and per-response byte limit still bound every run.
const MAX_STEPS = 4096;

export async function runZoteroCitingCommand(command, documentId, adapter, options = {}) {
  invariant(COMMANDS.has(command), "UNKNOWN_ZOTERO_COMMAND", "The Zotero integration command is not allowed.");
  invariant(
    typeof documentId === "string" && /^[A-Za-z0-9_-]{10,256}$/.test(documentId),
    "INVALID_DOCUMENT_ID",
    "The active Google document identity is invalid.",
  );
  invariant(typeof adapter === "function", "INVALID_ADAPTER", "A document adapter is required.");
  const request = options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const timeoutMs = options.timeoutMs ?? ZOTERO_CITING_TIMEOUT_MS;
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  let pendingCommand;
  let started = false;
  let dispatchAttempted = false;
  let released = false;
  let adapterFailure;
  let adapterFailureCommand;
  let zoteroStopAlert = false;
  let cancelled = false;
  let regenerated = false;
  try {
    const initial = await postJson(request, `${baseUrl}/execCommand`, { command, docId: documentId }, signal,
      () => { started = true; }, () => { dispatchAttempted = true; });
    pendingCommand = parseProcessorCommand(initial);
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const parsed = pendingCommand;
      // Receiving complete releases the native transaction. Never respond to
      // it, including when cancellation or local cleanup fails at this point.
      if (parsed.command === "Document.complete") released = true;
      if (signal.aborted) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
      invariant(PROCESSOR_COMMANDS.has(parsed.command), "UNSUPPORTED_ZOTERO_COMMAND", `Zotero requested unsupported command ${parsed.command}.`);
      const alertArgs = parsed.arguments[0] === documentId ? parsed.arguments.slice(1) : parsed.arguments;
      if (parsed.command === "Document.displayAlert") {
        // The published STOP icon is an error, regardless of the answer to a
        // troubleshooting prompt. Document.complete only releases resources.
        if (alertArgs.length === 3 && alertArgs[1] === 0) zoteroStopAlert = true;
      }
      if (adapterFailure && parsed.command === "Document.activate"
        && !cleanupDocumentArguments(parsed.arguments, documentId)) {
        throw adapterCommandFailure(adapterFailure, adapterFailureCommand);
      }
      let result;
      try {
        if (adapterFailure && !["Document.displayAlert", "Document.complete"].includes(parsed.command)) {
          // Once the adapter has failed, native recovery must not make further
          // document writes or read calls through the invalid session.
          // Activation has no document output. The pinned document is already
          // known, so acknowledge only its recovery activation without calling
          // the failed adapter or requesting focus after cancellation.
          result = parsed.command === "Document.activate" ? null : cleanupError(adapterFailure);
        } else {
          result = await withCitingSignal(() => adapter(parsed.command, parsed.arguments), signal);
          if (parsed.command === "Field.setText") regenerated = true;
        }
        if (parsed.command === "Document.displayAlert" && alertArgs.length === 3
          && [1, 3].includes(alertArgs[2]) && result === 0) cancelled = true;
      } catch (error) {
        if (signal.aborted) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
        if (!adapterFailure) {
          adapterFailure = error;
          adapterFailureCommand = parsed.command;
        }
        const alertChoice = parsed.command === "Document.displayAlert"
          ? cleanupAlertChoice(parsed.arguments, documentId) : undefined;
        result = alertChoice ?? {
          error: typeof error?.code === "string" ? error.code : "KOSAJI_ADAPTER_ERROR",
          message: typeof error?.message === "string" ? error.message : "Kosaji document adapter failed.",
        };
      }
      if (signal.aborted) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
      if (parsed.command === "Document.complete") {
        if (result?.error) {
          throw new KosajiError(result.error, result.message ?? "Kosaji document adapter failed.");
        }
        if (adapterFailure) {
          // Name the first failing Zotero command; command names carry no document content.
          throw adapterCommandFailure(adapterFailure, adapterFailureCommand);
        }
        if (zoteroStopAlert) {
          throw new KosajiError("ZOTERO_UPDATE_FAILED", "Zotero reported that the document update failed.");
        }
        if (cancelled) return { completed: false, outcome: "cancelled", steps: step + 1 };
        // Native preferences cancellation has no explicit wire outcome. Report
        // only the fact we can establish, never label an unchanged refresh Cancel.
        if (command === "setDocPrefs" && !regenerated) {
          return { completed: false, outcome: "regenerationNotConfirmed", steps: step + 1 };
        }
        return { completed: true, steps: step + 1 };
      }
      // A response may be consumed even if its next-command reply is lost.
      // Clear ownership before dispatch so failure cannot answer a new native
      // transaction using a stale command from this one.
      pendingCommand = undefined;
      const next = await postJson(request, `${baseUrl}/respond`, result ?? null, signal);
      pendingCommand = parseProcessorCommand(next);
    }
    throw new KosajiError("ZOTERO_PROTOCOL_LIMIT", "Zotero citing transaction exceeded the command limit.");
  } catch (error) {
    if (!started && error?.code === "ZOTERO_BUSY") {
      error.details = { zoteroTransactionStarted: false };
    }
    if (started && !released) await releaseFailedTransaction(request, baseUrl, adapter, error, pendingCommand, documentId);
    else if (!started && dispatchAttempted && error?.code !== "ZOTERO_BUSY") {
      markCleanupIncomplete(error);
    }
    throw error;
  }
}

async function releaseFailedTransaction(request, baseUrl, adapter, failure, pendingCommand, documentId) {
  // This independent cleanup budget also works after the operation expires.
  // Refuse all document mutation commands while draining an invalid workflow.
  const signal = AbortSignal.timeout(20_000);
  const errorResult = cleanupError(failure);
  try {
    let pending = pendingCommand;
    for (let step = 0; step < 64; step++) {
      if (!pending) break; // Transport/JSON uncertainty does not prove ownership.
      if (pending.command === "Document.complete") {
        if (!cleanupDocumentArguments(pending.arguments, documentId)) break;
        try { await withCitingSignal(() => adapter(pending.command, pending.arguments), signal); }
        catch {
          // The native transaction is released even if the expired browser
          // session cannot acknowledge local resource cleanup.
          failure.details = { ...failure.details, zoteroLocalCleanupIncomplete: true };
          failure.message += " Local document-session cleanup could not be confirmed.";
        }
        return;
      }
      let result = errorResult;
      if (pending.command === "Document.activate") {
        if (!cleanupDocumentArguments(pending.arguments, documentId)) break;
        result = null;
      } else if (pending.command === "Document.displayAlert") {
        const choice = cleanupAlertChoice(pending.arguments, documentId);
        if (choice === undefined) break;
        result = choice;
      } else if (/^(Document|Field)\./.test(pending.command)
        && typeof pending.arguments[0] === "string" && /^[A-Za-z0-9_-]{10,256}$/.test(pending.arguments[0])
        && pending.arguments[0] !== documentId) break;
      // Only a known command still awaiting our response can be drained. Do
      // not redispatch after an ambiguous HTTP or JSON result.
      pending = undefined;
      const next = await postJson(request, `${baseUrl}/respond`, result, signal);
      pending = parseProcessorCommand(next);
    }
  } catch { /* Preserve the first failure; the bridge also releases its session. */ }
  markCleanupIncomplete(failure);
}

function markCleanupIncomplete(failure) {
  failure.details = { ...failure.details, zoteroCleanupIncomplete: true };
  failure.message += " Zotero cleanup could not be confirmed; reconcile the transaction before retrying.";
}

function cleanupError(failure) {
  return { error: typeof failure?.code === "string" ? failure.code : "KOSAJI_ADAPTER_ERROR",
    message: "Kosaji could not complete the citing transaction." };
}

function adapterCommandFailure(failure, command) {
  return new KosajiError(
    typeof failure?.code === "string" ? failure.code : "KOSAJI_ADAPTER_ERROR",
    `${command}: ${typeof failure?.message === "string" ? failure.message : "Kosaji document adapter failed."}`,
  );
}

function cleanupDocumentArguments(args, documentId) {
  return args.length === 0 || (args.length === 1 && args[0] === documentId);
}

function cleanupAlertChoice(argumentsValue, documentId) {
  const args = argumentsValue.length === 4 && argumentsValue[0] === documentId
    ? argumentsValue.slice(1) : argumentsValue;
  if (args.length !== 3 || typeof args[0] !== "string" || args[0].length === 0 || args[0].length > 64 * 1024
    || !Number.isInteger(args[1]) || args[1] < 0 || args[1] > 2
    || !Number.isInteger(args[2]) || args[2] < 0 || args[2] > 3) return undefined;
  // Published button values: OK-only -> OK; all other sets -> Cancel or No.
  // Cleanup never accepts a Yes action or opens another interactive dialog.
  return args[2] === 0 ? 1 : 0;
}

async function withCitingSignal(action, signal) {
  const timeout = () => new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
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

function parseProcessorCommand(value) {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new KosajiError("INVALID_ZOTERO_PROTOCOL", "Zotero returned an invalid citing command.");
    }
  }
  invariant(
    parsed !== null
      && typeof parsed === "object"
      && !Array.isArray(parsed)
      && typeof parsed.command === "string" && /^[A-Za-z]+\.[A-Za-z]{1,64}$/.test(parsed.command)
      && Array.isArray(parsed.arguments)
      && Object.keys(parsed).every((key) => ["command", "arguments"].includes(key)),
    "INVALID_ZOTERO_PROTOCOL",
    "Zotero returned an invalid citing command.",
  );
  return parsed;
}

async function postJson(request, url, body, signal, accepted, dispatched) {
  let response;
  try {
    response = await withCitingSignal(() => {
      dispatched?.();
      return request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
    }, signal);
  } catch (error) {
    if (signal.aborted) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
    throw new KosajiError("ZOTERO_UNAVAILABLE", "Zotero citing integration is unavailable.");
  }
  if (response.status === 503) {
    throw new KosajiError("ZOTERO_BUSY", "Another Zotero citing transaction is already in progress.");
  }
  if (response.ok) accepted?.();
  invariant(response.ok, "ZOTERO_PROTOCOL_ERROR", `Zotero citing integration returned HTTP ${response.status}.`);
  try { return await readBoundedJson(response, signal); }
  catch (error) {
    if (signal.aborted) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
    if (error instanceof KosajiError) throw error;
    throw new KosajiError("ZOTERO_PROTOCOL_ERROR", "Zotero citing response could not be read.");
  }
}

async function readBoundedJson(response, signal) {
  const declaredLength = Number(response.headers.get("content-length"));
  invariant(
    !Number.isFinite(declaredLength) || declaredLength <= MAX_RESPONSE_BYTES,
    "INVALID_ZOTERO_PROTOCOL",
    "Zotero returned an oversized citing response.",
  );
  const reader = response.body?.getReader();
  let text = "";
  if (reader) {
    const decoder = new TextDecoder();
    let bytes = 0;
    while (true) {
      let next;
      try { next = await withCitingSignal(() => reader.read(), signal); }
      catch (error) {
        if (signal.aborted) {
          try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* Preserve timeout. */ }
        }
        throw error;
      }
      const { done, value } = next;
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        try {
          await withCitingSignal(() => reader.cancel(), signal);
        } catch {
          // Preserve the bounded protocol error even if a hostile stream rejects cancellation.
        }
        throw new KosajiError(
          "INVALID_ZOTERO_PROTOCOL",
          "Zotero returned an oversized citing response.",
        );
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } else {
    text = await withCitingSignal(() => response.text(), signal);
    invariant(
      new TextEncoder().encode(text).byteLength <= MAX_RESPONSE_BYTES,
      "INVALID_ZOTERO_PROTOCOL",
      "Zotero returned an oversized citing response.",
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new KosajiError("INVALID_ZOTERO_PROTOCOL", "Zotero returned invalid citing JSON.");
  }
}
