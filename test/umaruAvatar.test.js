import { test } from "node:test";
import assert from "node:assert/strict";
import avatar from "../lib/umaruAvatar.js";

const TZ = "America/Mexico_City";

test("avatar: horario base (escuela, casa, comida, noche y fin de semana)", () => {
  // Miércoles 09:00 en México -> escuela
  assert.deepEqual(avatar.resolveScheduleState("2026-03-11T15:00:00Z", { timeZone: TZ }),
    { key: "school", reason: "schedule:school" });
  // Sábado 09:00 -> casa
  assert.deepEqual(avatar.resolveScheduleState("2026-03-14T15:00:00Z", { timeZone: TZ }),
    { key: "home", reason: "schedule:home" });
  // Sábado 12:45 -> comiendo
  assert.deepEqual(avatar.resolveScheduleState("2026-03-14T18:45:00Z", { timeZone: TZ }),
    { key: "eating", reason: "schedule:eating" });
  // Martes 19:30 -> comiendo
  assert.deepEqual(avatar.resolveScheduleState("2027-01-13T01:30:00Z", { timeZone: TZ }),
    { key: "eating", reason: "schedule:eating" });
  // 02:00 -> dormida
  assert.deepEqual(avatar.resolveScheduleState("2026-03-11T08:00:00Z", { timeZone: TZ }),
    { key: "sleepy", reason: "schedule:night" });
  // 23:30 -> dormida
  assert.deepEqual(avatar.resolveScheduleState("2026-03-11T05:30:00Z", { timeZone: TZ }),
    { key: "sleepy", reason: "schedule:night" });
});

test("avatar: temporadas navidad, halloween y cumpleaños tienen prioridad sobre la escuela", () => {
  // Lunes 21 dic 09:00 -> navidad
  assert.equal(avatar.resolveScheduleState("2026-12-21T15:00:00Z", { timeZone: TZ }).key, "christmas");
  // 2 ene -> sigue navidad
  assert.equal(avatar.resolveScheduleState("2027-01-02T15:00:00Z", { timeZone: TZ }).key, "christmas");
  // Martes 20 oct 09:00 -> halloween
  assert.equal(avatar.resolveScheduleState("2026-10-20T15:00:00Z", { timeZone: TZ }).key, "halloween");
  // 24 sep -> cumpleaños de Umaru
  assert.equal(avatar.resolveScheduleState("2026-09-24T15:00:00Z", { timeZone: TZ }).key, "birthday");
});

test("avatar: override activo gana y caduca volviendo al horario", () => {
  const now = new Date("2026-03-11T15:00:00Z"); // escuela
  const active = avatar.resolveAvatarState(now, {
    timeZone: TZ,
    override: { key: "love", reason: "owner", expiresAt: now.getTime() + 1000 }
  });
  assert.equal(active.key, "love");
  assert.equal(active.source, "override");
  const expired = avatar.resolveAvatarState(now, {
    timeZone: TZ,
    override: { key: "love", reason: "owner", expiresAt: now.getTime() - 1 }
  });
  assert.equal(expired.key, "school");
  assert.equal(expired.source, "schedule");
});

test("avatar: ánimo de interacción según rango y contenido", () => {
  const now = new Date("2026-03-11T15:00:00Z");
  assert.equal(avatar.chooseInteractionMood({ isOwner: true, level: 9, text: "hola" }, now).key, "love");
  assert.equal(avatar.chooseInteractionMood({ isOwner: false, level: 9, text: "hola" }, now).key, "scared_high");
  assert.equal(avatar.chooseInteractionMood({ isOwner: false, level: 7, text: "estoy triste" }, now).key, "scared_high");
  assert.equal(avatar.chooseInteractionMood({ isOwner: false, level: 6, text: "hola" }, now).key, "respectful");
  assert.equal(avatar.chooseInteractionMood({ isOwner: false, level: 4, text: "hola" }, now).key, "neutral");
  assert.equal(avatar.chooseInteractionMood({ isOwner: false, level: 4, text: "estoy triste" }, now).key, "sad");
  assert.equal(avatar.chooseInteractionMood({ isOwner: false, level: 0, text: "tengo hambre" }, now).key, "eating");
  assert.equal(avatar.chooseInteractionMood({ isOwner: false, level: 0, text: "hola" }, now).key, "angry");
  assert.ok(avatar.chooseInteractionMood({ isOwner: true }, now).ttlMs > avatar.chooseInteractionMood({ isOwner: false, level: 0 }, now).ttlMs);
});

