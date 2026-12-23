"use strict";
const { client } = require("../prototype/ai-reply/calendar/service.cjs"), protocol = require("../src/calendar-registration/shared.js");
async function main(args = process.argv.slice(2)) {
  const action = args.shift() || "status", request = { version: 1, type: "calendar", id: require("node:crypto").randomUUID(), action };
  if (action === "migrate") {
    const options = {};
    while (args.length) { const flag = args.shift(); if (!["--legacy-repo", "--state"].includes(flag) || !args.length) throw new Error("invalid_request"); options[flag] = args.shift(); }
    request.legacyRepo = options["--legacy-repo"]; request.legacyState = options["--state"];
  } else if (args.length || !["status", "check", "run", "preview"].includes(action)) throw new Error("invalid_request");
  const result = await client(request);
  // Operational output contains identifiers/status only, never raw API errors.
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  return result;
}
module.exports = { main };
if (require.main === module) main().catch(error => { process.stderr.write(protocol.reason(error.message) + "\n"); process.exitCode = 1; });
