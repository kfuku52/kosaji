// @ts-check
export const PRODUCT_VERSION = "0.1.10";
export const BRIDGE_PROTOCOL_VERSION = 3;
const REQUIRED_BRIDGE_CAPABILITIES = Object.freeze([
  "request-deadline-v1", "document-session-v1", "safe-anchor-rollback-v1", "zotero-long-deadline-v1",
]);
export const UNMANAGED_CITATION_COUNT_CAPABILITY = "unmanaged-citation-count-v1";
export const ANCHOR_TEXT_CAPABILITY = "anchor-text-v1";
export const BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY = "bibliography-anchor-text-v1";
export const DOCUMENT_ITEM_REUSE_CAPABILITY = "document-item-reuse-v1";
export const DOCUMENT_DISCOVERY_CAPABILITY = "document-discovery-v1";
export const DOCUMENT_METADATA_CAPABILITY = "document-metadata-v1";
export const REFERENCES_CAPABILITY = "reference-panel-v1";
export const AI_CAPABILITY = "ai-panel-v1";
export const AI_NOTICE_CAPABILITY = "ai-notice-v1";
export const BRIDGE_CAPABILITIES = Object.freeze([...REQUIRED_BRIDGE_CAPABILITIES, UNMANAGED_CITATION_COUNT_CAPABILITY,
  ANCHOR_TEXT_CAPABILITY, DOCUMENT_ITEM_REUSE_CAPABILITY, DOCUMENT_DISCOVERY_CAPABILITY,
  BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY, DOCUMENT_METADATA_CAPABILITY, REFERENCES_CAPABILITY, AI_CAPABILITY, AI_NOTICE_CAPABILITY]);

/**
 * Protocol 3 starts at 0.1.0. Optional capabilities negotiate additive result
 * fields so older compatible companions can continue using the original shape.
 * @param {unknown} peer
 */
export function compatibleBridgePeer(peer) {
  if (!peer || typeof peer !== "object") return false;
  const { productVersion, protocolVersion, capabilities } = /** @type {Record<string, unknown>} */ (peer);
  const match = typeof productVersion === "string" && /^0\.1\.(\d+)$/.exec(productVersion);
  return Boolean(match && Number.isSafeInteger(Number(match[1]))
    && protocolVersion === BRIDGE_PROTOCOL_VERSION
    && Array.isArray(capabilities) && capabilities.length <= 16
    && capabilities.every((entry) => typeof entry === "string" && /^[a-z0-9-]{1,64}$/.test(entry))
    && new Set(capabilities).size === capabilities.length
    && REQUIRED_BRIDGE_CAPABILITIES.every((entry) => capabilities.includes(entry)));
}
