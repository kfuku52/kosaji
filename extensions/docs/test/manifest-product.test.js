import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";

const root = resolve(".");
const manifest = JSON.parse(
  readFileSync(resolve(root, "packages/extension/manifest.template.json"), "utf8"),
);

test("builds refuse a custom output directory containing tracked source files", t => {
  const project = mkdtempSync(join(tmpdir(), "kosaji-output-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const output = join(project, "custom");
  mkdirSync(output);
  writeFileSync(join(output, "notes.txt"), "keep");
  assert.equal(spawnSync("git", ["init", "-q", project]).status, 0);
  assert.equal(spawnSync("git", ["-C", project, "add", "custom/notes.txt"]).status, 0);
  const build = () => spawnSync(process.execPath, ["scripts/build-picker-site.js"], {
    cwd: root, encoding: "utf8", env: { ...process.env, KOSAJI_DOCS_PICKER_OUTPUT_DIR: output }
  });
  const result = build();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tracked files/);
  assert.equal(readFileSync(join(output, "notes.txt"), "utf8"), "keep");
  const nested = join(output, "nested");
  assert.equal(spawnSync("git", ["init", "-q", nested]).status, 0);
  assert.match(build().stderr, /contains a Git repository/);
  assert.ok(existsSync(join(nested, ".git", "HEAD")));
});

test("download builds require the production extension identity", () => {
  const temporary = mkdtempSync(join(tmpdir(), "kosaji-identity-test-"));
  try {
    const output = join(temporary, "extension");
    mkdirSync(output);
    writeFileSync(join(output, "manifest.json"), "previous build");
    for (const [key, pattern] of [
      ["", /stable extension public key is required/],
      ["not-a-key", /public key is invalid/],
      [Buffer.alloc(160, 7).toString("base64"), /does not match/],
    ]) {
      const result = spawnSync(process.execPath, ["scripts/build-extension.js"], {
        cwd: root, encoding: "utf8",
        env: { ...process.env, KOSAJI_DOCS_EXTENSION_OUTPUT_DIR: output,
          KOSAJI_DOCS_OAUTH_CLIENT_ID: "000000000000-development-only.apps.googleusercontent.com",
          KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG: "",
          KOSAJI_DOCS_REQUIRE_STABLE_ID: "1", KOSAJI_DOCS_EXTENSION_KEY: key },
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, pattern);
      assert.equal(readFileSync(join(output, "manifest.json"), "utf8"), "previous build");
    }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});

test("product manifest exposes localized brand, icons, options, and strict CSP", () => {
  assert.equal(manifest.version, PRODUCT_VERSION);
  assert.equal(manifest.default_locale, "en");
  assert.equal(manifest.name, "__MSG_extension_name__");
  assert.equal(manifest.content_security_policy.extension_pages.includes("script-src 'self'"), true);
  assert.equal(manifest.sandbox, undefined);
  assert.equal(manifest.content_security_policy.sandbox, undefined);
  assert.equal(manifest.options_ui.page, "options.html");
  assert.deepEqual(manifest.permissions, ["identity", "nativeMessaging", "sidePanel"]);
  assert.deepEqual(manifest.side_panel, { default_path: "sidepanel.html" });
  assert.deepEqual(manifest.content_scripts[0].js, ["content-script.js", "find-spaces.js", "reference-navigation.js"]);
  assert.deepEqual(manifest.host_permissions, ["https://docs.googleapis.com/*", "https://www.googleapis.com/drive/v3/files"]);
  assert.deepEqual(manifest.oauth2.scopes, ["https://www.googleapis.com/auth/drive.file"]);
  for (const size of ["16", "32", "48", "128"]) {
    assert.equal(existsSync(resolve(root, "packages/extension", manifest.icons[size])), true);
  }
  for (const locale of ["en", "ja"]) {
    const messages = JSON.parse(
      readFileSync(resolve(root, `packages/extension/_locales/${locale}/messages.json`), "utf8"),
    );
    assert.ok(messages.extension_name?.message);
    assert.ok(messages.extension_description?.message);
  }
});

test("built extension core exports every symbol its modules import", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "kosaji-docs-core-"));
  const buildDirectory = join(temporary, "extension");
  try {
    const build = spawnSync(process.execPath, ["scripts/build-extension.js"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        KOSAJI_DOCS_EXTENSION_OUTPUT_DIR: buildDirectory,
        KOSAJI_DOCS_OAUTH_CLIENT_ID: "000000000000-development-only.apps.googleusercontent.com",
      },
    });
    assert.equal(build.status, 0, build.stderr);
    const core = await import(pathToFileURL(join(buildDirectory, "lib", "core.js")).href);
    for (const file of [
      "background.js",
      "google-docs-integration.js",
      "document-session.js",
      "anchor-transaction.js",
      "reference-service.js",
      "reference-changes.js",
      "ai-model.js",
      "ai-panel.js",
      "ai-results.js",
      "ai-rewrite.js",
      "lib/ai-review.js",
      "reference-index.js",
      "reference-report.js",
      "panel-model.js",
      "sidepanel.js",
    ]) {
      const source = readFileSync(join(buildDirectory, file), "utf8");
      for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']\.\/lib\/core\.js["']/g)) {
        for (const imported of match[1].split(",").map((name) => name.trim()).filter(Boolean)) {
          const name = imported.split(/\s+as\s+/)[0];
          assert.ok(Object.hasOwn(core, name), `${file} imports missing core export ${name}`);
        }
      }
    }
    assert.equal(typeof core.anchorText, "function");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("production extension builds fail closed without release OAuth configuration", () => {
  const env = { ...process.env, KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG: "1" };
  delete env.KOSAJI_DOCS_OAUTH_CLIENT_ID;
  const result = spawnSync(process.execPath, ["scripts/build-extension.js"], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Production extension configuration is required/);

  const malformed = spawnSync(process.execPath, ["scripts/build-extension.js"], {
    cwd: root,
    env: {
      ...process.env,
      KOSAJI_DOCS_OAUTH_CLIENT_ID: "configured-but-not-a-google-client",
    },
    encoding: "utf8",
  });
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /KOSAJI_DOCS_OAUTH_CLIENT_ID is invalid/);
});

