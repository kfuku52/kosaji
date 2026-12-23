import { readFileSync } from "node:fs";
import {
  buildActiveFieldBatch,
  buildCitationField,
  citationSelection,
} from "../packages/core/src/index.js";

const args = parseArgs(process.argv.slice(2));
for (const name of ["document-id", "tab-id", "start-index", "anchor-length", "item-key", "library-uri", "csl-json"]) {
  if (!args[name]) fail(`Missing --${name}`);
}

const selection = citationSelection({
  libraryUri: args["library-uri"],
  itemKey: args["item-key"],
  options: {},
});
const parsedItem = JSON.parse(readFileSync(args["csl-json"], "utf8"));
const itemData = Array.isArray(parsedItem) ? parsedItem[0] : parsedItem;
if (!itemData || typeof itemData !== "object") fail("CSL-JSON must contain one item object.");
const startIndex = positiveInteger(args["start-index"], "start-index");
const anchorLength = positiveInteger(args["anchor-length"], "anchor-length");
const superscript = args.superscript !== "false";
const field = buildCitationField([{
  itemKey: selection.itemKey,
  itemUri: `${selection.library.uri}/items/${selection.itemKey}`,
  itemData,
  options: selection.options,
}], {
  renderedText: args["rendered-text"] ?? "1",
  styleId: args["style-id"],
  superscript,
});
const body = buildActiveFieldBatch({
  tabId: args["tab-id"],
  startIndex,
  endIndex: startIndex + anchorLength,
}, field, {
  requiredRevisionId: args["revision-id"],
  superscript,
});
process.stdout.write(`${JSON.stringify({ documentId: args["document-id"], body }, null, 2)}\n`);

function parseArgs(values) {
  const result = {};
  for (let index = 0; index < values.length; index += 2) {
    if (!values[index]?.startsWith("--") || values[index + 1] === undefined) fail("Arguments must be --name value pairs.");
    result[values[index].slice(2)] = values[index + 1];
  }
  return result;
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) fail(`${label} must be a positive integer.`);
  return number;
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
