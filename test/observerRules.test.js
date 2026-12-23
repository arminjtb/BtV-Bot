import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import observerRules, {
  countLetters,
  getRedHannyRoleId,
  hasRedHannyRole
} from "../events/observerRules.js";

const ROLE_ID = "1499962921235517530";
let previousRole;

beforeEach(() => {
  previousRole = process.env.RED_HANNY_ROLE_ID;
  process.env.RED_HANNY_ROLE_ID = ROLE_ID;
});

afterEach(() => {
  if (previousRole === undefined) delete process.env.RED_HANNY_ROLE_ID;
  else process.env.RED_HANNY_ROLE_ID = previousRole;
});

function makeMessage(content, { roleIds = [], bot = false, withMember = true } = {}) {
  const replies = [];
  const message = {
    author: { id: "user1", bot },
    content,
    guild: null,
    member: withMember
      ? { roles: { cache: new Map(roleIds.map(id => [id, { id }])) } }
      : null,
    replies,
    async reply(text) {
      replies.push(text);
      return {};
    }
  };
  return message;
}

test("countLetters: cuenta letras Unicode y no dígitos", () => {
  assert.equal(countLetters("abcdefgh"), 8);
  assert.equal(countLetters("日本語"), 3);
  assert.equal(countLetters("12345678"), 0);
  assert.equal(countLetters("ñandú"), 5);
  assert.equal(countLetters("Hola 123 mundo"), 9);
  assert.equal(countLetters(""), 0);
});

test("observerRules: regla de 8 letras responde comeme mi biscocho", async () => {
  const message = makeMessage("abcdefgh");
  await observerRules.execute(message);
  assert.deepEqual(message.replies, ["comeme mi biscocho"]);
});

test("observerRules: rol Red Hanny queda exento de la regla de 8 letras", async () => {
  const message = makeMessage("abcdefgh", { roleIds: [ROLE_ID] });
  await observerRules.execute(message);
  assert.deepEqual(message.replies, []);
});

test("observerRules: la exención es solo para 8 letras; otras reglas siguen activas", async () => {
  const hornet = makeMessage("hornet", { roleIds: [ROLE_ID] });
  await observerRules.execute(hornet);
  assert.deepEqual(hornet.replies, ["リトルプリンセス."]);

  const normal = makeMessage("abcdefgh", { roleIds: ["otro-rol"] });
  await observerRules.execute(normal);
  assert.deepEqual(normal.replies, ["comeme mi biscocho"]);
});

test("observerRules: reglas existentes y filtro de bots intactos", async () => {
  const rule2 = makeMessage("que año");
  await observerRules.execute(rule2);
  assert.deepEqual(rule2.replies, ["リトルプリンセス."]);

  const divulgacion = makeMessage("divulgación");
  await observerRules.execute(divulgacion);
  assert.deepEqual(divulgacion.replies, ["delfos"]);

  const rance = makeMessage("gi0998");
  await observerRules.execute(rance);
  assert.deepEqual(rance.replies, ["RANCE WAS BORN."]);

  const botMessage = makeMessage("abcdefgh", { bot: true });
  await observerRules.execute(botMessage);
  assert.deepEqual(botMessage.replies, []);

  const harmless = makeMessage("hola mundo");
  await observerRules.execute(harmless);
  assert.deepEqual(harmless.replies, []);
});

test("hasRedHannyRole: lee env, cache de roles y fallback fetch", async () => {
  assert.equal(getRedHannyRoleId(), ROLE_ID);
  assert.equal(await hasRedHannyRole(makeMessage("x", { roleIds: [ROLE_ID] })), true);
  assert.equal(await hasRedHannyRole(makeMessage("x", { roleIds: ["otro"] })), false);

  let fetchedId = null;
  const fallbackMessage = {
    member: null,
    author: { id: "user99" },
    guild: {
      members: {
        async fetch(id) {
          fetchedId = id;
          return { roles: { cache: new Map([[ROLE_ID, { id: ROLE_ID }]]) } };
        }
      }
    }
  };
  assert.equal(await hasRedHannyRole(fallbackMessage), true);
  assert.equal(fetchedId, "user99");

  const noFetchMessage = {
    member: null,
    author: { id: "user99" },
    guild: {
      members: {
        async fetch() {
          throw new Error("sin permisos");
        }
      }
    }
  };
  assert.equal(await hasRedHannyRole(noFetchMessage), false);

  process.env.RED_HANNY_ROLE_ID = "no-es-un-id";
  assert.equal(getRedHannyRoleId(), ROLE_ID); // si el env es inválido, cae al ID por defecto de config
  delete process.env.RED_HANNY_ROLE_ID;
  assert.equal(getRedHannyRoleId(), ROLE_ID); // y si falta, también usa el default
  const byDefault = makeMessage("abcdefgh", { roleIds: [ROLE_ID] });
  await observerRules.execute(byDefault);
  assert.deepEqual(byDefault.replies, []);
});
