import { KosajiError, invariant } from "./errors.js";
import { CLEANUP_TIMEOUT_MS, ZOTERO_CITING_TIMEOUT_MS } from "./request-deadline.js";
import { cancelBody, readZoteroJson, withZoteroSignal } from "./zotero-response.js";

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
// Up to 1,000 fields may each require read/text/code commands, plus setup.
// The shared deadline and per-response byte limit still bound every run.
const MAX_STEPS = 4096;
const MAX_CLEANUP_RESPONSES = 64;

function citingDeadline(timeoutMs, parent) {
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
    clear: () => clearTimeout(timer),
  };
}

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
  // The Desktop bridge receives prefixed commands. Standalone adapters may
  // also use the unprefixed arguments from Zotero's parameter tables.
  const requiredId = options.requireDocumentId ? documentId : undefined;
  const respond = async (result, signal) =>
    parseProcessorCommand(await postJson(request, `${baseUrl}/respond`, result ?? null, signal), requiredId);
  const deadline = citingDeadline(options.timeoutMs ?? ZOTERO_CITING_TIMEOUT_MS, options.signal);
  const { signal } = deadline;
  let pendingCommand;
  let started = false;
  let dispatchAttempted = false;
  let cleanupHandled = false;
  let adapterFailure;
  let adapterFailureCommand;
  let regenerated = false;
  try {
    if (deadline.expired()) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
    const initial = await postJson(request, `${baseUrl}/execCommand`, { command, docId: documentId }, signal,
      () => { started = true; }, () => { dispatchAttempted = true; });
    pendingCommand = parseProcessorCommand(initial, requiredId);
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const parsed = pendingCommand;
      const alert = parsed.command === "Document.displayAlert";
      const alertArgs = alert ? validatedAlertArguments(parsed.arguments, documentId) : undefined;
      if ((alert && !alertArgs) || (["Document.activate", "Document.complete"].includes(parsed.command)
        && !validDocumentArguments(parsed.arguments, documentId))) {
        if (adapterFailure) throw adapterCommandFailure(adapterFailure, adapterFailureCommand);
        throw new KosajiError("INVALID_ZOTERO_PROTOCOL", "Zotero returned invalid document control arguments.");
      }
      // Receiving complete releases the native transaction. Never respond to
      // it, including when cancellation or local cleanup fails at this point.
      if (parsed.command === "Document.complete") cleanupHandled = true;
      if (deadline.expired()) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
      invariant(PROCESSOR_COMMANDS.has(parsed.command), "UNSUPPORTED_ZOTERO_COMMAND", `Zotero requested unsupported command ${parsed.command}.`);
      const stop = alertArgs?.[1] === 0;
      let cancelled = false;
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
          result = await withZoteroSignal(() => adapter(parsed.command, parsed.arguments), signal);
          if (parsed.command === "Field.setText") regenerated = true;
        }
        if (alertArgs) {
          const buttons = alertArgs[2];
          invariant(result === 1 || (buttons !== 0 && result === 0) || (buttons === 3 && result === 2),
            "ALERT_UNAVAILABLE", "The document adapter did not confirm a valid Zotero alert choice.");
          cancelled = [1, 3].includes(buttons) && result === 0;
        }
      } catch (error) {
        if (deadline.expired()) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
        if (!adapterFailure) {
          adapterFailure = error;
          adapterFailureCommand = parsed.command;
        }
        const alertChoice = cleanupAlertChoice(alertArgs);
        result = alertChoice ?? {
          error: typeof error?.code === "string" ? error.code : "KOSAJI_ADAPTER_ERROR",
          message: typeof error?.message === "string" ? error.message : "Kosaji document adapter failed.",
        };
      }
      if (deadline.expired()) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
      if (parsed.command === "Document.complete") {
        if (result?.error) {
          throw new KosajiError(result.error, result.message ?? "Kosaji document adapter failed.");
        }
        if (adapterFailure) {
          // Name the first failing Zotero command; command names carry no document content.
          throw adapterCommandFailure(adapterFailure, adapterFailureCommand);
        }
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
      pendingCommand = await respond(result, signal);
      if (stop || cancelled || (alert && adapterFailure)) {
        // Deliver the user's choice once, then give the bounded cleanup loop
        // sole ownership of subsequent commands, even if a write follows.
        const failure = adapterFailure ? adapterCommandFailure(adapterFailure, adapterFailureCommand)
          : stop ? new KosajiError("ZOTERO_UPDATE_FAILED", "Zotero reported that the document update failed.")
            : new KosajiError("CANCELLED", "The Zotero command was cancelled.");
        cleanupHandled = true;
        const steps = await drainTransaction(respond, adapter, failure, pendingCommand, documentId);
        if (!steps || adapterFailure || stop) throw failure;
        return { completed: false, outcome: "cancelled", steps: step + 1 + steps };
      }
    }
    throw new KosajiError("ZOTERO_PROTOCOL_LIMIT", "Zotero citing transaction exceeded the command limit.");
  } catch (error) {
    if (!started && error?.code === "ZOTERO_BUSY") {
      error.details = { zoteroTransactionStarted: false };
    }
    if (started && !cleanupHandled) await drainTransaction(respond, adapter, error, pendingCommand, documentId);
    else if (!started && dispatchAttempted && error?.code !== "ZOTERO_BUSY") {
      markCleanupIncomplete(error);
    }
    throw error;
  } finally { deadline.clear(); }
}

