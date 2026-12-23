import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createKoreaderApp,
  decodeScreenshotBase64,
  detectImageType,
  isValidKoreaderToken
} from "../events/koreaderServer.js";

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=";
const TOKEN = "a".repeat(48);

function makeClient() {
  const sent = [];
  return {
    sent,
    db: {
      async findOne(query) {
        if (query._id === `koreader-token:${TOKEN}` && query.kind === "koreaderToken") {
          return { discordUserId: "u1", discordUsername: "Erika", discordAvatar: null };
        }
        return null;
      }
    },
    channels: {
      async fetch(id) {
        return {
          id,
          isTextBased: () => true,
          async send(payload) { sent.push(payload); return { id: "m1" }; }
        };
      }
    }
  };
}

test("koreader: valida tokens, imágenes base64 y formatos permitidos", () => {
  assert.equal(isValidKoreaderToken(TOKEN), true);
  assert.equal(isValidKoreaderToken("abc"), false);
  assert.equal(isValidKoreaderToken("z".repeat(48)), false);

  const decoded = decodeScreenshotBase64(`data:image/png;base64,${PNG_1X1}`);
  assert.equal(decoded.error, undefined);
  assert.equal(decoded.type.mime, "image/png");
  assert.equal(detectImageType(Buffer.from("no es imagen")), null);

  assert.equal(decodeScreenshotBase64("no_base64").status, 400);

  const res = decodeScreenshotBase64("aGVsbG8=");
  assert.equal(res.status, 400);
  assert.equal(res.error, "unsupported image format");
});

test("koreader: endpoints exigen token válido, validan JSON y publican en Discord", async () => {
  const client = makeClient();
  const app = createKoreaderApp(client);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    let response = await fetch(`${base}/koreader/highlight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "b".repeat(48), text: "hola" })
    });
    assert.equal(response.status, 401);

    response = await fetch(`${base}/koreader/highlight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN, text: "hola" })
    });
    assert.equal(response.status, 200);
    assert.equal(client.sent.length, 1);

    response = await fetch(`${base}/koreader/screenshot`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-koreader-token": TOKEN },
      body: JSON.stringify({ image_base64: PNG_1X1, category: "manga" })
    });
    assert.equal(response.status, 200);
    assert.equal(client.sent.length, 2);
    assert.equal(client.sent[1].files[0].name, "screenshot.png");

    response = await fetch(`${base}/koreader/screenshot`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN, image_base64: "aGVsbG8=" })
    });
    assert.equal(response.status, 400);

    response = await fetch(`${base}/koreader/highlight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{json roto"
    });
    assert.equal(response.status, 400);

    response = await fetch(`${base}/koreader/highlight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN, text: "x".repeat(70 * 1024) })
    });
    assert.equal(response.status, 413);

    response = await fetch(`${base}/koreader/nope`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "not found" });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
