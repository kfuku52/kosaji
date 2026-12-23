#!/usr/bin/env node
import { rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const archive = process.env.KOSAJI_DOCS_EXTENSION_ARCHIVE
  ? resolve(process.env.KOSAJI_DOCS_EXTENSION_ARCHIVE)
  : resolve(root, "artifacts", "kosaji-cite-extension.zip");

rmSync(archive, { force: true });
