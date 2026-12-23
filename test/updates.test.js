import { test } from "node:test";
import assert from "node:assert/strict";
import updates, { readUpdatesMessage, splitUpdateMessage } from "../commands/slash/updates.js";
import config from "../lib/config.js";

function fakeInteraction({ userId = config.UMARU.ownerId } = {}) {
  const calls = [];
  return {
    calls,
    user: { id: userId },
    deferred: false,
    replied: false,
    async reply(payload) { calls.push({ kind: "reply", payload }); },
    async editReply(payload) { calls.push({ kind: "edit", payload }); },
    async followUp(payload) { calls.push({ kind: "followUp", payload }); }
  };
}

test("updates: el archivo existe y trae las secciones actuales", () => {
  const text = readUpdatesMessage();
  assert.ok(text.includes("ACTUALIZACIÓN DE UMARU"));
  for (const heading of ["Quiz y acceso", "Duelos", "Tarjetas y rankings", "Umaru", "Steam Wishlist"]) {
    assert.ok(text.includes(heading), `falta la sección ${heading}`);
  }
});

test("updates: el mensaje actual cabe en un solo bloque de Discord", () => {
  const chunks = splitUpdateMessage(readUpdatesMessage());
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].length <= 2000);
});

test("updates: los mensajes largos se dividen sin perder texto y respetando el límite", () => {
  const section = "## Sección\n- línea de prueba\n";
  const long = Array.from({ length: 120 }, (_, i) => `${section}${i}`).join("\n---\n");
  const chunks = splitUpdateMessage(long, 500);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 500, `bloque demasiado largo: ${chunk.length}`);
  const joined = chunks.join("\n");
  for (let i = 0; i < 120; i += 1) assert.ok(joined.includes(`${section}${i}`));
});

test("updates: solo el owner puede usarlo; otro usuario recibe respuesta efímera", async () => {
  const interaction = fakeInteraction({ userId: "123456789012345678" });
  await updates.execute(interaction);
  assert.equal(interaction.calls.length, 1);
  assert.equal(interaction.calls[0].kind, "reply");
  assert.equal(interaction.calls[0].payload.flags, 64);
  assert.match(interaction.calls[0].payload.content, /Solo el owner/);
});

test("updates: el owner publica el mensaje de data/updates.md en el canal", async () => {
  const interaction = fakeInteraction();
  await updates.execute(interaction);
  assert.equal(interaction.calls.length, 1);
  assert.equal(interaction.calls[0].kind, "reply");
  assert.equal(interaction.calls[0].payload.content, readUpdatesMessage().trim());
  assert.deepEqual(interaction.calls[0].payload.allowedMentions, { parse: [] });
});
