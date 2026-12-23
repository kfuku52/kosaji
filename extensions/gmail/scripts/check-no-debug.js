const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const patterns = [
  /\bTODO\b/,
  /\bFIXME\b/,
  /console\.log/,
  /\bdebugger\b/
];
const scannedRoots = [
  "scripts",
  "src",
  "test",
  "prototype/ai-reply/calendar"
];
const extensions = new Set([
  ".cjs",
  ".js",
  ".mjs",
  ".ts",
  ".tsx",
  ".html",
  ".css",
  ".md",
  ".json",
  ".sh",
  ".xml",
  ".yaml",
  ".yml"
]);

function walk(directory) {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...walk(fullPath));
    } else if (extensions.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }

  return files;
}

const failures = [];

for (const scannedRoot of scannedRoots) {
  for (const filePath of walk(path.join(root, scannedRoot))) {
    const relativePath = path.relative(root, filePath);
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

    lines.forEach((line, index) => {
      if (patterns.some((pattern) => pattern.test(line))) {
        failures.push(`${relativePath}:${index + 1}: ${line.trim()}`);
      }
    });
  }
}

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
