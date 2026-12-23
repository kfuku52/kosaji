import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { decodeNamedRanges } from "../packages/core/src/citation-field.js";

const script = fileURLToPath(new URL("../scripts/generate-feasibility-request.js", import.meta.url));

for (const superscript of [true, false]) {
  test(`feasibility CLI aligns visible style and encoded citation (superscript=${superscript})`, () => {
    const directory = mkdtempSync(join(tmpdir(), "kosaji-feasibility-"));
    try {
      const itemPath = join(directory, "item.json");
      writeFileSync(itemPath, JSON.stringify({ type: "article-journal", title: "Synthetic fixture" }));
      const result = spawnSync(process.execPath, [script,
        "--document-id", "synthetic_document_123", "--tab-id", "t.0",
        "--start-index", "1", "--anchor-length", "1",
        "--item-key", "ABCD2345", "--library-uri", "http://zotero.org/users/123456",
        "--csl-json", itemPath, "--revision-id", "synthetic_revision",
        "--rendered-text", "A&B",
        ...(superscript ? [] : ["--superscript", "false"]),
      ], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      const { documentId, body } = JSON.parse(result.stdout);
      assert.equal(documentId, "synthetic_document_123");
      assert.equal(body.writeControl.requiredRevisionId, "synthetic_revision");
      assert.equal(body.requests.find(request => request.insertText).insertText.text, "A&B");
      const style = body.requests.find(request => request.updateTextStyle?.textStyle.link).updateTextStyle.textStyle;
      assert.equal(style.baselineOffset, superscript ? "SUPERSCRIPT" : "NONE");
      const names = body.requests.flatMap(request => request.createNamedRange ? [request.createNamedRange.name] : []);
      const fieldName = names.find(name => name.startsWith("Z_F"));
      assert.ok(fieldName, "An active citation field must be present");
      const encoded = decodeNamedRanges(fieldName.slice(0, 9), names);
      assert.ok(encoded.startsWith("ITEM CSL_CITATION "));
      const citation = JSON.parse(encoded.slice("ITEM CSL_CITATION ".length));
      assert.equal(citation.properties.plainCitation, "A&B");
      assert.equal(citation.properties.formattedCitation, superscript ? "<sup>A&amp;B</sup>" : "A&amp;B");
      assert.deepEqual(citation.citationItems[0].uris, ["http://zotero.org/users/123456/items/ABCD2345"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
