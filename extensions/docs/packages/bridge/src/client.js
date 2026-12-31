import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import { LineChannel } from "./line-channel.js";
import { validBridgeError, validBridgeResponse } from "./protocol.js";
import { getCapability, runtimePaths } from "./runtime.js";
import { KosajiError } from "../../core/src/errors.js";
import { reviewMethods } from "../../core/src/reference-review.js";
import { aiMethods } from "../../core/src/ai-review.js";
import {
  BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION, BRIDGE_CAPABILITIES, DOCUMENT_ITEM_REUSE_CAPABILITY,
  DOCUMENT_DISCOVERY_CAPABILITY, DOCUMENT_METADATA_CAPABILITY, BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY,
  AI_CAPABILITY, REFERENCES_CAPABILITY, compatibleBridgePeer,
} from "../../core/src/version.js";
import { DEFAULT_MUTATION_TIMEOUT_MS, OPERATION_TIMEOUT_MS, remainingTime, validateDeadline } from "../../core/src/request-deadline.js";

export async function bridgeRequest(method, params, options = {}) {
  const timeoutMs = options.timeoutMs ?? (["status", "requestStatus"].includes(method)
    ? 5_000 : ["refreshCitations", "insertBibliography"].includes(method)
      ? OPERATION_TIMEOUT_MS : DEFAULT_MUTATION_TIMEOUT_MS);
  const deadlineAt = validateDeadline(Date.now() + timeoutMs);
  remainingTime(deadlineAt);
  const socketPath = options.socketPath ?? runtimePaths().socket;
  const capability = options.capability ?? getCapability();
  const mutation = ["insertCitation", "refreshCitations", "insertBibliography"].includes(method);
  const id = (options.randomUUIDImpl ?? randomUUID)();
  remainingTime(deadlineAt);
  const socket = (options.connectImpl ?? connect)(socketPath);
  const channel = new LineChannel(socket);
  return new Promise((resolve, reject) => {
    let settled = false;
    let sent = false;
    const rejectOnce = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      channel.destroy();
      reject(error);
    };
    const uncertainOutcome = () => new KosajiError(
      "OPERATION_OUTCOME_UNKNOWN",
      "The document operation may still complete. Check requestStatus and retry only with the same idempotency key and arguments.",
    );
    const disconnected = (code, message) => rejectOnce(
      mutation && sent ? uncertainOutcome() : new KosajiError(code, message),
    );
    const invalidResponse = () => disconnected("INVALID_BRIDGE_RESPONSE", "The local bridge sent an invalid response.");
    const expire = () => disconnected("BRIDGE_TIMEOUT", "The local bridge did not respond.");
    const timeout = setTimeout(expire, Math.max(0, deadlineAt - Date.now()));
    // A socket callback can run before a due timer in the same event-loop turn.
    const expired = () => {
      if (settled) return true;
      if (Date.now() < deadlineAt) return false;
      expire();
      return true;
    };
    channel.on("error", () => {
      disconnected("BRIDGE_UNAVAILABLE", "The local bridge is unavailable.");
    });
    channel.on("close", () => {
      disconnected("BRIDGE_DISCONNECTED", "The local bridge closed before responding.");
    });
    channel.on("message", (message) => {
      if (expired()) return;
      if (message?.type === "error") {
        if (sent || !validBridgeError(message.error)) { invalidResponse(); return; }
        rejectOnce(new KosajiError(message.error.code, message.error.message));
        return;
      }
      if (message?.type === "ready") {
        if (sent) return;
        if (message.role !== undefined && message.role !== "client") { invalidResponse(); return; }
        if (!compatibleBridgePeer(message)) {
          rejectOnce(new KosajiError("VERSION_MISMATCH", "The installed Kosaji companion is incompatible."));
          return;
        }
        if (aiMethods.includes(method) && !message.capabilities.includes(AI_CAPABILITY)) {
          rejectOnce(new KosajiError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion to return AI reviews."));
          return;
        }
        if (reviewMethods.includes(method) && !message.capabilities.includes(REFERENCES_CAPABILITY)) {
          rejectOnce(new KosajiError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion to review references."));
          return;
        }
        if (method === "listDocuments" && !message.capabilities.includes(DOCUMENT_DISCOVERY_CAPABILITY)) {
          rejectOnce(new KosajiError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion to list authorized documents."));
          return;
        }
        if (method === "inspectDocument" && !message.capabilities.includes(DOCUMENT_METADATA_CAPABILITY)) {
          rejectOnce(new KosajiError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion to inspect document metadata."));
          return;
        }
        if (method === "insertBibliography" && params?.anchorText !== undefined
          && !message.capabilities.includes(BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY)) {
          rejectOnce(new KosajiError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion before inserting a bibliography at exact text."));
          return;
        }
        if (["insertCitation", "previewCitation", "auditDuplicateItems"].includes(method)
          && !message.capabilities.includes(DOCUMENT_ITEM_REUSE_CAPABILITY)) {
          rejectOnce(new KosajiError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion for document item reuse, including its default-on behavior."));
          return;
        }
        try {
          sent = true;
          channel.send({ id, method, params, deadlineAt });
        } catch {
          rejectOnce(new KosajiError("BRIDGE_UNAVAILABLE", "The local bridge request could not be sent."));
        }
        return;
      }
      if (!sent || !validBridgeResponse(message) || message.id !== id ||
          (message.ok && (!message.result || typeof message.result !== "object" || Array.isArray(message.result)))) {
        invalidResponse();
        return;
      }
      settled = true;
      clearTimeout(timeout);
      channel.close();
      if (message.ok) resolve(message.result);
      else {
        const code = message.error.code;
        // The daemon can report extension transport loss before our own timer
        // expires. Neither ordering proves that a submitted mutation failed.
        reject(mutation && sent && ["EXTENSION_TIMEOUT", "EXTENSION_DISCONNECTED"].includes(code)
          ? uncertainOutcome()
          : new KosajiError(code, message.error.message));
      }
    });
    socket.on("connect", () => {
      if (expired()) return;
      try {
        channel.send({
          type: "hello",
          role: "client",
          token: capability,
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          productVersion: PRODUCT_VERSION,
          capabilities: BRIDGE_CAPABILITIES,
        });
      } catch {
        rejectOnce(new KosajiError("BRIDGE_UNAVAILABLE", "The local bridge handshake could not be sent."));
      }
    });
  });
}
