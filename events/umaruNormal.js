// Situaciones normales de Umaru: menciones, cumpleaños, festivos, aniversarios,
// regresos, saludos diarios, hora tardía, reacciones emocionales y recordatorio de cumpleaños.
import config from "../lib/config.js";
import umaru from "../lib/umaru.js";
import {
  claimHolidayGreeting,
  getActiveHoliday,
  getLocalDateParts,
  holidayCategory,
  normalToneFor
} from "../lib/umaruCalendar.js";
import {
  claimBirthdayGreeting,
  getActiveBirthday,
  getBirthday,
  recordBirthdayReminderMessage
} from "../lib/birthdays.js";
import memberTime from "../lib/memberTime.js";
import {
  DAILY_GREETING_PROBABILITY,
  DAILY_PRAISE_PROBABILITY,
  LATE_NIGHT_PROBABILITY,
  REACTION_PROBABILITY,
  canReactToMood,
  canReplyToMention,
  canSendSpontaneous,
  claimDailyPraise,
  claimDailyRoll,
  claimLateNight,
  claimServerAnniversaryGreeting,
  claimWeekendGreeting,
  detectPraiseLanguage,
  detectReaction,
  getActiveServerAnniversary,
  isMentionOrReplyToBot,
  markBotReply,
  markMentionReply,
  markMoodReaction,
  touchLastSeen
} from "../lib/umaruSocial.js";

const SKIP_CHANNELS = new Set([
  "1454975021662605344", // admins
  ...config.CHANNELS.quizTargets.map(String),
  String(config.CHANNELS.quizEntry || "")
]);

export function shouldSkipUmaruNormalMessage(message) {
  if (!message?.guild || message.author?.bot) return true;
  const channelId = String(message.channel?.id || "");
  if (channelId && SKIP_CHANNELS.has(channelId)) return true;
  const parentId = message.channel?.parentId ? String(message.channel.parentId) : "";
  if (parentId && SKIP_CHANNELS.has(parentId)) return true;
  return false;
}

async function memberFor(message, userId) {
  if (message.member) return message.member;
  return message.guild?.members?.fetch?.(userId).catch(() => null) || null;
}

