"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { assertSafeReleaseFiles } = require("../scripts/check-package-safety.js");

test("package safety rejects private identities and local paths", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-package-safety-"));
  try {
    fs.writeFileSync(path.join(project, "AGENTS.md"), "Private: maintainer@example.test\nPublic: support@public.test\n");
    fs.writeFileSync(path.join(project, "PRIVACY.md"), "Contact support@public.test\n");
    fs.writeFileSync(path.join(project, "manifest.json"), "{}\n");
    fs.writeFileSync(path.join(project, "safe.js"), "const message = 'safe';\n");
    assert.doesNotThrow(() => assertSafeReleaseFiles(project, ["safe.js"]));

    fs.writeFileSync(path.join(project, "leak.js"), "const owner = 'maintainer@example.test';\nconst path = '/Users/private/build';\n");
    assert.throws(
      () => assertSafeReleaseFiles(project, ["leak.js"]),
      /(?:private identity[\s\S]*local filesystem path|local filesystem path[\s\S]*private identity)/
    );
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});
