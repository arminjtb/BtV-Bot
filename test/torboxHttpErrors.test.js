import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

let server;
let baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url === "/v1/api/webdl/createwebdownload") {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "42",
          "X-RateLimit-Limit": "60",
          "X-RateLimit-Remaining": "0"
        });
        res.end(JSON.stringify({
          success: false,
          error: "ACTIVE_LIMIT",
          detail: "Max active downloads reached",
          data: null
        }));
        return;
      }
      if (req.url.startsWith("/v1/api/webdl/requestdl")) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          success: false,
          error: "DOWNLOAD_SERVER_ERROR",
          detail: "Server exploded",
          data: null
        }));
        return;
      }
      if (req.url.startsWith("/v1/api/torrents/createtorrent")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          success: false,
          error: "DUPLICATE_ITEM",
          detail: "Item already exists",
          data: null
        }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: false, error: "ENDPOINT_NOT_FOUND", detail: "nope", data: null }));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  process.env.TORBOX_API_BASE = baseUrl;
  process.env.TORBOX_API_KEY = "test-key";
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test("torbox: errores HTTP 4xx/5xx conservan código, detail, status y Retry-After", async () => {
  const torbox = (await import("../lib/torbox.js")).default;

  await assert.rejects(() => torbox.createWebDownload("https://hoster.example/a.rar"), err => {
    assert.equal(err.torboxCode, "ACTIVE_LIMIT");
    assert.equal(err.torboxDetail, "Max active downloads reached");
    assert.equal(err.message, "Max active downloads reached");
    assert.equal(err.httpStatus, 429);
    assert.equal(err.retryAfterSec, 42);
    return true;
  });

  await assert.rejects(() => torbox.requestWebDownloadLink({ webId: 1, fileId: 0 }), err => {
    assert.equal(err.torboxCode, "DOWNLOAD_SERVER_ERROR");
    assert.equal(err.httpStatus, 500);
    assert.equal(err.message, "Server exploded");
    return true;
  });

  // HTTP 200 con success:false sigue funcionando como antes.
  await assert.rejects(() => torbox.createTorrent("magnet:?xt=urn:btih:abc"), err => {
    assert.equal(err.torboxCode, "DUPLICATE_ITEM");
    assert.equal(err.httpStatus, 200);
    return true;
  });
});