test("avatar: detecta interacción directa y emociones por texto", () => {
  const botId = "999";
  assert.equal(avatar.isDirectInteraction({ guild: { id: "g" }, content: "<@999> hola", mentions: { users: new Map([["999", {}]]) } }, botId), true);
  assert.equal(avatar.isDirectInteraction({ guild: { id: "g" }, content: "hola", mentions: { users: new Map(), repliedUser: { id: "999" } } }, botId), true);
  assert.equal(avatar.isDirectInteraction({ guild: { id: "g" }, content: "umaru ven", mentions: { users: new Map() } }, botId), true);
  assert.equal(avatar.isDirectInteraction({ guild: null, content: "hola", mentions: { users: new Map() } }, botId), true);
  assert.equal(avatar.isDirectInteraction({ guild: { id: "g" }, content: "hola a todos", mentions: { users: new Map() } }, botId), false);

  assert.equal(avatar.detectContentMood("feliz cumpleaños!"), "birthday");
  assert.equal(avatar.detectContentMood("estoy muy triste"), "sad");
  assert.equal(avatar.detectContentMood("quiero comer ramen"), "eating");
  assert.equal(avatar.detectContentMood("voy a jugar manga"), "gaming");
  assert.equal(avatar.detectContentMood("mensaje normal"), null);
});

test("avatar: bolsa aleatoria no repite la misma imagen hasta agotar la categoría", () => {
  const files = ["a.jpg", "b.jpg", "c.jpg"];
  let bag = [];
  let last = null;
  const seen = [];
  let rngState = 1;
  const rng = () => {
    rngState = (rngState * 16807) % 2147483647;
    return (rngState - 1) / 2147483646;
  };
  for (let i = 0; i < 12; i += 1) {
    const picked = avatar.pickFromBag({ files, bag, lastFile: last, rng });
    assert.ok(picked.file);
    assert.notEqual(picked.file, last, "no debe repetir la anterior");
    bag = picked.bag;
    last = picked.file;
    seen.push(picked.file);
  }
  // En cada bloque de 3 deben aparecer las 3 imágenes (bolsa agotada)
  for (let block = 0; block < 4; block += 1) {
    assert.equal(new Set(seen.slice(block * 3, block * 3 + 3)).size, 3);
  }
});

test("avatar: todas las categorías usadas tienen imágenes en assets", () => {
  for (const key of Object.keys(avatar.AVATAR_FOLDERS)) {
    const files = avatar.listAvatarFiles(key);
    assert.ok(files.length > 0, `${key} no tiene imágenes`);
  }
});

test("avatar: manager cambia avatar por guild, persiste estado y respeta override", async () => {
  const calls = [];
  const fakeDb = {
    docs: new Map(),
    async findOne(filter) { return this.docs.get(filter._id) || null; },
    async updateOne(filter, update, options) {
      if (!this.docs.has(filter._id) && !options?.upsert) return { matchedCount: 0 };
      this.docs.set(filter._id, { _id: filter._id, ...(this.docs.get(filter._id) || {}), ...(update.$set || {}) });
      return { matchedCount: 1, upsertedCount: 1 };
    }
  };
  const guild = {
    id: "g1",
    members: {
      async editMe({ avatar }) {
        assert.ok(Buffer.isBuffer(avatar) && avatar.length > 1000);
        calls.push(avatar.length);
        return {};
      }
    }
  };
  const client = {
    db: fakeDb,
    guilds: { cache: new Map([["g1", guild]]) },
    user: { id: "bot" }
  };
  let now = new Date("2026-03-11T15:00:00Z"); // escuela
  const manager = new avatar.UmaruAvatarManager(client, {
    timeZone: TZ,
    minIntervalMs: 0,
    now: () => now,
    rng: () => 0.1
  });
  await manager.start();
  assert.equal(manager.state.current.key, "school");
  assert.equal(calls.length, 1);

  // Mismo estado no vuelve a tocar Discord
  await manager.tick(now);
  assert.equal(calls.length, 1);

  // Override del owner -> love
  await manager.setOverride(avatar.chooseInteractionMood({ isOwner: true }, now), { userId: "owner", now });
  assert.equal(manager.state.current.key, "love");
  assert.equal(calls.length, 2);

  // Otra persona habla -> reemplaza el amor
  now = new Date(now.getTime() + 1000);
  await manager.setOverride(avatar.chooseInteractionMood({ isOwner: false, level: 9, text: "hola" }, now), { userId: "high", now });
  assert.equal(manager.state.current.key, "scared_high");
  assert.equal(calls.length, 3);

  // Al caducar el override vuelve al horario
  now = new Date(now.getTime() + 16 * 60 * 1000);
  await manager.tick(now);
  assert.equal(manager.state.current.key, "school");
  assert.equal(calls.length, 4);
  assert.equal(manager.state.override, null);
  manager.stop();
});
