import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSearchIndex, extractFile } from "../scripts/build-search-index.mjs";
import { buildSearchAssets } from "../scripts/build-search-assets.mjs";

test("search cache reuses unchanged files and removes deleted records", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-search-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, "shared-files");
  const cachePath = path.join(root, "search-cache.json");
  const r2ManifestPath = path.join(root, "r2-files.json");
  fs.mkdirSync(sourceDir);
  fs.writeFileSync(path.join(sourceDir, "example.pdf"), "fixture");
  let extractions = 0;
  const extract = file => {
    extractions += 1;
    return { text: `Extracted ${path.basename(file)}`, method: "fixture" };
  };
  const options = {
    sourceDir,
    r2ManifestPath,
    cachePath,
    publicOrigin: "https://data.example",
    extract
  };

  const first = buildSearchIndex(options);
  const second = buildSearchIndex(options);
  assert.equal(extractions, 1);
  assert.equal(first[0].text, second[0].text);
  assert.equal(first[0].url, "https://data.example/files/example.pdf");
  assert.equal(first[0].method, "fixture");

  fs.unlinkSync(path.join(sourceDir, "example.pdf"));
  assert.deepEqual(buildSearchIndex(options), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(cachePath)).files, {});
});

test("search extraction redacts credential-like identifiers", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-redaction-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "credentials.txt");
  const syntheticIdentifier = `AC${"1234567890abcdef".repeat(2)}`;
  fs.writeFileSync(file, `account ${syntheticIdentifier} remains public`);
  const result = extractFile(file);
  assert.equal(result.method, "plain-text");
  assert.match(result.text, /\[REDACTED_TWILIO_ACCOUNT_SID\]/);
  assert.equal(result.text.includes(syntheticIdentifier), false);
});

test("search chunk IDs remain stable when another file is inserted earlier", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-vector-id-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = {
    title: "Finance/report.pdf (part 2)",
    url: "https://data.example/files/report.pdf",
    text: "stable text",
    method: "pdf-text",
    chunk: 1,
    sha256: "a".repeat(64)
  };
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  buildSearchAssets([entry], first);
  buildSearchAssets([{
    ...entry,
    title: "AAA/new.pdf",
    url: "https://data.example/files/new.pdf",
    chunk: 0,
    sha256: "b".repeat(64)
  }, entry], second);
  const firstId = JSON.parse(fs.readFileSync(path.join(first, "search-index/candidates.json"))).candidates[0].id;
  const secondId = JSON.parse(fs.readFileSync(path.join(second, "search-index/candidates.json"))).candidates[1].id;
  assert.equal(firstId, secondId);
  assert.match(firstId, /^[a-f0-9]{32}$/);
});
