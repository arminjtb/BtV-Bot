import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const axios = require("../lib/http.js");
const ntToggle = require("../lib/nihongoTrackerToggle.js");
const votingCommand = require("../commands/slash/voting.js");

class StateDb {
  constructor() {
    this.docs = new Map();
  }

  async findOne(query) {
    const doc = this.docs.get(query._id);
    return doc ? structuredClone(doc) : null;
  }

  async updateOne(filter, update, options = {}) {
    let doc = this.docs.get(filter._id);
    const inserted = !doc;
    if (!doc) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      doc = { _id: filter._id };
      this.docs.set(filter._id, doc);
    }
    Object.assign(doc, update.$set || {});
    return { matchedCount: inserted ? 0 : 1, modifiedCount: 1, upsertedCount: inserted ? 1 : 0 };
  }
}

function makeVoting(id, votes = 1) {
  const now = Date.now();
  return {
    _id: id,
    isActive: true,
    status: "voting",
    title: `Votación ${id}`,
    description: "Prueba",
    mediaType: "anime",
    votingStartDate: new Date(now - 1000).toISOString(),
    votingEndDate: new Date(now + 86400000).toISOString(),
    consumptionStartDate: new Date(now + 2 * 86400000).toISOString(),
    consumptionEndDate: new Date(now + 3 * 86400000).toISOString(),
    candidates: [{ title: "Candidato", votes: Array.from({ length: votes }, (_, i) => `u${i}`) }]
  };
}

function makeChannel() {
  let nextId = 1;
  const messages = new Map();
  const channel = {
    id: "channel-1",
    isTextBased: () => true,
    messages: { fetch: async id => messages.get(id) || null },
    sends: 0,
    edits: 0,
    deletes: 0,
    async send() {
      this.sends += 1;
      const id = `msg-${nextId++}`;
      const msg = {
        id,
        async edit() { channel.edits += 1; },
        async delete() { channel.deletes += 1; messages.delete(id); }
      };
      messages.set(id, msg);
      return msg;
    },
    _messages: messages
  };
  return channel;
}

test("voting: persiste los IDs de mensajes y reanuda el poller tras un reinicio lógico", async () => {
  const originalGet = axios.get;
  const previousEnabled = ntToggle.isEnabled();
  const db = new StateDb();
  const channel = makeChannel();
  let votings = [makeVoting("v1"), makeVoting("v2")];
  axios.get = async () => ({ data: { votings } });
  ntToggle.setEnabled(true);

  const client1 = {
    db,
    channels: { fetch: async id => (id === channel.id ? channel : null) }
  };
  let client2 = null;

  try {
    await votingCommand.execute({
      client: client1,
      channel,
      deferReply: async () => {},
      editReply: async () => {}
    });
    assert.equal(channel.sends, 2);
    const saved = await db.findOne({ _id: "voting-poller" });
    assert.equal(saved.channelId, channel.id);
    assert.equal(saved.kind, "votingPoller");
    assert.equal(Object.keys(saved.messages).length, 2);

    votingCommand.cleanupPoller(client1);
    client2 = {
      db,
      channels: { fetch: async id => (id === channel.id ? channel : null) }
    };
    const resumed = await votingCommand.resumePoller(client2);
    assert.equal(resumed, true);
    assert.equal(channel.sends, 2, "no debe reenviar mensajes ya persistidos");
    assert.equal(channel.edits, 2, "debe editar los mensajes existentes");
    assert.equal(client2.votingPoller.channelId, channel.id);
    assert.equal(client2.votingPoller.votingMessages.size, 2);

    votings = [makeVoting("v1", 2)];
    // El poller ya estaba activo; forzamos un sync con el estado en memoria.
    await votingCommand.handleRefresh({
      deferUpdate: async () => {},
      client: client2,
      channel
    });

    const after = await db.findOne({ _id: "voting-poller" });
    assert.deepEqual(Object.keys(after.messages), ["v1"]);
    assert.equal(channel.deletes, 1);
  } finally {
    votingCommand.cleanupPoller(client1);
    if (client2) votingCommand.cleanupPoller(client2);
    axios.get = originalGet;
    ntToggle.setEnabled(previousEnabled);
  }
});
