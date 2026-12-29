import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SHARDS = "abcdefghijklmnopqrstuvwxyz0123456789_";

function terms(text) {
  return String(text || "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/)
    .filter(term => term.length > 2);
}

function shardFor(term) {
  const first = term[0] || "_";
  return SHARDS.includes(first) ? first : "_";
}

export function buildSearchAssets(entries, siteDir) {
  const output = path.join(siteDir, "search-index");
  const chunksDir = path.join(output, "chunks");
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(chunksDir, { recursive: true });
  const shards = Object.fromEntries([...SHARDS].map(shard => [shard, {}]));
  const grouped = new Map();

  entries.forEach((entry, index) => {
    const id = crypto.createHash("sha256")
      .update(`${entry.url}\n${entry.title}\n${entry.chunk ?? index}\n${entry.sha256}`)
      .digest("hex")
      .slice(0, 32);
    const body = terms(entry.text);
    const title = new Set(terms(entry.title));
    const frequencies = new Map();
    for (const term of body) frequencies.set(term, (frequencies.get(term) || 0) + 1);
    for (const term of title) frequencies.set(term, (frequencies.get(term) || 0) + 5);
    for (const [term, frequency] of frequencies) {
      const shard = shards[shardFor(term)];
      (shard[term] ||= []).push([id, frequency]);
    }
    const chunk = {
      id,
      title: entry.title,
      url: entry.url,
      text: entry.text,
      method: entry.method,
      sha256: entry.sha256
    };
    fs.writeFileSync(path.join(chunksDir, `${id}.json`), JSON.stringify(chunk));
    const key = entry.url;
    if (!grouped.has(key)) grouped.set(key, {
      url: key,
      title: entry.title.replace(/ \(part \d+\)$/, ""),
      chunks: []
    });
    grouped.get(key).chunks.push(id);
  });

  for (const shard of SHARDS) {
    fs.writeFileSync(path.join(output, `${shard}.json`), JSON.stringify(shards[shard]));
  }
  const documents = [...grouped.values()];
  fs.writeFileSync(path.join(output, "documents.json"), JSON.stringify({ documents }));
  const candidates = entries.map((entry, index) => ({
    id: crypto.createHash("sha256")
      .update(`${entry.url}\n${entry.title}\n${entry.chunk ?? index}\n${entry.sha256}`)
      .digest("hex")
      .slice(0, 32),
    title: entry.title,
    url: entry.url,
    text: terms(entry.text).slice(0, 80).join(" "),
    method: entry.method,
    sha256: entry.sha256
  }));
  fs.writeFileSync(path.join(output, "candidates.json"), JSON.stringify({ candidates }));
  console.log(`Built ${entries.length} indexed chunks, ${documents.length} document records, and ${SHARDS.length} query shards.`);
}
