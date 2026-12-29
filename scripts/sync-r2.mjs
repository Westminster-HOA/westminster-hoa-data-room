import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const MAX_ASSET_BYTES = 25 * 1024 * 1024;

function uploadFile(file, sourceDir) {
  for (const name of ["RCLONE_CONFIG_R2_ACCESS_KEY_ID", "RCLONE_CONFIG_R2_SECRET_ACCESS_KEY", "RCLONE_CONFIG_R2_ENDPOINT"]) {
    if (!process.env[name]) throw new Error(`Missing ${name}; configure the R2 upload credentials before syncing oversized documents.`);
  }
  execFileSync("rclone", [
    "copyto", path.join(sourceDir, file.path), `r2:westminster-hoa-data/${file.objectKey}`,
    "--checksum", "--s3-no-check-bucket",
    "--header-upload", "Cache-Control: public, max-age=0, must-revalidate"
  ], { stdio: "inherit" });
}

export async function syncR2({ sourceDir = "shared-files", manifestPath = "r2-files.json", upload = uploadFile } = {}) {
  const files = [];
  async function scan(relative = "") {
    for (const entry of fs.readdirSync(path.join(sourceDir, relative), { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "Thumbs.db") continue;
      const filePath = relative ? `${relative}/${entry.name}` : entry.name;
      const fullPath = path.join(sourceDir, filePath);
      if (entry.isSymbolicLink()) throw new Error(`Symbolic links are not supported: ${filePath}`);
      if (entry.isDirectory()) {
        await scan(filePath);
      } else if (entry.isFile()) {
        const { size } = fs.statSync(fullPath);
        if (size <= MAX_ASSET_BYTES) continue;
        const hash = createHash("sha256");
        for await (const chunk of fs.createReadStream(fullPath)) hash.update(chunk);
        const sha256 = hash.digest("hex");
        files.push({ path: filePath, size, sha256, objectKey: `files/${sha256}/${filePath}` });
      }
    }
  }
  await scan();
  files.sort((a, b) => a.path.localeCompare(b.path));
  for (const file of files) await upload(file, sourceDir);
  fs.writeFileSync(manifestPath, JSON.stringify({ files }, null, 2) + "\n");
  for (const file of files) fs.unlinkSync(path.join(sourceDir, file.path));
  console.log(`Uploaded ${files.length} oversized documents to R2; published their metadata for the portal.`);
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await syncR2();
}