export default {
  name: "messageCreate",
  async execute(message, client) {
    try {
      if (shouldSkipUmaruNormalMessage(message)) return;
      if (!client?.db) return;

      const db = client.db;
      const userId = String(message.author.id);
      const member = await memberFor(message, userId);
      const tone = normalToneFor(member, userId);
      const isOwner = userId === String(config.UMARU.ownerId);
      const allowedMentions = { parse: [], users: isOwner ? [] : [userId] };
      const now = new Date();
      const nowMs = now.getTime();

      const replyWith = async (category, vars = {}) => {
        const line = umaru.phraseFor({ category, tone, userId, vars });
        if (!line) return false;
        await message.reply({ content: line, allowedMentions });
        markBotReply(userId, message.channel.id, nowMs);
        return true;
      };

      // 1) Mención o respuesta directa a Umaru (con cooldown por miembro).
      // Si está en cooldown, ignoramos el mensaje para no encadenar otras respuestas.
      if (client.user?.id && isMentionOrReplyToBot(message, client.user.id)) {
        if (canReplyToMention(userId, nowMs)) {
          markMentionReply(userId, nowMs);
          await replyWith("mentionReply");
        }
        return;
      }

      // Actualizamos la última vez visto y calculamos si vuelve tras una ausencia.
      const returnInfo = await touchLastSeen(db, userId, { now });

      // 2) Cumpleaños registrado (o declinado).
      const birthday = await getBirthday(db, userId);
      const hasBirthdayRecord = Boolean(birthday);
      if (birthday && !birthday.declined) {
        const activeBirthday = getActiveBirthday(birthday, now);
        if (activeBirthday) {
          const claimed = await claimBirthdayGreeting(db, {
            userId,
            guildId: message.guild.id,
            channelId: message.channel.id,
            year: activeBirthday.year,
            now
          });
          if (claimed && await replyWith("birthday")) return;
        }
      }

      // 3) Regreso tras varios días sin aparecer.
      if (returnInfo.isReturning) {
        if (await replyWith("returnAfterAbsence", { days: returnInfo.days })) return;
      }

      // 4) Festivo activo (ventana Japón -> México): una felicitación por miembro y festivo.
      const activeHoliday = getActiveHoliday(now);
      if (activeHoliday) {
        const claimed = await claimHolidayGreeting(db, {
          userId,
          guildId: message.guild.id,
          channelId: message.channel.id,
          holiday: activeHoliday.holiday,
          year: activeHoliday.year,
          now
        });
        if (claimed && await replyWith(holidayCategory(activeHoliday.holiday))) return;
      }

      // 5) Aniversario en el servidor.
      const anniversary = getActiveServerAnniversary(member, now);
      if (anniversary) {
        const claimed = await claimServerAnniversaryGreeting(db, {
          userId,
          guildId: message.guild.id,
          channelId: message.channel.id,
          year: anniversary.year,
          now
        });
        if (claimed) {
          const yearsText = anniversary.years === 1 ? "1 año" : `${anniversary.years} años`;
          if (await replyWith("serverAnniversary", { years: yearsText })) return;
        }
      }

      // Hora local del miembro (guardada con /hora o México por defecto).
      const timeDoc = await memberTime.getMemberTime(db, userId);
      const local = memberTime.getMemberLocalParts(now, timeDoc);
      const dateKey = local.dateKey;

      // 6) Madrugada: una oportunidad por noche/miembro con probabilidad baja.
      if (memberTime.isLateMinutes(local.totalMinutes)
        && canSendSpontaneous(userId, message.channel.id, nowMs)) {
        if (await claimLateNight(db, { userId, dateKey, now })) {
          if (Math.random() < LATE_NIGHT_PROBABILITY) {
            if (await replyWith("lateNight", { time: local.timeText })) return;
          }
        }
      }

      // 7) Primer mensaje del día de cada miembro: una sola tirada de probabilidad.
      if (await claimDailyRoll(db, { userId, dateKey, now })) {
        if (Math.random() < DAILY_GREETING_PROBABILITY
          && canSendSpontaneous(userId, message.channel.id, nowMs)) {
          let category = null;
          const isWeekend = local.weekday === 0 || local.weekday === 6;
          if (isWeekend) {
            const mexicoDateKey = getLocalDateParts(now, config.TIME_ZONES.mexico).dateKey;
            const claimedWeekend = await claimWeekendGreeting(db, {
              dateKey: mexicoDateKey,
              userId,
              guildId: message.guild.id,
              now
            });
            if (claimedWeekend) category = "dailyWeekend";
          } else if (local.weekday === 4) {
            category = "dailyThursday";
          } else if (local.hour >= 5 && local.hour < 12) {
            category = "dailyMorning";
          } else if (local.hour >= 12 && local.hour < 20) {
            category = "dailyAfternoon";
          } else {
            category = "dailyEvening";
          }
          if (category && await replyWith(category)) return;
        }
      }

      // Nombres del autor: si su nick está en japonés no debe contar como japonés escrito.
      const authorNames = [
        message.member?.displayName,
        message.author?.globalName,
        message.author?.username
      ].filter(Boolean);

      // 8) Elogio por escribir en japonés o inglés: una vez al día por miembro.
      const praiseCategory = detectPraiseLanguage(message.content, { authorNames });
      if (praiseCategory
        && canSendSpontaneous(userId, message.channel.id, nowMs)
        && await claimDailyPraise(db, { userId, dateKey, now })) {
        if (Math.random() < DAILY_PRAISE_PROBABILITY) {
          if (await replyWith(praiseCategory)) return;
        }
      }

      // 9) Reacción emocional por palabra clave: probabilidad + cooldown por miembro.
      const reaction = detectReaction(message.content, { authorNames });
      const reactionCategory = reaction?.category;
      if (reactionCategory
        && canReactToMood(userId, nowMs)
        && canSendSpontaneous(userId, message.channel.id, nowMs)) {
        if (Math.random() < REACTION_PROBABILITY) {
          markMoodReaction(userId, nowMs);
          if (await replyWith(reactionCategory, { word: reaction.word || "草" })) return;
        }
      }

      // 10) Recordatorio para registrar cumpleaños (a quien no lo tiene ni declinó).
      if (!hasBirthdayRecord) {
        const reminder = await recordBirthdayReminderMessage(db, userId, { now });
        if (reminder.shouldRemind) {
          await replyWith("birthdayReminder");
        }
      }
    } catch (err) {
      console.error("[umaruNormal] Error:", err?.message || err);
    }
  }
};
