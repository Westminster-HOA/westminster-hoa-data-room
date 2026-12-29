import fs from "node:fs";
import path from "node:path";

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const indexName = process.env.VECTORIZE_INDEX || "westminster-hoa-search";
const chunkDir = process.argv[2] || "dist/search-index/chunks";
const cachePath = process.argv[3] || "vector-cache.json";
if (!accountId || !token) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required.");

const previous = fs.existsSync(cachePath)
  ? JSON.parse(fs.readFileSync(cachePath, "utf8"))
  : { version: 1, hashes: {} };
if (previous.version !== 1 || !previous.hashes) throw new Error("Invalid vector cache.");

async function cloudflare(path, options) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...options.headers
    }
  });
  if (!response.ok) {
    throw new Error(`${options.method || "GET"} ${path} failed: ${response.status} ${await response.text()}`);
  }
  return response;
}

async function embeddings(texts) {
  const response = await cloudflare("/ai/run/@cf/baai/bge-m3", {
    method: "POST",
    body: JSON.stringify({ text: texts })
  });
  const payload = await response.json();
  if (!Array.isArray(payload.result?.data)) throw new Error("Workers AI returned no embeddings.");
  return payload.result.data;
}

const chunks = fs.readdirSync(chunkDir)
  .filter(name => name.endsWith(".json"))
  .map(name => {
    const file = JSON.parse(fs.readFileSync(path.join(chunkDir, name), "utf8"));
    return { ...file, cacheHash: `${file.sha256}:${file.text.length}:${file.title}` };
  });
const changed = chunks.filter(chunk => previous.hashes[chunk.id] !== chunk.cacheHash);
const currentIds = new Set(chunks.map(chunk => chunk.id));
const removed = Object.keys(previous.hashes).filter(id => !currentIds.has(id));

for (let offset = 0; offset < changed.length; offset += 32) {
  const batch = changed.slice(offset, offset + 32);
  const vectors = await embeddings(batch.map(chunk => chunk.text.slice(0, 6000)));
  if (vectors.length !== batch.length) throw new Error("Workers AI returned an incomplete embedding batch.");
  const body = batch.map((chunk, index) => JSON.stringify({
    id: chunk.id,
    values: vectors[index]
  })).join("\n");
  await cloudflare(`/vectorize/v2/indexes/${indexName}/upsert`, {
    method: "POST",
    headers: { "Content-Type": "application/x-ndjson" },
    body
  });
}

for (let offset = 0; offset < removed.length; offset += 1000) {
  const ids = removed.slice(offset, offset + 1000);
  await cloudflare(`/vectorize/v2/indexes/${indexName}/delete_by_ids`, {
    method: "POST",
    body: JSON.stringify({ ids })
  });
}

const next = { version: 1, hashes: {} };
for (const chunk of chunks) next.hashes[chunk.id] = chunk.cacheHash;
fs.writeFileSync(cachePath, `${JSON.stringify(next, null, 2)}\n`);
console.log(`Vectorize synchronized ${changed.length} changed chunks and removed ${removed.length}; ${chunks.length} total.`);
