import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker.js";

function object(overrides = {}) {
  return {
    size: 10,
    httpEtag: '"fixture"',
    uploaded: new Date("2026-12-01T00:00:00Z"),
    writeHttpMetadata(headers) { headers.set("Content-Type", "application/pdf"); },
    ...overrides
  };
}

function request(path = "/files/Large%20file.pdf", options) {
  return new Request(`https://data.westminsterhoa.com${path}`, options);
}

const missingAssets = { fetch: async () => new Response("Missing", { status: 404 }) };

test("serves independent static indexes with browser CORS without reading R2", async () => {
  const response = await worker.fetch(request("/files_manifest.json"), {
    ASSETS: { fetch: async () => Response.json({ "": [] }) },
    ARCHIVE: { get() { assert.fail("Static assets must not query R2"); } }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(await response.json(), { "": [] });
});

test("streams complete R2 objects as 200 even when R2 supplies a full range", async () => {
  const response = await worker.fetch(request(), {
    ASSETS: missingAssets,
    ARCHIVE: { get: async key => {
      assert.equal(key, "files/Large file.pdf");
      return object({ body: new Response("0123456789").body, range: { offset: 0, length: 10 } });
    } }
  });

  test("resolves stable public paths to immutable R2 object keys", async () => {
    const immutable = `files/${"a".repeat(64)}/Large file.pdf`;
    const response = await worker.fetch(request(), {
      ASSETS: { fetch: async req => new URL(req.url).pathname === "/r2-files.json"
        ? Response.json({ files: [{ path: "Large file.pdf", objectKey: immutable }] })
        : new Response("Missing", { status: 404 }) },
      ARCHIVE: { get: async key => {
        assert.equal(key, immutable);
        return object({ body: new Response("0123456789").body });
      } }
    });
    assert.equal(response.status, 200);
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Range"), null);
  assert.equal(response.headers.get("Content-Length"), "10");
  assert.equal(await response.text(), "0123456789");
});

test("preserves partial reads, suffixes and conditional range fallback", async () => {
  for (const [range, ifRange, offset, length, status] of [
    ["bytes=2-4", null, 2, 3, 206],
    ["bytes=-3", '"fixture"', 7, 3, 206],
    ["bytes=2-4", '"old"', 0, 10, 200]
  ]) {
    const headers = new Headers({ Range: range });
    if (ifRange) headers.set("If-Range", ifRange);
    const response = await worker.fetch(request(undefined, { headers }), {
      ASSETS: missingAssets,
      ARCHIVE: {
        head: async () => object(),
        get: async (key, options) => {
          assert.equal(options.range.get("Range"), status === 206 ? range : null);
          return object({ body: new Response("0123456789".slice(offset, offset + length)).body, range: { offset, length } });
        }
      }
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Content-Range"), status === 206 ? `bytes ${offset}-${offset + length - 1}/10` : null);
    assert.equal((await response.text()).length, length);
  }
});

test("supports HEAD and cache revalidation without downloading a body", async () => {
  const env = { ASSETS: missingAssets, ARCHIVE: {
    head: async () => object(),
    get: async () => object()
  } };
  const head = await worker.fetch(request(undefined, { method: "HEAD" }), env);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Content-Length"), "10");
  assert.equal(await head.text(), "");
  for (const method of ["HEAD", "GET"]) {
    const response = await worker.fetch(request(undefined, { method, headers: { "If-None-Match": 'W/"fixture"' } }), env);
    assert.equal(response.status, 304);
    assert.equal(await response.text(), "");
  }
  const failed = await worker.fetch(request(undefined, { headers: { "If-Match": '"old"', "If-None-Match": '"fixture"' } }), env);
  assert.equal(failed.status, 412);
});

test("rejects unsatisfiable ranges even when storage returns the full object", async () => {
  for (const Range of ["bytes=50-60", "bytes=-0", "bytes=5-2"]) {
    const response = await worker.fetch(request(undefined, { headers: { Range } }), {
      ASSETS: missingAssets,
      ARCHIVE: { get: async () => object({ body: new Response("0123456789").body, range: { offset: 0, length: 10 } }) }
    });
    assert.equal(response.status, 416);
    assert.equal(response.headers.get("Content-Range"), "bytes */10");
  }
});

test("returns explicit missing, invalid-range, and upstream failure responses", async t => {
  t.mock.method(console, "error", () => {});
  for (const [get, status] of [
    [async () => null, 404],
    [async () => { throw new Error("Range not satisfiable (10039)"); }, 416],
    [async () => { throw new Error("Storage unavailable"); }, 503]
  ]) {
    const response = await worker.fetch(request(), { ASSETS: missingAssets, ARCHIVE: { get, head: async () => object() } });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
    if (status === 416) assert.equal(response.headers.get("Content-Range"), "bytes */10");
  }
});

test("forces downloads across origins without making preview URLs attachments", async () => {
  const env = { ASSETS: { fetch: async req => {
    assert.equal(new URL(req.url).pathname, "/files/Notes%20%231.pdf");
    return new Response("PDF");
  } } };
  const download = await worker.fetch(request("/download/files/Notes%20%231.pdf"), env);
  assert.equal(download.headers.get("Content-Disposition"), "attachment; filename*=UTF-8''Notes%20%231.pdf");
  assert.equal(await download.text(), "PDF");
  const preview = await worker.fetch(request("/files/Notes%20%231.pdf"), env);
  assert.equal(preview.headers.get("Content-Disposition"), null);
});

test("preflights browser requests and rejects writes and malformed paths", async () => {
  const options = await worker.fetch(request(undefined, { method: "OPTIONS" }), {});
  assert.equal(options.status, 204);
  assert.match(options.headers.get("Access-Control-Allow-Headers"), /Range/);
  const write = await worker.fetch(request(undefined, { method: "PUT", body: "never publish" }), {});
  assert.equal(write.status, 405);
  const invalid = await worker.fetch(request("/files/%FF"), {});
  assert.equal(invalid.status, 400);
});
