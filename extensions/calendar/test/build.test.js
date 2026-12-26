"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const {
  buildExtension,
  deriveExtensionId,
  placeholderClientId,
  resolveExtensionId,
  resolveExtensionKey,
  resolveOAuthClientId
} = require("../scripts/build-extension.js");
const {
  archiveName,
  assertProductionManifest,
  collectFiles,
  createArchive,
  releaseEpochSeconds
} = require("../scripts/package-extension.js");

const root = path.resolve(__dirname, "..");

test("OAuth build configuration rejects malformed and missing production values", () => {
  assert.equal(resolveOAuthClientId({}), placeholderClientId);
  assert.equal(resolveExtensionId({}), "");
  assert.equal(resolveExtensionKey({}), "");
  assert.throws(
    () => resolveOAuthClientId({ KOSAJI_CALENDAR_OAUTH_CLIENT_ID: "bad" }),
    /invalid/u
  );
  assert.throws(
    () => resolveOAuthClientId({ KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG: "1" }),
    /required/u
  );
  assert.throws(
    () => resolveExtensionKey({
      KOSAJI_CALENDAR_EXTENSION_KEY: "bad",
      KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG: "1"
    }),
    /invalid/u
  );
  assert.throws(
    () => resolveExtensionId({
      KOSAJI_CALENDAR_EXTENSION_ID: "bad",
      KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG: "1"
    }),
    /invalid/u
  );
});

