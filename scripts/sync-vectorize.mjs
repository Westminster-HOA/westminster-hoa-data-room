import fs from "node:fs";
import path from "node:path";

const chunkDir = process.argv[2] || "dist/search-index/chunks";
const cachePath = process.argv[3] || "vector-cache.json";
const endpoint = process.env.VECTOR_SYNC_URL ||
  "https://rag.westminsterhoa.com/sync";
const tokenUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const tokenRequestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
if (!tokenUrl || !tokenRequestToken) {
  throw new Error("GitHub Actions OIDC token environment is required.");
}

const previous = fs.existsSync(cachePath)
  ? JSON.parse(fs.readFileSync(cachePath, "utf8"))
  : { version: 2, hashes: {} };
if (previous.version !== 2) Object.assign(previous, { version: 2, hashes: {} });
if (!previous.hashes) throw new Error("Invalid vector cache.");

async function actionsToken() {
  const separator = tokenUrl.includes("?") ? "&" : "?";
  const response = await fetch(`${tokenUrl}${separator}audience=westminster-vectorize`, {
    headers: { Authorization: `bearer ${tokenRequestToken}` }
  });
  if (!response.ok) throw new Error(`GitHub OIDC token failed: ${response.status}`);
  const payload = await response.json();
  if (!payload.value) throw new Error("GitHub OIDC token response is empty.");
  return payload.value;
}
let oidcToken;
let oidcExpiresAt = 0;
async function currentActionsToken() {
  if (oidcToken && Date.now() < oidcExpiresAt) return oidcToken;
  oidcToken = await actionsToken();
  const payload = JSON.parse(Buffer.from(oidcToken.split(".")[1], "base64url").toString());
  oidcExpiresAt = Math.max(Date.now(), payload.exp * 1000 - 30_000);
  return oidcToken;
}

const chunks = fs.readdirSync(chunkDir)
  .filter(name => name.endsWith(".json"))
  .map(name => {
    const file = JSON.parse(fs.readFileSync(path.join(chunkDir, name), "utf8"));
    return { ...file, cacheHash: `${file.sha256}:${file.text.length}:${file.title}` };
  })
  .filter(chunk => chunk.text.trim());
const changed = chunks.filter(chunk => previous.hashes[chunk.id] !== chunk.cacheHash);
const currentIds = new Set(chunks.map(chunk => chunk.id));
const removed = Object.keys(previous.hashes)
  .filter(id => !currentIds.has(id) && !/^\d{6}$/.test(id));
const previousIdsByHash = new Map();
for (const [id, hash] of Object.entries(previous.hashes)) {
  if (/^\d{6}$/.test(id)) previousIdsByHash.set(hash, id);
}
console.log(`Synchronizing ${changed.length} changed text chunks; ${chunks.length} searchable chunks total.`);
for (let offset = 0; offset < changed.length; offset += 4) {
  const batch = changed.slice(offset, offset + 4);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await currentActionsToken()}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(batch.map(chunk => ({
      id: chunk.id,
      text: chunk.text.slice(0, 6000),
      title: chunk.title,
      url: chunk.url,
      method: chunk.method,
      sha256: chunk.sha256
    })))
  });
  if (!response.ok) throw new Error(`Vector sync failed: ${response.status} ${await response.text()}`);
  const oldIds = batch.map(chunk => previousIdsByHash.get(chunk.cacheHash)).filter(Boolean);
  if (oldIds.length) {
    const cleanup = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await currentActionsToken()}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ deleteIds: oldIds })
    });
    if (!cleanup.ok) throw new Error(`Old vector deletion failed: ${cleanup.status} ${await cleanup.text()}`);
  }
  for (const chunk of batch) previous.hashes[chunk.id] = chunk.cacheHash;
  previous.version = 2;
  fs.writeFileSync(cachePath, `${JSON.stringify(previous, null, 2)}\n`);
  if ((offset / 4 + 1) % 100 === 0) {
    console.log(`Synchronized ${offset + batch.length} of ${changed.length} changed chunks.`);
  }
}
for (let offset = 0; offset < removed.length; offset += 1000) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await currentActionsToken()}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ deleteIds: removed.slice(offset, offset + 1000) })
  });
  if (!response.ok) throw new Error(`Vector deletion failed: ${response.status} ${await response.text()}`);
}

const next = { version: 2, hashes: {} };
for (const chunk of chunks) next.hashes[chunk.id] = chunk.cacheHash;
fs.writeFileSync(cachePath, `${JSON.stringify(next, null, 2)}\n`);
console.log(`Vectorize synchronized ${changed.length} changed chunks and removed ${removed.length}; ${chunks.length} total.`);
