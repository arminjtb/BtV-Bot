// Cuenta mensajes escritos y días activos para los logros Hanny.
import achievements from "../lib/achievements.js";
import { announceUnlocked } from "../lib/achievementAnnounce.js";

export default {
  name: "messageCreate",
  async execute(message, client) {
    try {
      if (!message?.guild || message.author?.bot) return;
      if (!client?.db) return;
      const userId = String(message.author.id);
      const unlocked = await achievements.recordMessage(client.db, userId);
      if (unlocked.length > 0) {
        await announceUnlocked({ client, guild: message.guild, userId, unlocked });
      }
    } catch (err) {
      console.error("[logros] messageCreate:", err?.message || err);
    }
  }
};
