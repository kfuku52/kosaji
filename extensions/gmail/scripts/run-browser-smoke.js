#!/usr/bin/env node
"use strict";
require("../../../packages/shared/dom-browser-smoke.cjs").main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
