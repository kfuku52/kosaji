import {
  appendFileSync,
  chmodSync,
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { runtimePaths } from "./runtime.js";
import { KosajiError } from "../../core/src/errors.js";
import { validateIdempotencyStore } from "./idempotency.js";

export const AUDIT_LOG_MAX_BYTES = 5 * 1024 * 1024;

export function stableHash(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

export function appendAudit(record) {
  const allowed = {
    at: new Date().toISOString(),
    operation: record.operation,
    itemKeys: record.itemKeys,
    status: record.status,
    idempotencyHash: record.idempotencyHash,
    auditId: record.auditId,
    documentHash: record.documentHash,
    errorCode: record.errorCode,
  };
  const value = Object.fromEntries(Object.entries(allowed).filter(([, entry]) => entry !== undefined));
  const paths = runtimePaths();
  const line = `${JSON.stringify(value)}\n`;
  rotateAuditIfNeeded(paths, Buffer.byteLength(line));
  appendFileSync(paths.audit, line, { mode: 0o600 });
  chmodSync(paths.audit, 0o600);
}

function rotateAuditIfNeeded(paths, incomingBytes) {
  let currentBytes = 0;
  try {
    currentBytes = statSync(paths.audit).size;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (currentBytes === 0 || currentBytes + incomingBytes <= AUDIT_LOG_MAX_BYTES) return;
  rmSync(paths.auditPrevious, { force: true });
  renameSync(paths.audit, paths.auditPrevious);
  chmodSync(paths.auditPrevious, 0o600);
}

export function readIdempotency() {
  const path = runtimePaths().idempotency;
  let contents;
  try {
    contents = readFileSync(path);
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contents));
    chmodSync(path, 0o600);
    return validateIdempotencyStore(value);
  } catch (error) {
    if (contents === undefined && error?.code === "ENOENT") return {};
    if (error instanceof KosajiError) throw error;
    throw new KosajiError(
      "IDEMPOTENCY_STORE_CORRUPT",
      "The idempotency store is corrupt; insertion is disabled to prevent duplicates.",
    );
  }
}

export function writeIdempotency(value) {
  validateIdempotencyStore(value);
  const paths = runtimePaths();
  const temporary = `${paths.idempotency}.${randomUUID()}.tmp`;
  // Exclusive creation keeps an interrupted write's permissions and contents
  // from carrying over to a new receipt file after process ID reuse.
  let descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, paths.idempotency);
  } catch (error) {
    try { if (descriptor !== undefined) closeSync(descriptor); } catch { /* Preserve the write failure. */ }
    try { unlinkSync(temporary); } catch { /* Preserve the write failure. */ }
    throw error;
  }
  const directoryDescriptor = openSync(paths.directory, "r");
  try {
    fsyncSync(directoryDescriptor);
  } finally {
    closeSync(directoryDescriptor);
  }
}
