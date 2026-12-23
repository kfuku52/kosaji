# ADR 0002: Independently encoded Google Docs active fields

Status: Accepted for the feasibility milestone.

## Context

The documented Zotero HTTP citing protocol delegates field storage to the word-processor adapter. Its normal Add/Edit Citation command opens the Zotero citation picker and does not document a parameter for preselecting exact item keys.

Black-box observation of a disposable citation created by unmodified official software showed that an active Google Docs citation consists of:

- rendered citation text;
- a link to `https://www.zotero.org/google-docs/?FIELD_ID`;
- one or more named ranges carrying a field code with prefix `Z_F`;
- one or more named ranges carrying document preferences with prefix `Z_D`.

Long values are split into numbered named-range chunks whose complete names do not exceed 255 UTF-16 code units.

## Decision

Generate the same interoperable data model independently from published APIs and Kosaji-created black-box fixtures:

- resolve exact items through the documented Zotero Local API;
- build CSL citation items from returned CSL-JSON;
- encode field and document data into numbered Google Docs named ranges;
- insert text, link styling, and named ranges through documented Google Docs `batchUpdate`;
- fail rather than inserting plain text when any active-field operation fails.

Field identity and durable item identity use a random field ID and exact Zotero item URI respectively. Human-readable titles and authors are never used as insertion identity.

For newly resolved local items, Kosaji assigns a positive numeric in-document
item ID. When a document-local numeric ID is available, Kosaji uses it.
Otherwise it derives a
deterministic nine-digit value in the `500000000–999999999` namespace from the
exact item URI and resolves collisions within the citation cluster. The exact URI
remains the authoritative item identity. The bounded namespace is conservative,
avoids ordinary local database IDs, and its exact URI-derived value passed the full
official Connector interoperability spike without depending on an internal Zotero
database ID.

Existing document-owned processor IDs are different: the published CSL citation
schema permits string or number IDs. Document reuse preserves an existing ID's
value and type rather than applying Kosaji's generated numeric namespace to it.
Same-identity disagreements and cross-item processor-ID collisions still fail;
the embedded CSL data is never rewritten to make a reuse request succeed.

## Consequences

- A style-specific preview is provisional until Zotero Refresh confirms it.
- The independently derived processor-ID fallback passed official Refresh, edit,
  bibliography, metadata-update, persistence, and style-change checks in the
  disposable compatibility document.
- Existing document preferences must be read and preserved; a new document uses an explicit default selected by the user or feasibility harness.
- Compatibility is gated by the manual official Connector checks in `docs/MANUAL_E2E.md`.

## Licensing boundary

No Zotero Google Docs implementation source, Apps Script source, Connector source, tests, or fixtures were inspected or copied. The observation fixture contains only independently recorded document-level facts from a disposable Kosaji test document.
