function cors(response) {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Range, If-Range, If-Match, If-None-Match, If-Modified-Since, If-Unmodified-Since");
  headers.set("Access-Control-Expose-Headers", "ETag, Content-Length, Content-Range, Content-Disposition");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, { status: response.status, headers });
}

function conditionalStatus(request, object) {
  const headers = request.headers;
  const matches = (value, weak) => value.split(",").some(tag =>
    tag.trim() === "*" || (weak ? tag.trim().replace(/^W\//, "") : tag.trim()) === object.httpEtag
  );
  const modified = Math.floor(object.uploaded.getTime() / 1000) * 1000;
  if (headers.has("If-Match")) {
    if (!matches(headers.get("If-Match"), false)) return 412;
  } else if (modified > Date.parse(headers.get("If-Unmodified-Since"))) {
    return 412;
  }
  if (headers.has("If-None-Match")) {
    if (matches(headers.get("If-None-Match"), true)) return 304;
  } else if (modified <= Date.parse(headers.get("If-Modified-Since"))) {
    return 304;
  }
  return null;
}

function unsatisfiableRange(size) {
  return new Response("Requested byte range is not available.", {
    status: 416,
    headers: { "Content-Range": `bytes */${size}` }
  });
}

async function resolveArchiveKey(assetBinding, request, key) {
  const mapResponse = await assetBinding.fetch(new Request(
    new URL("/r2-files.json", request.url),
    request
  ));
  if (!mapResponse.ok) return key;
  const manifest = await mapResponse.json();
  const item = manifest.files?.find(file => key === `files/${file.path}`);
  return item?.objectKey || item?.sha256 && `files/${item.sha256}/${item.path}` || key;
}

async function serveR2(request, bucket, key) {
  const headers = new Headers(request.headers);
  if (headers.has("If-Range")) {
    const metadata = await bucket.head(key);
    if (!metadata) return new Response("Document not found.", { status: 404 });
    const condition = headers.get("If-Range");
    const unchanged = condition === metadata.httpEtag ||
      Math.floor(metadata.uploaded.getTime() / 1000) * 1000 <= Date.parse(condition);
    if (!unchanged) headers.delete("Range");
  }

  let object;
  try {
    object = request.method === "HEAD"
      ? await bucket.head(key)
      : await bucket.get(key, { onlyIf: headers, range: headers });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.endsWith("(10039)")) throw error;
    const metadata = await bucket.head(key);
    if (!metadata) return new Response("Document not found.", { status: 404 });
    return unsatisfiableRange(metadata.size);
  }
  if (!object) return new Response("Document not found.", { status: 404 });

  const responseHeaders = new Headers();
  object.writeHttpMetadata(responseHeaders);
  responseHeaders.set("ETag", object.httpEtag);
  responseHeaders.set("Last-Modified", object.uploaded.toUTCString());
  responseHeaders.set("Accept-Ranges", "bytes");
  if (!responseHeaders.has("Cache-Control")) {
    responseHeaders.set("Cache-Control", "public, max-age=0, must-revalidate");
  }
  const condition = conditionalStatus(request, object);
  if (condition) {
    await object.body?.cancel();
    return new Response(null, { status: condition, headers: responseHeaders });
  }
  if (request.method === "HEAD") {
    responseHeaders.set("Content-Length", String(object.size));
    return new Response(null, { headers: responseHeaders });
  }
  if (!("body" in object)) {
    return new Response(null, { status: 412, headers: responseHeaders });
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(headers.get("Range") || "");
  if (range && (range[1] || range[2]) && (
    object.size === 0 ||
    (range[1] && (Number(range[1]) >= object.size || (range[2] && Number(range[2]) < Number(range[1])))) ||
    (!range[1] && Number(range[2]) === 0)
  )) {
    await object.body.cancel();
    return unsatisfiableRange(object.size);
  }
  if (object.range && (object.range.offset !== 0 || object.range.length !== object.size)) {
    const { offset, length } = object.range;
    responseHeaders.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    responseHeaders.set("Content-Length", String(length));
    return new Response(object.body, { status: 206, headers: responseHeaders });
  }
  responseHeaders.set("Content-Length", String(object.size));
  return new Response(object.body, { headers: responseHeaders });
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/health" || pathname === "/ready") {
      if (!["GET", "HEAD"].includes(request.method)) {
        return cors(new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } }));
      }
      const ready = Boolean(env.ASSETS && env.ARCHIVE);
      return Response.json({
        service: "data-room",
        environment: env.ENVIRONMENT || "production",
        version: env.RELEASE_VERSION || "unknown",
        status: pathname === "/ready" ? (ready ? "ready" : "not-ready") : "ok",
        checks: pathname === "/ready" ? { assets: Boolean(env.ASSETS), archive: Boolean(env.ARCHIVE) } : undefined
      }, {
        status: pathname === "/ready" && !ready ? 503 : 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }
    if (request.method === "OPTIONS") return cors(new Response(null, { status: 204 }));
    if (!["GET", "HEAD"].includes(request.method)) {
      return cors(new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD, OPTIONS" }
      }));
    }
    const url = new URL(request.url);
    const download = url.pathname.startsWith("/download/");
    if (download) url.pathname = url.pathname.slice("/download".length);
    const assetRequest = new Request(url, request);
    let key;
    try {
      key = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return cors(new Response("Invalid document path.", { status: 400 }));
    }
    try {
      let response = await env.ASSETS.fetch(assetRequest);
      if (response.status === 404) {
        await response.body?.cancel();
        response = key
          ? await serveR2(assetRequest, env.ARCHIVE, await resolveArchiveKey(env.ASSETS, assetRequest, key))
          : new Response("Document not found.", { status: 404 });
      }
      response = cors(response);
      if (url.pathname.startsWith("/search-index/")) {
        response.headers.set("Cache-Control", url.pathname.includes("/chunks/")
          ? "public, max-age=86400, stale-while-revalidate=604800"
          : "public, max-age=300, stale-while-revalidate=3600");
      }
      if (download && response.ok) {
        const name = encodeURIComponent(key.split("/").pop()).replace(/['()*]/g,
          character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
        response.headers.set("Content-Disposition", `attachment; filename*=UTF-8''${name}`);
      }
      return response;
    } catch (error) {
      console.error(JSON.stringify({ message: "Data Room request failed", key, error: String(error) }));
      return cors(new Response("The document archive is temporarily unavailable.", { status: 503 }));
    }
  }
};
