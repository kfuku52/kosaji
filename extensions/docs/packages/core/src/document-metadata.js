import { existingDocumentDataString } from "./citation-field.js";
import { listActiveFields } from "./active-fields.js";
import { invariant } from "./errors.js";

// Only counts and validation state leave this reader. Never return stored names,
// preferences, field codes, text, identities, or provider error messages.
export function inspectDocumentMetadata(document) {
  const names = new Set();
  const indices = new Map();
  const seenIds = new Set();
  let carrierCount = 0;
  let rangeCount = 0;
  let malformed = false;
  const read = map => {
    for (const [name, group] of Object.entries(map ?? {})) {
      if (!name.startsWith("Z_D")) continue;
      names.add(name);
      const match = /^Z_D([0-9]{3})([\s\S]*)$/.exec(name);
      if (!match) malformed = true;
      else {
        const values = indices.get(match[1]) ?? new Set();
        values.add(match[2]);
        indices.set(match[1], values);
      }
      if (!Array.isArray(group?.namedRanges) || group.namedRanges.length === 0
        || (group.name !== undefined && group.name !== name)) malformed = true;
      for (const entry of Array.isArray(group?.namedRanges) ? group.namedRanges : []) {
        if (!entry || typeof entry !== "object") { malformed = true; continue; }
        if (entry.name !== name || typeof entry.namedRangeId !== "string" || !entry.namedRangeId
          || !Array.isArray(entry.ranges) || entry.ranges.length === 0) malformed = true;
        if (Array.isArray(entry.ranges) && entry.ranges.some(range => !range
          || !Number.isSafeInteger(range.startIndex) || !Number.isSafeInteger(range.endIndex)
          || range.startIndex < 0 || range.endIndex <= range.startIndex
          || (range.tabId !== undefined && typeof range.tabId !== "string")
          || (range.segmentId !== undefined && typeof range.segmentId !== "string"))) malformed = true;
        if (seenIds.has(entry.namedRangeId)) continue;
        seenIds.add(entry.namedRangeId);
        carrierCount++;
        rangeCount += Array.isArray(entry.ranges) ? entry.ranges.length : 0;
      }
      invariant(names.size <= 100000 && rangeCount <= 100000 && carrierCount <= 100000,
        "DOCUMENT_METADATA_TOO_LARGE", "Document metadata exceeds the inspection limit.");
    }
  };
  const tabs = entries => {
    for (const tab of entries ?? []) {
      read(tab.documentTab?.namedRanges);
      tabs(tab.childTabs);
    }
  };
  read(document.namedRanges);
  tabs(document.tabs);
  let syntax = "missing";
  if (names.size > 0) {
    syntax = "invalid";
    if (!malformed) {
      try {
        const raw = existingDocumentDataString(document);
        syntax = raw.trimStart().startsWith("{") ? "json" : "xml";
      } catch { /* Invalid opaque data is a diagnostic state, never an error echo. */ }
    }
  }
  let fields = { citationCount: 0, bibliographyCount: 0, unmanagedCitationCount: 0, valid: false };
  try {
    const active = listActiveFields(document);
    fields = { citationCount: active.filter(field => field.kind === "citation").length,
      bibliographyCount: active.filter(field => field.kind === "bibliography").length,
      unmanagedCitationCount: active.filter(field => field.kind === "unmanagedCitation").length, valid: true };
  } catch { /* Counts remain unavailable when active-field decoding fails. */ }
  invariant(Object.values(fields).every(value => typeof value === "boolean" || value <= 100000),
    "DOCUMENT_METADATA_TOO_LARGE", "Document metadata exceeds the inspection limit.");
  return { documentData: { syntax, chunkCount: names.size, rangeCount,
    duplicateChunkCount: Math.max(0, carrierCount - names.size),
    conflictingChunkCount: [...indices.values()].filter(values => values.size > 1).length }, fields };
}
