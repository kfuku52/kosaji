import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

test("macOS companion packaging rejects a thin Node launcher", {
  skip: process.platform !== "darwin",
}, () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "kosaji-runtime-test-"));
  try {
    const thinRuntime = join(temporaryDirectory, "node");
    const nodeLicense = join(temporaryDirectory, "LICENSE");
    writeFileSync(thinRuntime, "#!/bin/sh\nexit 0\n");
    chmodSync(thinRuntime, 0o755);
    writeFileSync(nodeLicense, "Test-only license fixture.\n");
    const result = spawnSync(process.execPath, ["scripts/package-companion.js"], {
      cwd: resolve("."),
      env: {
        ...process.env,
        KOSAJI_DOCS_NODE_RUNTIME: thinRuntime,
        KOSAJI_DOCS_NODE_LICENSE: nodeLicense,
      },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /runtime is not self-contained/);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