test("build creates a loadable extension without development files", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-build-"));
  try {
    const destination = path.join(temp, "extension");
    const result = buildExtension({
      projectRoot: root,
      destination,
      environment: {}
    });
    const files = collectFiles(destination);
    const manifest = JSON.parse(fs.readFileSync(path.join(destination, "manifest.json"), "utf8"));

    assert.equal(result.clientConfigured, false);
    assert.equal(result.extensionKeyConfigured, false);
    assert.equal(manifest.oauth2.client_id, placeholderClientId);
    assert.equal(Object.hasOwn(manifest, "key"), false);
    assert.equal(files.includes("src/background.js"), true);
    assert.equal(files.includes("PRIVACY.md"), true);
    assert.equal(files.some((file) => file.startsWith("test/")), false);
    assert.equal(files.some((file) => file.startsWith("scripts/")), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a development rebuild cannot replace the OAuth setup of the unpacked extension", () => {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-rebuild-"));
  try {
    for (const entry of ["_locales", "assets", "src", "LICENSE", "PRIVACY.md", "INSTALL.md", "manifest.template.json", "package.json"]) {
      fs.cpSync(path.join(root, entry), path.join(projectRoot, entry), { recursive: true });
    }
    const build = environment => buildExtension({ projectRoot, environment });
    const initial = build({});
    const configured = build({ KOSAJI_CALENDAR_OAUTH_CLIENT_ID: "123456789012-abcdefghijklmnop.apps.googleusercontent.com" });
    assert.equal(configured.destination, initial.destination);
    const preview = build({});
    assert.equal(preview.destination, path.join(projectRoot, "dist", "preview"));
    const manifest = folder => JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8"));
    assert.equal(manifest(preview.destination).oauth2.client_id, placeholderClientId);
    assert.deepEqual(manifest(configured.destination), configured.manifest);
    const client = { KOSAJI_CALENDAR_OAUTH_CLIENT_ID: configured.manifest.oauth2.client_id };
    const stable = build({ ...client, KOSAJI_CALENDAR_EXTENSION_KEY: "A".repeat(128) });
    assert.equal(build({}).destination, preview.destination);
    assert.throws(() => build(client), /KOSAJI_CALENDAR_EXTENSION_KEY/);
    assert.deepEqual(manifest(stable.destination), stable.manifest);
  } finally {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test("production build requires and embeds a stable extension identity", () => {
  const extensionKey = "A".repeat(128);
  const extensionId = deriveExtensionId(extensionKey);
  const clientId = "123456789012-abcdefghijklmnop.apps.googleusercontent.com";
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-production-"));
  try {
    const result = buildExtension({
      projectRoot: root,
      destination: path.join(temp, "extension"),
      environment: {
        KOSAJI_CALENDAR_EXTENSION_KEY: extensionKey,
        KOSAJI_CALENDAR_EXTENSION_ID: extensionId,
        KOSAJI_CALENDAR_OAUTH_CLIENT_ID: clientId,
        KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG: "1"
      }
    });
    assert.equal(result.extensionKeyConfigured, true);
    assert.equal(result.extensionId, extensionId);
    assert.equal(result.manifest.key, extensionKey);
    assert.equal(result.manifest.oauth2.client_id, clientId);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("packaged installation README links resolve inside the distributable", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-readme-"));
  try {
    const source = path.join(temp, "extension");
    const key = "A".repeat(128);
    buildExtension({ projectRoot: root, destination: source, environment: {
      KOSAJI_CALENDAR_EXTENSION_KEY: key,
      KOSAJI_CALENDAR_EXTENSION_ID: deriveExtensionId(key),
      KOSAJI_CALENDAR_OAUTH_CLIENT_ID: "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
      KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG: "1"
    } });
    const archive = createArchive({ source, destinationRoot: path.join(temp, "archives") });
    const readme = spawnSync("unzip", ["-p", archive, "README.md"], { encoding: "utf8" });
    assert.equal(readme.status, 0, readme.stderr);
    const listing = spawnSync("unzip", ["-Z1", archive], { encoding: "utf8" });
    assert.equal(listing.status, 0, listing.stderr);
    const files = new Set(listing.stdout.trim().split("\n"));
    const links = [...readme.stdout.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)]
      .map(match => match[1].split("#")[0])
      .filter(target => target && !/^[a-z]+:/iu.test(target));
    assert.ok(links.length > 0, "Keep the packaged policy/license references");
    for (const target of links) {
      assert.ok(fs.existsSync(path.join(source, target)), `Missing build README target: ${target}`);
      assert.ok(files.has(target), `Missing archive README target: ${target}`);
    }
    assert.equal(files.has("AGENTS.md"), false);
    assert.equal([...files].some(file => file.startsWith("docs/")), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("production build rejects a public key for a different Store item", () => {
  assert.throws(
    () => buildExtension({
      projectRoot: root,
      environment: {
        KOSAJI_CALENDAR_EXTENSION_KEY: "A".repeat(128),
        KOSAJI_CALENDAR_EXTENSION_ID: "a".repeat(32),
        KOSAJI_CALENDAR_OAUTH_CLIENT_ID:
          "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
        KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG: "1"
      }
    }),
    /does not match/u
  );
});

test("archive name follows the Kosaji release convention", () => {
  assert.equal(archiveName("0.1.0"), "kosaji-calendar-0.1.0.zip");
  assert.throws(() => archiveName("v0.1.0"), /valid Chrome extension version/u);
});

test("release packaging fails closed without production identity", () => {
  const packageValue = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.match(
    packageValue.scripts.package,
    /KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG=1/u
  );
  assert.match(packageValue.scripts.package, /npm run validate/u);
  assert.doesNotMatch(packageValue.scripts.validate, /npm run build/u);
  assert.throws(
    () => assertProductionManifest({
      oauth2: {
        client_id: placeholderClientId,
        scopes: ["https://www.googleapis.com/auth/calendar.events.readonly"]
      }
    }),
    /development OAuth/u
  );
  assert.throws(
    () => assertProductionManifest({
      oauth2: {
        client_id: "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
        scopes: ["https://www.googleapis.com/auth/calendar.events.readonly"]
      }
    }),
    /stable extension public key/u
  );
});

test("release file collection rejects symbolic links", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-symlink-"));
  try {
    fs.writeFileSync(path.join(temp, "real.txt"), "safe");
    fs.symlinkSync(path.join(temp, "real.txt"), path.join(temp, "linked.txt"));
    assert.throws(() => collectFiles(temp), /symbolic link/u);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("release archive creation packages only reviewed production files", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-package-"));
  try {
    const source = path.join(temp, "extension");
    const output = path.join(temp, "output");
    fs.mkdirSync(path.join(source, "src"), { recursive: true });
    fs.writeFileSync(path.join(source, "src", "worker.js"), "\"use strict\";\n");
    fs.writeFileSync(path.join(source, "manifest.json"), JSON.stringify({
      version: "0.1.5",
      key: "A".repeat(128),
      oauth2: {
        client_id: "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
        scopes: ["https://www.googleapis.com/auth/calendar.events.readonly"]
      }
    }));

    const archive = createArchive({ source, destinationRoot: output });
    const integrity = spawnSync("unzip", ["-tq", archive], { encoding: "utf8" });
    const listing = spawnSync("zipinfo", ["-1", archive], { encoding: "utf8" });
    assert.equal(integrity.status, 0, integrity.stdout || integrity.stderr);
    assert.equal(listing.status, 0, listing.stderr);
    assert.deepEqual(
      listing.stdout.trim().split("\n").sort(),
      ["manifest.json", "src/worker.js"]
    );
    assert.throws(
      () => createArchive({ source, destinationRoot: output }),
      /Bump the extension version/u
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("release archive creation is reproducible across source mtimes", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-reproducible-"));
  try {
    const source = path.join(temp, "extension");
    fs.mkdirSync(path.join(source, "src"), { recursive: true });
    fs.writeFileSync(path.join(source, "src", "worker.js"), "\"use strict\";\n");
    fs.writeFileSync(path.join(source, "manifest.json"), JSON.stringify({
      version: "0.1.5",
      key: "A".repeat(128),
      oauth2: {
        client_id: "123456789012-abcdefghijklmnop.apps.googleusercontent.com",
        scopes: ["https://www.googleapis.com/auth/calendar.events.readonly"]
      }
    }));
    const epochSeconds = 1_800_000_000;
    const first = createArchive({
      source,
      destinationRoot: path.join(temp, "first"),
      epochSeconds
    });
    const later = new Date((epochSeconds + 50_000) * 1000);
    fs.utimesSync(path.join(source, "manifest.json"), later, later);
    fs.utimesSync(path.join(source, "src", "worker.js"), later, later);
    const second = createArchive({
      source,
      destinationRoot: path.join(temp, "second"),
      epochSeconds
    });
    const digest = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    assert.equal(digest(first), digest(second));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("release epoch validates SOURCE_DATE_EPOCH", () => {
  assert.equal(
    releaseEpochSeconds(root, { SOURCE_DATE_EPOCH: "1800000000" }),
    1_800_000_000
  );
  assert.throws(
    () => releaseEpochSeconds(root, { SOURCE_DATE_EPOCH: "not-a-timestamp" }),
    /SOURCE_DATE_EPOCH/u
  );
});
