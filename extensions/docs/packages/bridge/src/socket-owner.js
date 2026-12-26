import { existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync, lstatSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { KosajiError } from "../../core/src/errors.js";

/** Serialize ownership changes; an interrupted critical section fails closed. */
function withGate(socketPath, action) {
  const gate = `${socketPath}.startup`;
  try { mkdirSync(gate, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new KosajiError("BRIDGE_STARTUP_BUSY", "Another bridge is starting or stopping. If a startup was interrupted, stop the companion before removing its stale startup directory.");
  }
  try { return action(); } finally { rmdirSync(gate); }
}

function readOwner(path) {
  if (!existsSync(path)) return undefined;
  if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) {
    throw new KosajiError("BRIDGE_LOCK_INVALID", "The bridge ownership record is invalid.");
  }
  let value;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch { value = null; }
  if (!value || !Number.isSafeInteger(value.pid) || value.pid <= 0 || typeof value.token !== "string") {
    throw new KosajiError("BRIDGE_LOCK_INVALID", "The bridge ownership record is invalid.");
  }
  return value;
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

export function acquireSocketOwner(socketPath) {
  const path = `${socketPath}.owner`;
  const token = randomUUID();
  withGate(socketPath, () => {
    const owner = readOwner(path);
    if (owner && isAlive(owner.pid)) {
      throw new KosajiError("BRIDGE_ALREADY_RUNNING", "The Kosaji bridge is already running.");
    }
    if (existsSync(socketPath)) {
      // An older companion may not have an ownership record. Never take its
      // live socket away. Stop that companion before upgrading/recovering it.
      if (!owner || !lstatSync(socketPath).isSocket()) {
        throw new KosajiError("BRIDGE_SOCKET_IN_USE", "An unowned bridge socket exists. Stop the existing companion before recovering its socket.");
      }
      unlinkSync(socketPath);
    }
    if (owner) unlinkSync(path);
    writeFileSync(path, JSON.stringify({ pid: process.pid, token }), { flag: "wx", mode: 0o600 });
  });
  return () => {
    try {
      withGate(socketPath, () => {
        if (readOwner(path)?.token === token) unlinkSync(path);
      });
    } catch (error) {
      // Uninstall may remove the runtime directory before the socket closes.
      if (error.code !== "ENOENT") throw error;
    }
  };
}
