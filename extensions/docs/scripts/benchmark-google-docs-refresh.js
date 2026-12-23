// Offline benchmark: synthetic fields and fixed, simulated API latency only.
// No browser, credentials, document, Zotero process, or real library is used.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { buildCitationField, fieldText, listActiveFields } from "../packages/core/src/index.js";
import { GoogleDocsIntegration } from "../packages/extension/src/google-docs-integration.js";

const fieldCount = Number(process.argv[2] ?? 73);
const latencyMs = Number(process.argv[3] ?? 10);
assert.ok(Number.isInteger(fieldCount) && fieldCount >= 1 && fieldCount <= 1000);
assert.ok(Number.isFinite(latencyMs) && latencyMs >= 0 && latencyMs <= 100);
const documentId = "BenchmarkDocument01";
const context = { documentId, chromeTabId: 7 };

function fixture() {
  const namedRanges = {};
  const content = [];
  let offset = 1;
  for (let index = 1; index <= fieldCount; index += 1) {
    const field = buildCitationField([{
      itemKey: "HVG8QRU8",
      itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6",
      options: {},
      itemData: {
        id: 999999999, type: "article-journal", title: "Kosaji synthetic benchmark item",
        abstract: "Synthetic fixture. ".repeat(128),
      },
    }], {
      fieldId: `B${String(index).padStart(5, "0")}`,
      citationId: `Benchmark${index}`,
      renderedText: `Citation ${index}`,
      superscript: false,
    });
    const range = { startIndex: offset, endIndex: offset + field.renderedText.length };
    for (const [chunk, name] of field.fieldRangeNames.entries()) {
      namedRanges[name] = { namedRanges: [{
        name, namedRangeId: `${field.fieldId}-${chunk}`, ranges: [range],
      }] };
    }
    const text = `${field.renderedText}\n`;
    content.push({ paragraph: { elements: [{
      startIndex: offset, endIndex: offset + text.length, textRun: { content: text },
    }] } });
    offset += text.length;
  }
  return {
    revisionId: "revision-0",
    tabs: [{ tabProperties: { tabId: "t.0" }, documentTab: { namedRanges, body: { content } } }],
  };
}

async function run() {
  const document = fixture();
  const fields = listActiveFields(document);
  const styles = new Map(fields.map(field => [field.fieldId, {}]));
  const targets = fields.map(field => ({ field, text: fieldText(document, field) }));
  let reads = 0;
  let writes = 0;
  let nextRangeId = 0;
  const adapter = new GoogleDocsIntegration({
    chromeApi: { tabs: { sendMessage: async () => ({ ok: true }) } },
    getContext: async () => context,
    getToken: async () => "synthetic-token",
    getDocument: async () => {
      reads += 1;
      if (latencyMs) await delay(latencyMs);
      return structuredClone(document);
    },
    request: async (_url, _token, init) => {
      const batch = JSON.parse(init.body);
      assert.equal(batch.writeControl.requiredRevisionId, document.revisionId);
      const namedRanges = document.tabs[0].documentTab.namedRanges;
      for (const request of batch.requests) {
        if (request.deleteNamedRange) {
          for (const [name, group] of Object.entries(namedRanges)) {
            if (group.namedRanges.some(entry => entry.namedRangeId === request.deleteNamedRange.namedRangeId)) {
              delete namedRanges[name];
            }
          }
        } else if (request.createNamedRange) {
          const { name, range } = request.createNamedRange;
          namedRanges[name] = { namedRanges: [{ name, ranges: [range], namedRangeId: `written-${nextRangeId++}` }] };
        } else if (request.updateTextStyle) {
          const { range, textStyle } = request.updateTextStyle;
          const target = fields.find(field => field.range.startIndex === range.startIndex && field.range.endIndex === range.endIndex);
          assert.ok(target, "formatting must stay within the exact unchanged field");
          Object.assign(styles.get(target.fieldId), textStyle);
        } else if (request.deleteContentRange) {
          const target = fields.find(field => field.range.startIndex === request.deleteContentRange.range.startIndex);
          assert.deepEqual(request.deleteContentRange.range, target.range);
        } else if (request.insertText) {
          const target = targets.find(entry => entry.field.range.startIndex === request.insertText.location.index);
          // This workload intentionally rewrites identical text: no geometry changes.
          assert.equal(request.insertText.text, target.text);
        } else {
          assert.fail("Unexpected synthetic benchmark request");
        }
      }
      writes += 1;
      document.revisionId = `revision-${writes}`;
      if (latencyMs) await delay(latencyMs);
      return {};
    },
  });
  adapter.begin(context, Date.now() + 330_000);
  const start = performance.now();
  for (const { field, text } of targets) {
    await adapter.execute("Field.setText", [documentId, field.fieldId, text, false]);
    await adapter.execute("Field.setCode", [documentId, field.fieldId, field.code]);
  }
  adapter.end();
  const finalFields = listActiveFields(document);
  assert.deepEqual(finalFields.map(field => [field.fieldId, field.code, field.range]), fields.map(field => [field.fieldId, field.code, field.range]));
  for (const field of fields) {
    assert.deepEqual(styles.get(field.fieldId), {
      link: { url: field.linkUrl },
      foregroundColor: { color: { rgbColor: { red: 0, green: 0, blue: 0 } } },
      bold: false, italic: false, underline: false, baselineOffset: "NONE",
    });
  }
  const finalStateHash = createHash("sha256").update(JSON.stringify(finalFields.map(field => ({
    id: field.fieldId, code: field.code, range: field.range,
    text: fieldText(document, field), style: styles.get(field.fieldId),
  })))).digest("hex");
  return { reads, writes, apiCalls: reads + writes, elapsedMs: Math.round(performance.now() - start), finalStateHash };
}

await run(); // Warmup, excluded from the reported measurements.
const runs = [];
for (let index = 0; index < 3; index += 1) runs.push(await run());
console.log(JSON.stringify({ node: process.version, fieldCount, simulatedApiLatencyMs: latencyMs, runs }));