async function drainTransaction(respond, adapter, failure, pendingCommand, documentId) {
  // This independent cleanup budget also works after the operation expires.
  // Refuse all document mutation commands while draining an invalid workflow.
  const deadline = citingDeadline(CLEANUP_TIMEOUT_MS);
  const { signal } = deadline;
  const errorResult = cleanupError(failure);
  try {
    let pending = pendingCommand;
    for (let replies = 0; pending && !deadline.expired(); replies++) {
      if (pending.command === "Document.complete") {
        if (!validDocumentArguments(pending.arguments, documentId)) break;
        try {
          const result = await withZoteroSignal(() => adapter(pending.command, pending.arguments), signal);
          if (!result?.error && !deadline.expired()) return replies + 1;
        } catch {
          // The native transaction is released even if the expired browser
          // session cannot acknowledge local resource cleanup.
        }
        failure.details = { ...failure.details, zoteroLocalCleanupIncomplete: true };
        failure.message += " Local document-session cleanup could not be confirmed.";
        return;
      }
      // Completion is local and requires no additional HTTP response.
      if (replies >= MAX_CLEANUP_RESPONSES) break;
      let result = errorResult;
      if (pending.command === "Document.activate") {
        if (!validDocumentArguments(pending.arguments, documentId)) break;
        result = null;
      } else if (pending.command === "Document.displayAlert") {
        const choice = cleanupAlertChoice(validatedAlertArguments(pending.arguments, documentId));
        if (choice === undefined) break;
        result = choice;
      } else if (/^(Document|Field)\./.test(pending.command)
        && typeof pending.arguments[0] === "string" && /^[A-Za-z0-9_-]{10,256}$/.test(pending.arguments[0])
        && pending.arguments[0] !== documentId) break;
      // Only a known command still awaiting our response can be drained. Do
      // not redispatch after an ambiguous HTTP or JSON result.
      pending = undefined;
      pending = await respond(result, signal);
    }
  } catch { /* Preserve the first failure; the bridge also releases its session. */ }
  finally { deadline.clear(); }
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

function validDocumentArguments(args, documentId) {
  return args.length === 0 || (args.length === 1 && args[0] === documentId);
}

function validatedAlertArguments(argumentsValue, documentId) {
  const args = argumentsValue.length === 4 && argumentsValue[0] === documentId
    ? argumentsValue.slice(1) : argumentsValue;
  if (args.length !== 3 || typeof args[0] !== "string" || args[0].length === 0 || args[0].length > 64 * 1024
    || !Number.isInteger(args[1]) || args[1] < 0 || args[1] > 2
    || !Number.isInteger(args[2]) || args[2] < 0 || args[2] > 3) return undefined;
  return args;
}

function cleanupAlertChoice(args) {
  if (!args) return undefined;
  // Published button values: OK-only -> OK; all other sets -> Cancel or No.
  // Cleanup never accepts a Yes action or opens another interactive dialog.
  return args[2] === 0 ? 1 : 0;
}

function parseProcessorCommand(value, requiredId) {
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
  if (requiredId && /^(Document|Field)\./.test(parsed.command)) {
    invariant(parsed.arguments[0] === requiredId, "DOCUMENT_MISMATCH",
      "Zotero did not address the pinned document.");
    invariant(parsed.command !== "Document.displayAlert" || parsed.arguments.length === 4,
      "INVALID_ZOTERO_PROTOCOL", "Zotero returned invalid alert arguments.");
  }
  return parsed;
}

async function postJson(request, url, body, signal, accepted, dispatched) {
  let response;
  try {
    response = await withZoteroSignal(() => {
      dispatched?.();
      return request(url, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
    }, signal);
  } catch (error) {
    if (signal.aborted) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
    throw new KosajiError("ZOTERO_UNAVAILABLE", "Zotero citing integration is unavailable.");
  }
  if (!response.ok) cancelBody(response.body);
  if (response.status === 503) {
    throw new KosajiError("ZOTERO_BUSY", "Another Zotero citing transaction is already in progress.");
  }
  if (response.ok) accepted?.();
  invariant(response.ok, "ZOTERO_PROTOCOL_ERROR", `Zotero citing integration returned HTTP ${response.status}.`);
  try {
    return await readZoteroJson(response, signal, {
      code: "INVALID_ZOTERO_PROTOCOL",
      oversized: "Zotero returned an oversized citing response.",
      invalidJson: "Zotero returned invalid citing JSON.",
    });
  } catch (error) {
    if (signal.aborted) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero citing transaction timed out.");
    if (error instanceof KosajiError) throw error;
    throw new KosajiError("ZOTERO_PROTOCOL_ERROR", "Zotero citing response could not be read.");
  }
}
