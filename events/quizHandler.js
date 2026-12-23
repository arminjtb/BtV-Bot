import { Events } from 'discord.js';
import config from '../lib/config.js';
import { LEVEL_CONFIG, KOTOBA_BOT_ID, validateSoloQuiz } from '../lib/quizLevels.js';
import duel from '../lib/duel.js';
import { announceDuelResult } from '../lib/duelAnnounce.js';
import { awardSoloQuizPass } from '../lib/soloAward.js';

console.log('========================================');
console.log('✅ QUIZ HANDLER (KOTOBA LEGACY) CARGADO');
console.log('========================================');

const TARGET_CHANNEL_IDS = config.CHANNELS.quizTargets;

export default {
  name: Events.MessageCreate,
  async execute(message, clientArg) {
    try {
      // ── VALIDACIÓN DE CANAL (INCLUYENDO HILOS) ─────────────────────
      let isInTargetChannel = false;
      if (TARGET_CHANNEL_IDS.includes(message.channel.id)) {
        isInTargetChannel = true;
      } else if (message.channel.isThread()) {
        if (TARGET_CHANNEL_IDS.includes(message.channel.parentId)) {
          isInTargetChannel = true;
        }
      }
      if (!isInTargetChannel) return;

      if (message.author.id !== KOTOBA_BOT_ID) return;
      if (!message.embeds?.length) return;

      const embed = message.embeds[0];
      const title = embed.title || '';
      if (!title.includes('Quiz Ended') && !title.includes('Ended')) return;

      const reportField = embed.fields?.find(
        (f) =>
          (f.name === 'Game Report' || f.name?.includes('Report')) &&
          f.value.includes('kotobaweb.com'),
      );
      if (!reportField) return;

      const match = reportField.value.match(/\((https?:\/\/[^)]+)\)/);
      if (!match) return;

      const apiUrl = match[1].replace('/dashboard/', '/api/');
      const res = await fetch(apiUrl);
      if (!res.ok) return;

      const data = await res.json();
      const deckShortName = data.decks?.[0]?.shortName;
      const levelCfg = LEVEL_CONFIG[deckShortName];
      if (!levelCfg) return;

      const client = clientArg || message.client;
      const guildId = message.guildId || message.guild?.id;

      // ── DUELOS (reportes Kotoba legacy) ─────────────────────────────
      const participantCount = data.participants?.length ?? 0;
      if (participantCount >= 2 && participantCount <= duel.MAX_DUEL_PLAYERS) {
        if (!client?.db) return;
        const result = await duel.resolveQuizReport(client.db, {
          data,
          deckShortName,
          guildId,
          channelId: message.channel.id,
          reportUrl: match[1]
        });
        if (result.handled) {
          const guild = message.guild || (guildId ? client.guilds?.cache?.get?.(guildId) : null);
          await announceDuelResult({ channel: message.channel, result, guild, client, message });
        }
        return;
      }

      // ── QUIZ INDIVIDUAL (reportes Kotoba legacy) ────────────────────
      const validation = validateSoloQuiz(data, levelCfg.level);
      if (!validation.ok) return;
      const participant = data.participants?.[0];
      const userId = participant?.discordUser?.id;
      if (!message.guild || !userId) return;
      await awardSoloQuizPass({
        client,
        guild: message.guild,
        channel: message.channel,
        userId,
        deckShortName,
        score: validation.score
      });
    } catch (err) {
      console.error('💥 Error en quiz handler:', err);
    }
  },
};
