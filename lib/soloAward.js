// Entrega de recompensas del quiz individual de Hanny (compartido entre nativo y Kotoba).
import { generateQuizImage, cleanupTempImage } from "../events/imageGenerator.js";
import config from "./config.js";
import umaru from "./umaru.js";
import { getLevelConfig } from "./quizLevels.js";
import quizPromise from "./quizPromise.js";
import wordFails from "./wordFails.js";

export async function awardSoloQuizPass({ client, guild, channel, userId, deckShortName, score = 25, reportToken = null }) {
  const levelCfg = getLevelConfig(deckShortName);
  if (!levelCfg) return { awarded: false, reason: "deck" };
  if (!guild || !channel || !userId) return { awarded: false, reason: "missing" };

  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return { awarded: false, reason: "member" };

  const userIdStr = String(userId);
  const pending = client?.db ? await quizPromise.isPending(client.db, userIdStr).catch(() => null) : null;
  const promiseForThisQuiz = pending && deckShortName === "btv1" ? pending : null;

  if (!promiseForThisQuiz && member.roles.cache.has(levelCfg.roleId)) {
    await channel.send(`¡Buen intento ${umaru.targetFor(userIdStr)}! Veo que ya posees el rol de este nivel, así que no se generará una nueva felicitación.`);
    return { awarded: false, reason: "already" };
  }

  let wasPromise = false;
  let completedPromise = null;
  if (promiseForThisQuiz) {
    completedPromise = await quizPromise.completePromise(client.db, userIdStr, { by: "quiz" });
    wasPromise = Boolean(completedPromise);
    if (wasPromise && completedPromise.promiseRoleId) {
      await member.roles.remove(completedPromise.promiseRoleId).catch(err => {
        console.warn(`[quiz] No pude quitar el rol de promesa a ${userIdStr}:`, err.message);
      });
    }
  }

  if (!wasPromise && member.roles.cache.has(levelCfg.roleId)) {
    await channel.send(`¡Buen intento ${umaru.targetFor(userIdStr)}! Veo que ya posees el rol de este nivel, así que no se generará una nueva felicitación.`);
    return { awarded: false, reason: "already" };
  }

  let roleName = `Nivel ${levelCfg.level}`;
  const role = await guild.roles.fetch(levelCfg.roleId).catch(() => null);
  if (role) roleName = role.name;
  const userName = member.displayName || member.user?.username || "Alguien";
  const avatarUrl = member.user?.displayAvatarURL?.({ extension: "png", size: 256 }) || "none";
  const expectedScoreLimit = 50;
  const imagePath = await generateQuizImage({
    level: levelCfg.level,
    avatarUrl,
    roleName,
    passed: true,
    score,
    maxScore: expectedScoreLimit,
    username: userName
  }).catch(() => null);

  try {
    const tone = umaru.toneForMember(member);
    const umaruLine = umaru.phraseFor({
      category: wasPromise ? "quizDone" : "quizPass",
      tone,
      userId: userIdStr,
      vars: { count: completedPromise?.nagCount || completedPromise?.messageCount || 1 }
    });
    const resultMsg = `🎉 **¡QUIZ ACEPTADO!** ${userName} ha superado ${roleName}.${umaruLine ? `\n${umaruLine}` : ""}`;
    const payload = { content: resultMsg };
    if (imagePath) payload.files = [imagePath];
    if (reportToken) payload.components = [wordFails.buildMistakesButton(reportToken)];
    await channel.send(payload);

    if (wasPromise) {
      const redeemLine = umaru.phraseFor({ category: "quizRedeem", tone, userId: userIdStr });
      if (redeemLine) {
        const isOwner = userIdStr === String(config.UMARU.ownerId);
        await channel.send({
          content: redeemLine,
          allowedMentions: { parse: [], users: isOwner ? [] : [userIdStr] }
        }).catch(err => console.warn(`[quiz] No pude enviar la frase de redención a ${userIdStr}:`, err.message));
      }
    }

    if (!member.roles.cache.has(levelCfg.roleId)) {
      await member.roles.add(levelCfg.roleId).catch(err => {
        console.warn(`[quiz] No pude dar el rol ${levelCfg.roleId} a ${userIdStr}:`, err.message);
      });
    }

    const congratsChannel = await guild.channels.fetch(config.CHANNELS.quizCongrats).catch(() => null);
    if (congratsChannel) {
      const congratsPayload = {
        content: `🎊 **¡Nueva victoria!** ${umaru.targetFor(userIdStr)} ha alcanzado el rango de **${roleName}**.`
      };
      if (imagePath) congratsPayload.files = [imagePath];
      await congratsChannel.send(congratsPayload);
    }
    return { awarded: true, wasPromise, roleName, imagePath };
  } finally {
    if (imagePath) cleanupTempImage(imagePath);
  }
}

export async function sendSoloQuizFail({ guild, channel, userId, deckShortName, score = 0, wrong = 0, reportToken = null, cancelled = false }) {
  const levelCfg = getLevelConfig(deckShortName);
  if (!levelCfg || !guild || !channel || !userId) return;
  const userIdStr = String(userId);
  const member = await guild.members.fetch(userIdStr).catch(() => null);
  const userName = member?.displayName || member?.user?.username || "Alguien";
  let roleName = `Nivel ${levelCfg.level}`;
  const role = await guild.roles.fetch(levelCfg.roleId).catch(() => null);
  if (role) roleName = role.name;
  const imagePath = await generateQuizImage({
    level: levelCfg.level,
    avatarUrl: member?.user?.displayAvatarURL?.({ extension: "png", size: 256 }) || "none",
    roleName,
    passed: false,
    score,
    maxScore: 50,
    username: userName,
    mode: cancelled ? "cancelled" : undefined
  }).catch(() => null);
  try {
    const fallosLabel = wrong === 1 ? "fallo" : "fallos";
    const content = cancelled
      ? `🛑 **Quiz cancelado** — ${umaru.targetFor(userIdStr)} canceló el quiz de **${roleName}** con **${score}/50** y ${wrong} ${fallosLabel}. ¡Puedes intentarlo de nuevo!`
      : `❌ **Quiz no superado** — ${umaru.targetFor(userIdStr)} falló ${wrong} veces en **${roleName}** (puntuación ${score}/50). ¡Puedes intentarlo de nuevo!`;
    const payload = { content };
    if (imagePath) payload.files = [imagePath];
    if (reportToken) payload.components = [wordFails.buildMistakesButton(reportToken)];
    await channel.send(payload);
  } finally {
    if (imagePath) cleanupTempImage(imagePath);
  }
}

export default { awardSoloQuizPass, sendSoloQuizFail };
