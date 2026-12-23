import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { assertSafeOutputDirectory } from "./build-output.js";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const source = join(root, "picker-site");
const output = process.env.KOSAJI_DOCS_PICKER_OUTPUT_DIR
  ? resolve(process.env.KOSAJI_DOCS_PICKER_OUTPUT_DIR)
  : join(root, "dist", "picker-site");
assertSafeOutputDirectory(output);
const pickerOutput = join(output, "picker");
const developerKey = process.env.KOSAJI_DOCS_HOSTED_PICKER_API_KEY
  ?? "development-only-picker-api-key";
const requireProductionConfiguration =
  process.env.KOSAJI_DOCS_REQUIRE_HOSTED_PICKER_CONFIG === "1";

if (
  requireProductionConfiguration
  && !process.env.KOSAJI_DOCS_HOSTED_PICKER_API_KEY
) {
  throw new Error("Hosted Picker production configuration is required.");
}
if (!/^(?:AIza[A-Za-z0-9_-]{35}|development-only-picker-api-key)$/.test(developerKey)) {
  throw new Error("KOSAJI_DOCS_HOSTED_PICKER_API_KEY is invalid.");
}

const extensionId = process.env.KOSAJI_DOCS_EXTENSION_ID || "";
const project = process.env.KOSAJI_DOCS_PROJECT_NUMBER || "";
if (requireProductionConfiguration || process.env.KOSAJI_DOCS_HOSTED_PICKER_API_KEY || extensionId || project) {
  if (!/^[a-p]{32}$/.test(extensionId) || !/^[1-9][0-9]{5,29}$/.test(project)) {
    throw new Error("Set KOSAJI_DOCS_EXTENSION_ID and KOSAJI_DOCS_PROJECT_NUMBER for the hosted Picker.");
  }
}
rmSync(output, { recursive: true, force: true });
mkdirSync(pickerOutput, { recursive: true });
for (const file of ["index.html", "picker.js", "styles.css"]) {
  cpSync(join(source, file), join(pickerOutput, file));
}
cpSync(
  join(root, "packages", "extension", "assets", "kosaji-mark.svg"),
  join(pickerOutput, "kosaji-mark.svg"),
);
const configuration = readFileSync(join(source, "config.template.js"), "utf8")
  .replace("__PICKER_API_KEY__", developerKey)
  .replace("__PROJECT_NUMBER__", project)
  .replace("__EXTENSION_ID__", extensionId || "disabled");
writeFileSync(join(pickerOutput, "config.js"), configuration);
process.stdout.write(
  `Built hosted Picker with ${
    process.env.KOSAJI_DOCS_HOSTED_PICKER_API_KEY
      ? "configured"
      : "development-placeholder"
  } API key.\n`,
);
