// Vínculos de Discord con NihongoTracker (API Key + username).
//
// Documento canónico:
//   _id: "link:<discordId>", kind: "link", discordId, apiKey, nihongoUsername, linkedAt...
//
// Los documentos viejos no tenían _id canónico ni kind y se creaban con
// updateOne({ discordId }, { upsert: true }), por lo que Mongo les asignaba un ObjectId.
// Se migran una vez al arrancar y findLink() también los migra de forma diferida.

const LINK_KIND = "link";
const LINK_PREFIX = "link:";

function linkDocId(discordId) {
  return `${LINK_PREFIX}${discordId}`;
}

function legacyLinkFilter(discordId = null) {
  const filter = {
    kind: { $exists: false },
    discordId: discordId == null ? { $exists: true } : String(discordId),
    $or: [
      { apiKey: { $exists: true, $ne: null } },
      { nihongoUsername: { $exists: true, $ne: null } }
    ]
  };
  return filter;
}

function pickLinkFields(doc) {
  const fields = {};
  for (const key of ["apiKey", "nihongoUsername", "linkedAt", "createdAt", "updatedAt"]) {
    if (doc?.[key] !== undefined) fields[key] = doc[key];
  }
  return fields;
}

async function migrateLegacyLink(db, legacy) {
  if (!db || !legacy?.discordId) return null;

  const discordId = String(legacy.discordId);
  const docId = linkDocId(discordId);
  const existing = await db.findOne({ _id: docId });
  const legacyFields = pickLinkFields(legacy);

  if (existing) {
    const merged = {};
    for (const [key, value] of Object.entries(legacyFields)) {
      if (existing[key] === undefined || existing[key] === null) merged[key] = value;
    }
    if (Object.keys(merged).length > 0) {
      merged.updatedAt = new Date();
      await db.updateOne({ _id: docId }, { $set: merged });
    }
  } else {
    const now = new Date();
    const set = {
      ...legacyFields,
      kind: LINK_KIND,
      discordId,
      updatedAt: now
    };
    await db.updateOne(
      { _id: docId },
      { $set: set, $setOnInsert: { createdAt: legacy.createdAt || now } },
      { upsert: true }
    );
  }

  if (legacy._id !== docId) {
    await db.deleteOne({ _id: legacy._id });
  }

  return db.findOne({ _id: docId });
}

async function findLink(db, discordId) {
  if (!db || !discordId) return null;
  const id = String(discordId);
  const canonical = await db.findOne({ _id: linkDocId(id) });

  if (canonical) return canonical;

  const legacy = await db.findOne(legacyLinkFilter(id), { sort: { linkedAt: -1 } });
  if (!legacy) return null;
  return migrateLegacyLink(db, legacy);
}

async function upsertLink(db, discordId, fields = {}) {
  if (!db || !discordId) throw new Error("upsertLink requiere db y discordId");
  const id = String(discordId);
  const now = new Date();
  const set = {
    ...pickLinkFields(fields),
    kind: LINK_KIND,
    discordId: id,
    updatedAt: now
  };
  if (!set.linkedAt) set.linkedAt = now;

  await db.updateOne(
    { _id: linkDocId(id) },
    { $set: set, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );

  if (typeof db.deleteMany === "function") {
    await db.deleteMany(legacyLinkFilter(id)).catch(() => {});
  }

  return db.findOne({ _id: linkDocId(id) });
}

async function setLinkedUsername(db, discordId, nihongoUsername) {
  if (!db || !discordId) return false;
  const result = await db.updateOne(
    { _id: linkDocId(String(discordId)), kind: LINK_KIND },
    { $set: { nihongoUsername, updatedAt: new Date() } }
  );
  return !(result && typeof result.matchedCount === "number" && result.matchedCount === 0);
}

async function migrateLegacyLinks(db) {
  if (!db || typeof db.find !== "function") return 0;
  const cursor = db.find(legacyLinkFilter());
  const sorted = typeof cursor.sort === "function"
    ? cursor.sort({ discordId: 1, linkedAt: -1 })
    : cursor;
  const legacyDocs = await sorted.toArray();
  let migrated = 0;
  for (const legacy of legacyDocs) {
    await migrateLegacyLink(db, legacy);
    migrated += 1;
  }
  return migrated;
}

module.exports = {
  LINK_KIND,
  LINK_PREFIX,
  linkDocId,
  legacyLinkFilter,
  migrateLegacyLink,
  migrateLegacyLinks,
  findLink,
  upsertLink,
  setLinkedUsername
};
