import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildFilesManifest } from "./build-files-manifest.mjs";

const PROJECT_DIR = fileURLToPath(new URL("../", import.meta.url));

export function buildDataRoom({ sourceDir = path.join(PROJECT_DIR, "shared-files"), siteDir = path.join(PROJECT_DIR, "dist"), r2ManifestPath = path.join(PROJECT_DIR, "r2-files.json") } = {}) {
  const manifest = buildFilesManifest({ sourceDir, siteDir, r2ManifestPath });
  fs.copyFileSync(path.join(PROJECT_DIR, "public/_headers"), path.join(siteDir, "_headers"));
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  buildDataRoom();
}
