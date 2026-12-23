// Anuncio público de logros desbloqueados en el canal de felicitaciones.
import { AttachmentBuilder } from "discord.js";
import config from "./config.js";
import achievements from "./achievements.js";
import { generateAchievementCard, cleanupAchievementCard } from "./achievementCard.js";

export function achievementAnnouncementText({ username, unlocked }) {
  const lines = unlocked.map(def =>
    `🏅 **${def.jp} · ${def.es}** — ${achievements.TIER_LABELS[def.tier] || def.tier} · ${def.desc}`
  );
  const head = unlocked.length === 1
    ? `🏅 **${username}** desbloqueó un logro:`
    : `🏅 **${username}** desbloqueó ${unlocked.length} logros:`;
  return [head, ...lines].join("\n");
}

export async function announceUnlocked({ client, guild = null, userId, unlocked }) {
  if (!client || !Array.isArray(unlocked) || unlocked.length === 0) return false;
  const channelId = String(config.CHANNELS.quizCongrats || "");
  if (!channelId) return false;
  const channel = await client.channels?.fetch?.(channelId).catch(() => null)
    || guild?.channels?.cache?.get?.(channelId)
    || null;
  if (!channel?.send) return false;

  const member = await guild?.members?.fetch?.(userId).catch(() => null);
  const user = member?.user || await client.users?.fetch?.(userId).catch(() => null);
  const username = String(userId) === String(config.UMARU.ownerId)
    ? "お兄ちゃん"
    : (member?.displayName || user?.globalName || user?.username || `Usuario ${String(userId).slice(-4)}`);

  const files = [];
  const paths = [];
  try {
    for (const def of unlocked) {
      const payload = achievements.buildSingleCardData(def, { unlockedAt: def.unlockedAt });
      if (!payload) continue;
      const p = await generateAchievementCard(payload);
      paths.push(p);
      files.push(new AttachmentBuilder(p, { name: `logro-${def.id}.png` }));
    }
    const content = achievementAnnouncementText({ username, unlocked });
    if (files.length > 0) {
      await channel.send({ content, files, allowedMentions: { parse: [] } });
    } else {
      await channel.send({ content, allowedMentions: { parse: [] } });
    }
    return true;
  } catch (err) {
    console.warn("[logros] No pude anunciar logro:", err?.message || err);
    return false;
  } finally {
    for (const p of paths) cleanupAchievementCard(p);
  }
}

export default { announceUnlocked, achievementAnnouncementText };
