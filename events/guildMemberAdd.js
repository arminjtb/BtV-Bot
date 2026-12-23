import config from "../lib/config.js";
import quizPromise from "../lib/quizPromise.js";
import { buildPromisePrompt } from "../lib/quizPromiseFlow.js";

export default {
  name: "guildMemberAdd",
  async execute(member) {
    try {
      if (!member || member.user?.bot) return;
      const guild = member.guild;
      const channelId = config.UMARU.quizEntryChannelId || config.CHANNELS.quizEntry;
      const channel = guild.channels.cache.get(channelId) || (await guild.channels.fetch(channelId).catch(() => null));
      if (!channel?.isTextBased()) {
        console.warn(`[quizPromise] Canal de entrada ${channelId} no encontrado.`);
        return;
      }
      if (member.roles?.cache?.has?.(config.UMARU.quizAccessRoleId)) return;
      await channel.send(buildPromisePrompt(member));
    } catch (err) {
      console.error("[quizPromise] Error avisando a nuevo miembro:", err);
    }
  }
};
