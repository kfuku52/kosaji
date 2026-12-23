const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const patterns = [
  /\bTODO\b/,
  /\bFIXME\b/,
  /console\.log/,
  /\bdebugger\b/
];
const scannedRoots = ["scripts", "src", "test"];
const extensions = new Set([
  ".cjs", ".css", ".html", ".js", ".json", ".md", ".mjs",
  ".sh", ".ts", ".tsx", ".xml", ".yaml", ".yml"
]);

function walk(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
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
    fs.readFileSync(filePath, "utf8").split(/\r?\n/).forEach((line, index) => {
      if (patterns.some((pattern) => pattern.test(line))) {
        failures.push(`${relativePath}:${index + 1}: ${line.trim()}`);
      }
    });
  }
}

if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exit(1);
}
