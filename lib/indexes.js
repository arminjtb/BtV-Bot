// Índices de la colección compartida `btv`. Se crean al arrancar (createIndex es idempotente).
// Los _id canónicos ya usan el índice _id; estos cubren las consultas por kind/campos.

const INDEX_SPECS = [
  {
    key: { kind: 1, nihongoUsername: 1 },
    name: "link_username",
    partialFilterExpression: { kind: "link" }
  },
  { key: { discordId: 1 }, name: "discordId_lookup" },
  { key: { kind: 1, discordId: 1 }, name: "kind_discordId" },
  {
    key: { kind: 1, status: 1 },
    name: "one_active_daily_character_event",
    unique: true,
    partialFilterExpression: { kind: "dailyCharacterEvent", status: "active" }
  },
  { key: { kind: 1, workType: 1, workContentId: 1, claimed: 1 }, name: "character_by_work_claimed" },
  { key: { kind: 1, memberCount: -1 }, name: "eligible_work_memberCount" },
  { key: { kind: 1, discordId: 1, wonAt: -1 }, name: "character_owned_by_user" },
  { key: { kind: 1, characterId: 1 }, name: "character_owned_by_character" },
  { key: { kind: 1, discordId: 1, bookmarkedAt: -1 }, name: "bookmark_by_user_date" },
  { key: { kind: 1, type: 1, contentId: 1, lastLoggedAt: -1 }, name: "coimmersion_by_media_date" },
  { key: { kind: 1, lastLoggedAt: -1 }, name: "coimmersion_recent" },
  { key: { kind: 1, done: 1 }, name: "torbox_active" },
  { key: { kind: 1, status: 1, remindAt: 1 }, name: "reminder_due" },
  { key: { kind: 1, userId: 1, status: 1, remindAt: 1 }, name: "reminder_by_user" },
  { key: { kind: 1, userId: 1, wordKey: 1 }, name: "word_fail_by_user" },
  { key: { kind: 1, wordKey: 1 }, name: "word_fail_by_word" },
  { key: { kind: 1, startAt: -1 }, name: "readathon_by_date" },
  { key: { kind: 1, status: 1 }, name: "quiz_promise_status" },
  { key: { kind: 1, status: 1, expiresAt: 1 }, name: "duel_match_status_expiry" },
  { key: { kind: 1, guildId: 1, channelId: 1, playerIds: 1, status: 1 }, name: "duel_match_players" },
  { key: { kind: 1, rating: -1, games: -1 }, name: "duel_elo_ranking" },
  { key: { kind: 1 }, name: "kind" }
];

async function ensureIndexes(db) {
  if (!db || typeof db.createIndex !== "function") return { created: 0, failed: 0 };

  let created = 0;
  let failed = 0;
  for (const spec of INDEX_SPECS) {
    const { key, ...options } = spec;
    try {
      await db.createIndex(key, options);
      created += 1;
    } catch (err) {
      failed += 1;
      console.error(`[indexes] No se pudo crear ${options.name}:`, err.message);
    }
  }
  return { created, failed };
}

module.exports = { INDEX_SPECS, ensureIndexes };
