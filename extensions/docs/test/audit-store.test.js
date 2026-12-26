import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const auditModule = new URL("../packages/bridge/src/audit.js", import.meta.url).href;
const runtimeModule = new URL("../packages/bridge/src/runtime.js", import.meta.url).href;

test("a recovery write never reuses stale temporary files and cleans up its own failed replacement", () => {
  const home = mkdtempSync(join(tmpdir(), "kosaji-audit-test-"));
  try {
    const script = `
      import assert from "node:assert/strict";
      import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
      import { ensureRuntimeDirectory, runtimePaths } from ${JSON.stringify(runtimeModule)};
      import { writeIdempotency } from ${JSON.stringify(auditModule)};
      ensureRuntimeDirectory();
      const paths = runtimePaths();
      const stale = paths.idempotency + "." + process.pid + ".tmp";
      writeFileSync(stale, "interrupted");
      chmodSync(stale, 0o644);
      writeIdempotency({});
      assert.equal(statSync(paths.idempotency).mode & 0o777, 0o600);
      assert.equal(readFileSync(stale, "utf8"), "interrupted");
      renameSync(paths.idempotency, paths.idempotency + ".previous");
      mkdirSync(paths.idempotency);
      const before = readdirSync(paths.directory).sort();
      assert.throws(() => writeIdempotency({}));
      assert.deepEqual(readdirSync(paths.directory).sort(), before);
      assert.equal(readFileSync(stale, "utf8"), "interrupted");
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, HOME: home }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("writes idempotency state atomically with owner-only permissions and fails closed on corruption", () => {
  const temporaryHome = mkdtempSync(join(tmpdir(), "kosaji-audit-test-"));
  try {
    const writeScript = `
      import { ensureRuntimeDirectory, runtimePaths } from ${JSON.stringify(runtimeModule)};
      import { readIdempotency, writeIdempotency } from ${JSON.stringify(auditModule)};
      ensureRuntimeDirectory();
      if (JSON.stringify(readIdempotency()) !== "{}") process.exit(1);
      writeIdempotency({});
      if (JSON.stringify(readIdempotency()) !== "{}") process.exit(2);
      process.stdout.write(JSON.stringify(runtimePaths()));
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", writeScript], {
      env: { ...process.env, HOME: temporaryHome },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const paths = JSON.parse(result.stdout);
    assert.equal(statSync(paths.directory).mode & 0o777, 0o700);
    assert.equal(statSync(paths.idempotency).mode & 0o777, 0o600);
    assert.deepEqual(
      readdirSync(paths.directory).filter((name) => name.endsWith(".tmp")),
      [],
    );
    assert.deepEqual(JSON.parse(readFileSync(paths.idempotency, "utf8")), {});

    const readScript = `
      import { readIdempotency } from ${JSON.stringify(auditModule)};
      try {
        readIdempotency();
        process.exit(3);
      } catch (error) {
        process.stdout.write(error.code ?? "");
      }
    `;
    const corruptedResult = Buffer.from(JSON.stringify({
      ["a".repeat(64)]: { at: new Date().toISOString(), requestHash: "b".repeat(64), result: { activeFieldId: "ABCDEF" } },
    }));
    corruptedResult[corruptedResult.indexOf("ABCDEF")] = 0xff;
    for (const invalid of ["{broken", "[]", corruptedResult]) {
      writeFileSync(paths.idempotency, invalid);
      const corrupt = spawnSync(process.execPath, ["--input-type=module", "-e", readScript], {
        env: { ...process.env, HOME: temporaryHome },
        encoding: "utf8",
      });
      assert.equal(corrupt.status, 0, corrupt.stderr);
      assert.equal(corrupt.stdout, "IDEMPOTENCY_STORE_CORRUPT");
      assert.deepEqual(readFileSync(paths.idempotency), Buffer.from(invalid));
    }
  } finally {
    rmSync(temporaryHome, { recursive: true, force: true });
  }
});

test("rotates the bounded audit log with owner-only permissions", () => {
  const temporaryHome = mkdtempSync(join(tmpdir(), "kosaji-audit-rotation-test-"));
  try {
    const script = `
      import { writeFileSync } from "node:fs";
      import { ensureRuntimeDirectory, runtimePaths } from ${JSON.stringify(runtimeModule)};
      import { appendAudit, AUDIT_LOG_MAX_BYTES } from ${JSON.stringify(auditModule)};
      const paths = ensureRuntimeDirectory();
      writeFileSync(paths.audit, "x".repeat(AUDIT_LOG_MAX_BYTES - 1), { mode: 0o600 });
      appendAudit({ operation: "insertCitation", itemKeys: [], status: "success" });
      process.stdout.write(JSON.stringify(paths));
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, HOME: temporaryHome },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const paths = JSON.parse(result.stdout);
    assert.equal(statSync(paths.audit).mode & 0o777, 0o600);
    assert.equal(statSync(paths.auditPrevious).mode & 0o777, 0o600);
    assert.equal(statSync(paths.auditPrevious).size, 5 * 1024 * 1024 - 1);
    assert.match(readFileSync(paths.audit, "utf8"), /"operation":"insertCitation"/);
  } finally {
    rmSync(temporaryHome, { recursive: true, force: true });
  }
});