test("extension packaging rejects placeholder builds unless validation explicitly allows them", () => {
  const temporary = mkdtempSync(join(tmpdir(), "kosaji-docs-extension-"));
  const buildDirectory = join(temporary, "extension");
  const archive = join(temporary, "extension.zip");
  const secondArchive = join(temporary, "extension-second.zip");
  try {
    const placeholderEnvironment = {
      ...process.env,
      KOSAJI_DOCS_EXTENSION_OUTPUT_DIR: buildDirectory,
    };
    delete placeholderEnvironment.KOSAJI_DOCS_OAUTH_CLIENT_ID;
    delete placeholderEnvironment.KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG;
    delete placeholderEnvironment.KOSAJI_DOCS_ALLOW_DEVELOPMENT_PACKAGE;
    const build = spawnSync(process.execPath, ["scripts/build-extension.js"], {
      cwd: root,
      env: placeholderEnvironment,
      encoding: "utf8",
    });
    assert.equal(build.status, 0, build.stderr);
    const rejected = spawnSync(process.execPath, ["scripts/package-extension.js"], {
      cwd: root,
      env: {
        ...placeholderEnvironment,
        KOSAJI_DOCS_EXTENSION_BUILD_DIR: buildDirectory,
        KOSAJI_DOCS_EXTENSION_ARCHIVE: archive,
      },
      encoding: "utf8",
    });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /Refusing to package an extension with development OAuth/);
    assert.equal(existsSync(archive), false);

    const productionBuild = spawnSync(process.execPath, ["scripts/build-extension.js"], {
      cwd: root,
      env: {
        ...process.env,
        KOSAJI_DOCS_EXTENSION_OUTPUT_DIR: buildDirectory,
        KOSAJI_DOCS_OAUTH_CLIENT_ID:
          "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
        KOSAJI_DOCS_PICKER_URL: "https://picker.example.org/picker/",
        KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG: "1",
      },
      encoding: "utf8",
    });
    assert.equal(productionBuild.status, 0, productionBuild.stderr);
    assert.ok(readFileSync(join(buildDirectory, "background.js"), "utf8").includes('"https://picker.example.org/picker/"'));
    const packaged = spawnSync(process.execPath, ["scripts/package-extension.js"], {
      cwd: root,
      env: {
        ...process.env,
        KOSAJI_DOCS_EXTENSION_BUILD_DIR: buildDirectory,
        KOSAJI_DOCS_EXTENSION_ARCHIVE: archive,
      },
      encoding: "utf8",
    });
    assert.equal(packaged.status, 0, packaged.stderr);
    assert.equal(existsSync(archive), true);
    const packagedAgain = spawnSync(process.execPath, ["scripts/package-extension.js"], {
      cwd: root,
      env: {
        ...process.env,
        KOSAJI_DOCS_EXTENSION_BUILD_DIR: buildDirectory,
        KOSAJI_DOCS_EXTENSION_ARCHIVE: secondArchive,
      },
      encoding: "utf8",
    });
    assert.equal(packagedAgain.status, 0, packagedAgain.stderr);
    assert.deepEqual(readFileSync(secondArchive), readFileSync(archive));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("a new extension package attempt removes a stale release archive first", () => {
  const temporary = mkdtempSync(join(tmpdir(), "kosaji-docs-stale-"));
  const archive = join(temporary, "extension.zip");
  try {
    writeFileSync(archive, "stale");
    const cleared = spawnSync(process.execPath, ["scripts/clear-extension-package.js"], {
      cwd: root,
      env: {
        ...process.env,
        KOSAJI_DOCS_EXTENSION_ARCHIVE: archive,
      },
      encoding: "utf8",
    });
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.equal(existsSync(archive), false);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("validation artifacts never inherit production credentials", () => {
  const temporary = mkdtempSync(join(tmpdir(), "kosaji-docs-validation-"));
  const validation = join(temporary, "validation");
  try {
    mkdirSync(validation);
    writeFileSync(join(validation, "notes.txt"), "keep");
    const result = spawnSync(process.execPath, ["scripts/build-validation-artifacts.js"], {
      cwd: root,
      env: {
        ...process.env,
        KOSAJI_DOCS_VALIDATION_OUTPUT_DIR: validation,
        KOSAJI_DOCS_OAUTH_CLIENT_ID:
          "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
        KOSAJI_DOCS_PICKER_URL: "https://picker.example.org/picker/",
        KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG: "1",
        KOSAJI_DOCS_HOSTED_PICKER_API_KEY: `AIza${"A".repeat(35)}`,
        KOSAJI_DOCS_REQUIRE_HOSTED_PICKER_CONFIG: "1",
      },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(validation, "notes.txt"), "utf8"), "keep");
    const builtManifest = JSON.parse(
      readFileSync(join(validation, "extension", "manifest.json"), "utf8"),
    );
    assert.match(builtManifest.oauth2.client_id, /development-only/);
    assert.match(
      readFileSync(join(validation, "picker-site", "picker", "config.js"), "utf8"),
      /development-only-picker-api-key/,
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("a configured client requires one exact HTTPS Picker URL controlled by the builder", t => {
  const temp = mkdtempSync(join(tmpdir(), "kosaji-picker-origin-"));
  const output = join(temp, "extension");
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  for (const value of ["", "http://picker.example.org/picker/", "https://user@picker.example.org/picker/",
    "https://picker.example.org/picker/?x", "https://picker.example.org/picker/#fragment", "https://picker.example.invalid/picker/"]) {
    const result = spawnSync(process.execPath, ["scripts/build-extension.js"], {
      cwd: root, encoding: "utf8",
      env: { ...process.env, KOSAJI_DOCS_EXTENSION_OUTPUT_DIR: output,
        KOSAJI_DOCS_OAUTH_CLIENT_ID: "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
        KOSAJI_DOCS_PICKER_URL: value },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /KOSAJI_DOCS_PICKER_URL/);
  }
});
