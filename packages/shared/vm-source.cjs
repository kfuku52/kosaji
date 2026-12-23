"use strict";
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const vm = require("node:vm");

// All browser-script tests use the real absolute source filename. No global
// monkey patch, test-code attribution, or source-content guessing is required.
function runSource(filename, context, options = {}) {
  const absolute = resolve(process.cwd(), filename);
  const { newContext = false, transform, ...vmOptions } = options;
  let source = readFileSync(absolute, "utf8");
  if (transform) source = transform(source);
  return vm[newContext ? "runInNewContext" : "runInContext"](source, context, { ...vmOptions, filename: absolute });
}

module.exports = { runSource };
