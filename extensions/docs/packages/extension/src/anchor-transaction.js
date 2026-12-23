import { CLEANUP_TIMEOUT_MS, findTextRanges, KosajiError, remainingTime, withinDeadline } from "./lib/core.js";

export async function markAnchorWriteStarted(chromeApi, context, anchor, options = { deadlineAt: Date.now() + CLEANUP_TIMEOUT_MS }) {
  const response = await withinDeadline(() => chromeApi.tabs.sendMessage(context.chromeTabId, {
    type: "kosaji.anchorWriteStarted", documentId: context.documentId, anchor,
  }), options);
  if (response?.ok !== true) throw new KosajiError("ANCHOR_EXPIRED", "The cursor anchor is no longer available in the intended document.");
}

export async function commitAnchor(chromeApi, context, anchor, options = { deadlineAt: Date.now() + CLEANUP_TIMEOUT_MS }) {
  try {
    await withinDeadline(() => chromeApi.tabs.sendMessage(context.chromeTabId, {
      type: "kosaji.commitAnchor", documentId: context.documentId, anchor,
    }), options);
  } catch {
    // A committed API mutation must not be retried because a tab was closed.
  }
}

/** Reconcile remote deletion before reporting cleanup; never Undo an API write. */
export async function rollbackAnchor({ chromeApi, context, token, anchor, getDocument, batchUpdate, remoteWriteAttempted, deadlineAt = Date.now() + CLEANUP_TIMEOUT_MS }) {
  const bounded = async (action) => {
    let timer;
    try {
      const milliseconds = remainingTime(deadlineAt);
      return await Promise.race([
        action(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new KosajiError("CLEANUP_EXPIRED", "Cursor cleanup could not be confirmed in time.")), milliseconds); }),
      ]);
    } finally { clearTimeout(timer); }
  };
  const read = () => bounded(() => getDocument(context.documentId, token, { deadlineAt }));
  let document;
  let ranges;
  try {
    document = await read();
    ranges = findTextRanges(document, anchor);
  } catch {
    return remoteWriteAttempted ? false : bounded(() => undoLocalAnchor(chromeApi, context, anchor)).catch(() => false);
  }
  if (ranges.length === 0) {
    if (!remoteWriteAttempted) return bounded(() => undoLocalAnchor(chromeApi, context, anchor)).catch(() => false);
    await bounded(() => commitAnchor(chromeApi, context, anchor, { deadlineAt })).catch(() => {});
    return true;
  }
  if (ranges.length !== 1) return false;
  if (typeof document.revisionId !== "string" || !document.revisionId) {
    return remoteWriteAttempted ? false : bounded(() => undoLocalAnchor(chromeApi, context, anchor)).catch(() => false);
  }
  try {
    await bounded(() => markAnchorWriteStarted(chromeApi, context, anchor, { deadlineAt }));
    await bounded(() => batchUpdate(context.documentId, token, [{ deleteContentRange: { range: ranges[0] } }], document.revisionId, { deadlineAt }));
  } catch {
    // The API may have committed before the response was lost. Only a fresh
    // read proving absence permits a successful cleanup result.
    try {
      if (findTextRanges(await read(), anchor).length !== 0) return false;
    } catch { return false; }
  }
  await bounded(() => commitAnchor(chromeApi, context, anchor, { deadlineAt })).catch(() => {});
  return true;
}

async function undoLocalAnchor(chromeApi, context, anchor) {
  try {
    const response = await chromeApi.tabs.sendMessage(context.chromeTabId, {
      type: "kosaji.rollbackAnchor", documentId: context.documentId, anchor,
    });
    return response?.ok === true && response?.removed === true;
  } catch { return false; }
}
