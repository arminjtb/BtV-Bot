import config from "../lib/config.js";
import umaru from "../lib/umaru.js";
import quizPromise from "../lib/quizPromise.js";

const SKIP_CHANNELS = new Set([
  "1454975021662605344" // admins
]);

export default {
  name: "messageCreate",
  async execute(message, client) {
    try {
      if (!message?.guild || message.author?.bot) return;
      if (!client?.db) return;

      const channelId = String(message.channel.id);
      if (quizPromise.isQuizTargetChannel(channelId) || SKIP_CHANNELS.has(channelId)) return;

      const pending = await quizPromise.isPending(client.db, message.author.id);
      if (!pending) return;

      const { shouldNag, count, stage } = await quizPromise.recordPendingMessage(client.db, message.author.id);
      if (!shouldNag) return;

      const member = message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));
      const tone = member ? umaru.toneForMember(member) : "none";
      const userId = String(message.author.id);
      const isOwner = userId === String(config.UMARU.ownerId);
      const category = `quizNag${Math.min(3, Math.max(1, Number(stage) || 1))}`;
      const line = umaru.phraseFor({ category, tone, userId, vars: { count } });
      if (!line) return;

      await message.reply({
        content: line,
        allowedMentions: { parse: [], users: isOwner ? [] : [userId] }
      });
    } catch (err) {
      console.error("[umaruQuizNag] Error:", err.message);
    }
  }
};
