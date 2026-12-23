import {
  buildBookmarkDM,
  buildBookmarkRecord,
  getBookmarkEmojiConfig,
  matchesBookmarkEmoji
} from "../lib/bookmark.js";

const PENDING_STALE_MS = 30_000;

async function resolveMessage(reaction) {
  if (reaction.partial) {
    try {
      await reaction.fetch();
    } catch {
      return null;
    }
  }

  let message = reaction.message;
  if (!message) return null;

  if (message.partial) {
    try {
      message = await message.fetch();
    } catch {
      return null;
    }
  }

  return message;
}

export default {
  name: "messageReactionAdd",

  async execute(reaction, user, client) {
    try {
      if (!reaction || !user || !client?.db) return;

      if (user.partial) await user.fetch().catch(() => null);
      if (user.bot) return;

      const config = getBookmarkEmojiConfig();
      if (!matchesBookmarkEmoji(reaction.emoji, config)) return;

      const message = await resolveMessage(reaction);
      if (!message) return;

      const guildId = message.guildId || message.guild?.id;
      if (!guildId) return;

      const record = buildBookmarkRecord(message, user.id);
      const docId = record._id;
      const existing = await client.db.findOne({ _id: docId });

      if (existing?.dmSent) return;

      if (existing?.dmStatus === "pending") {
        const pendingAge = Date.now() - new Date(existing.pendingAt || 0).getTime();
        if (pendingAge < PENDING_STALE_MS) return;
      }

      if (!existing) {
        const { _id, ...fields } = record;
        try {
          await client.db.updateOne({ _id }, { $set: fields }, { upsert: true });
        } catch (err) {
          if (err?.code === 11000) return;
          throw err;
        }
      } else {
        const claim = await client.db.updateOne(
          { _id: docId, dmSent: { $ne: true } },
          {
            $set: {
              dmStatus: "pending",
              pendingAt: new Date(),
              dmAttempts: (Number(existing.dmAttempts) || 0) + 1,
              updatedAt: new Date()
            }
          }
        );
        if (!claim || claim.modifiedCount === 0) return;
      }

      try {
        const payload = buildBookmarkDM(message, user, { bookmarkedAt: record.bookmarkedAt });
        await user.send(payload);
        const sentAt = new Date();
        await client.db.updateOne(
          { _id: docId },
          {
            $set: {
              dmSent: true,
              dmStatus: "sent",
              dmError: null,
              dmSentAt: sentAt,
              updatedAt: sentAt
            }
          }
        );
      } catch (err) {
        const failedAt = new Date();
        const errorMessage = "No pude enviarte el DM. Revisa que tus mensajes directos estén abiertos.";
        await client.db.updateOne(
          { _id: docId },
          {
            $set: {
              dmSent: false,
              dmStatus: "failed",
              dmError: errorMessage,
              updatedAt: failedAt
            }
          }
        ).catch(() => {});
        await message.react("❌").catch(() => {});
        console.warn(`[bookmark] No pude enviar DM a ${user.id} (${message.id}):`, err?.message || err);
      }
    } catch (err) {
      console.error("[bookmark] Error al guardar marcador:", err);
    }
  }
};
