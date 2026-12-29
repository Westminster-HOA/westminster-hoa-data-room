import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { syncR2, MAX_ASSET_BYTES } from "../scripts/sync-r2.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-r2-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, "shared-files");
  fs.mkdirSync(path.join(sourceDir, "Finance"), { recursive: true });
  return { sourceDir, manifestPath: path.join(root, "r2-files.json") };
}

function sizedFile(sourceDir, name, size) {
  const file = path.join(sourceDir, name);
  const descriptor = fs.openSync(file, "w");
  fs.ftruncateSync(descriptor, size);
  fs.closeSync(descriptor);
  return file;
}

test("uploads only files above 25 MiB before replacing their GitHub copies with metadata", async t => {
  const config = fixture(t);
  const exact = sizedFile(config.sourceDir, "Finance/exact.pdf", MAX_ASSET_BYTES);
  const large = sizedFile(config.sourceDir, "Finance/large & scanned.pdf", MAX_ASSET_BYTES + 1);
  const uploads = [];
  const files = await syncR2({
    ...config,
    upload: async file => {
      assert.equal(fs.existsSync(large), true);
      assert.equal(fs.existsSync(config.manifestPath), false);
      uploads.push(file.path);
    }
  });
  assert.deepEqual(uploads, ["Finance/large & scanned.pdf"]);
  assert.equal(fs.existsSync(exact), true);
  assert.equal(fs.existsSync(large), false);
  assert.equal(files[0].size, MAX_ASSET_BYTES + 1);
  assert.match(files[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(files[0].objectKey, `files/${files[0].sha256}/Finance/large & scanned.pdf`);
  assert.deepEqual(JSON.parse(fs.readFileSync(config.manifestPath)), { files });
});

test("an upload failure leaves files and the previous manifest intact", async t => {
  const config = fixture(t);
  const large = sizedFile(config.sourceDir, "Finance/large.pdf", MAX_ASSET_BYTES + 1);
  fs.writeFileSync(config.manifestPath, '{"files":[]}');
  await assert.rejects(syncR2({
    ...config,
    upload: async () => { throw new Error("Fixture upload failed"); }
  }), /Fixture upload failed/);
  assert.equal(fs.existsSync(large), true);
  assert.equal(fs.readFileSync(config.manifestPath, "utf8"), '{"files":[]}');
});

test("removed oversized files disappear from metadata without requiring an R2 deletion", async t => {
  const config = fixture(t);
  fs.writeFileSync(config.manifestPath, '{"files":[{"path":"removed.pdf"}]}');
  await syncR2({ ...config, upload: async () => assert.fail("No upload expected") });
  assert.deepEqual(JSON.parse(fs.readFileSync(config.manifestPath)), { files: [] });
});
