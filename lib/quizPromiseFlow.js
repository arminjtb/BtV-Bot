import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import config from "./config.js";
import umaru from "./umaru.js";
import quizPromise from "./quizPromise.js";
import nativeQuiz from "./nativeQuiz.js";
import { generateNoQuizImage, cleanupTempImage } from "../events/imageGenerator.js";

export function buildPromisePrompt(member) {
  const userId = String(member.id ?? member.user?.id);
  const target = umaru.targetFor(userId);
  const content = `${target}、ようこそ！ Para entrar al server hay que pasar el **quiz de Hanny** en <#${config.CHANNELS.quizEntry}>.\n` +
    "¿Lo haces ahora o me prometes que lo harás después?\n" +
    "Si lo pospones te doy acceso provisional y un rol muy poco favorecedor hasta que lo apruebes. 😏";
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`quizpromise:help:${userId}`)
      .setLabel("Hacer quiz ahora")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`quizpromise:later:${userId}`)
      .setLabel("Lo haré después")
      .setStyle(ButtonStyle.Secondary)
  );
  const isOwner = String(userId) === String(config.UMARU.ownerId);
  return {
    content,
    components: [row],
    allowedMentions: { parse: [], users: isOwner ? [] : [userId] }
  };
}

async function handleHelp(interaction, targetUserId) {
  if (String(interaction.user.id) !== targetUserId) {
    return interaction.reply({ content: "Este botón no es para ti.", flags: 64 });
  }
  await interaction.deferReply({ flags: 64 });
  const member = await interaction.guild.members.fetch(targetUserId).catch(() => null);
  const pendingPromise = interaction.client?.db
    ? await quizPromise.isPending(interaction.client.db, targetUserId).catch(() => null)
    : null;
  if (!pendingPromise && member?.roles.cache.has(config.UMARU.quizAccessRoleId)) {
    return interaction.editReply({ content: "Ya tienes acceso al servidor. ¡Puedes usar los canales con normalidad!" });
  }
  const quizChannelId = config.UMARU.quizEntryChannelId || config.CHANNELS.quizEntry;
  const quizChannel = await interaction.guild.channels.fetch(quizChannelId).catch(() => null);
  if (!quizChannel?.send) {
    return interaction.editReply({ content: "No pude encontrar el canal del quiz. Avisa a un admin." });
  }
  if (nativeQuiz.getSession(quizChannel.id)) {
    return interaction.editReply({ content: `Ya hay un quiz activo en <#${quizChannelId}>. Espera a que termine o pide que lo cancelen.` });
  }
  const started = await nativeQuiz.startSoloQuiz({
    client: interaction.client,
    userId: targetUserId,
    deckShortName: "btv1",
    guild: interaction.guild,
    channel: quizChannel
  });
  if (!started.ok) {
    return interaction.editReply({ content: "No pude iniciar el quiz ahora mismo. Intenta de nuevo o avisa a un admin." });
  }
  return interaction.editReply({
    content: `📚 **¡Quiz iniciado en <#${quizChannelId}>!** Responde ahí escribiendo la lectura (hiragana, katakana o romaji).
` +
      "Cuando llegues a 25 puntos te daré el rol de acceso. Si no puedes ahora, pulsa **Lo haré después**."
  });
}

async function handleLater(interaction, targetUserId) {
  if (String(interaction.user.id) !== targetUserId) {
    return interaction.reply({ content: "Este botón no es para ti.", flags: 64 });
  }
  await interaction.deferReply();
  const guild = interaction.guild;
  const client = interaction.client;
  const member = await guild.members.fetch(targetUserId).catch(() => null);
  if (!member) return interaction.editReply({ content: "No pude encontrarte en el servidor." });

  const existing = client?.db ? await quizPromise.isPending(client.db, targetUserId) : null;
  if (existing) {
    return interaction.editReply({ content: `${umaru.targetFor(targetUserId)}, ya tienes una promesa pendiente. ¡Cúmplela!` });
  }
  if (member.roles.cache.has(config.UMARU.quizAccessRoleId)) {
    return interaction.editReply({ content: `${umaru.targetFor(targetUserId)}, ya tienes el rol de acceso, no necesitas prometer nada.` });
  }

  const accessRole = await quizPromise.resolveAccessRole(guild);
  if (!accessRole) {
    return interaction.editReply({ content: "No pude encontrar el rol de acceso configurado. Avisa a un admin." });
  }
  const promiseRole = await quizPromise.resolvePromiseRole(guild);
  const tone = umaru.toneForMember(member);

  try {
    await member.roles.add(accessRole.id);
  } catch (err) {
    console.warn("[quizPromise] No pude dar acceso:", err.message);
    return interaction.editReply({
      content: "No pude darte el rol de acceso (permisos del bot). Avisa a un admin para que lo resuelva."
    });
  }

  let promiseRoleId = null;
  if (promiseRole) {
    try {
      await member.roles.add(promiseRole.id);
      promiseRoleId = promiseRole.id;
    } catch (err) {
      console.warn("[quizPromise] No pude dar el rol feo:", err.message);
    }
  }

  if (client?.db) {
    await quizPromise.startPromise(client.db, {
      discordId: targetUserId,
      guildId: guild.id,
      channelId: interaction.channelId,
      promiseRoleId,
      accessRoleId: accessRole.id
    });
  }

  const line = umaru.phraseFor({ category: "quizPromiseConfirm", tone, userId: targetUserId });
  const note = promiseRoleId
    ? ""
    : "\n-# (No pude ponerte el rol feo por permisos; igualmente te estaré recordando el quiz.)";
  const isOwner = String(targetUserId) === String(config.UMARU.ownerId);
  const userName = isOwner ? "お兄ちゃん" : (member.displayName || member.user?.username || "Alguien");
  const resultMsg = `📝 **¡ENTRÓ SIN QUIZ!** ${userName} decidió entrar sin hacer el quiz.${line ? `\n${line}` : ""}${note}`;

  let imagePath = null;
  try {
    imagePath = await generateNoQuizImage({
      avatarUrl: member.user?.displayAvatarURL?.({ extension: "png", size: 256 }),
      roleName: accessRole.name,
      username: userName
    });
  } catch (err) {
    console.warn("[quizPromise] No pude generar la imagen de no quiz:", err.message);
    imagePath = null;
  }

  const payload = {
    content: resultMsg,
    allowedMentions: { parse: [], users: isOwner ? [] : [targetUserId] }
  };
  if (imagePath) payload.files = [imagePath];

  try {
    await interaction.editReply(payload);

    // Mismo aviso que cuando alguien aprueba un quiz: también al canal de felicitaciones.
    if (imagePath && config.CHANNELS.quizCongrats && guild.channels?.fetch) {
      const congratsChannel = await guild.channels.fetch(config.CHANNELS.quizCongrats).catch(() => null);
      if (congratsChannel) {
        await congratsChannel.send({
          content: `📝 **¡Entrada sin quiz!** ${umaru.targetFor(targetUserId)} decidió entrar sin hacer el quiz y queda con acceso provisional **${accessRole.name}**.`,
          files: [imagePath],
          allowedMentions: { parse: [], users: isOwner ? [] : [targetUserId] }
        }).catch(err => console.warn("[quizPromise] No pude avisar en felicitaciones:", err.message));
      }
    }
  } finally {
    if (imagePath) cleanupTempImage(imagePath);
  }
}

// Aviso para un miembro suspendido: va al canal de entrada al quiz para que vea el botón
// "Hacer quiz ahora" (al quitarle ハニー vuelve a ver ese canal, que está oculto para ハニー).
export function buildSuspendedPrompt(member, { suspendedUntil = null } = {}) {
  const userId = String(member.id ?? member.user?.id);
  const target = umaru.targetFor(userId);
  const quizChannelId = config.UMARU.quizEntryChannelId || config.CHANNELS.quizEntry;
  const promiseRoleName = config.UMARU.quizPromiseRoleName || "FE@ SIN QUIZ";
  const lines = [
    `${target} fuiste dejado fuera del club: se te quitaron tus roles Hanny y solo conservas el rol \`${promiseRoleName}\`.`
  ];
  if (suspendedUntil) {
    const unix = Math.floor(new Date(suspendedUntil).getTime() / 1000);
    lines.push(
      `Podrás volver automáticamente <t:${unix}:R> (<t:${unix}:f>) sin hacer el quiz; si quieres entrar antes, aprueba el **quiz de Hanny** (ハニー).`
    );
  } else {
    lines.push("Para volver tienes que aprobar de nuevo el **quiz de Hanny** (ハニー).");
  }
  lines.push(`-# El quiz se hace en <#${quizChannelId}>.`);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`quizpromise:help:${userId}`)
      .setLabel("Hacer quiz ahora")
      .setStyle(ButtonStyle.Primary)
  );
  const isOwner = String(userId) === String(config.UMARU.ownerId);
  return {
    content: lines.join("\n"),
    components: [row],
    allowedMentions: { parse: [], users: isOwner ? [] : [userId] }
  };
}

// Comando admin: deja a un miembro "fuera" (sin NINGÚN rol Hanny, incluido ハニー) y lo obliga a
// volver a pasar el quiz de Hanny. Con `durationMs` la suspensión es temporal: al vencer,
// releaseExpiredSuspensions le devuelve sus roles sin necesidad de quiz.
export async function forceQuizPromise({ member, guild, db, adminId, channelId, reason = null, durationMs = null, now = new Date() }) {
  if (!member) throw new Error("No pude encontrar a ese miembro en el servidor.");
  if (member.user?.bot || member.bot) throw new Error("No puedo suspender a un bot.");
  if (!guild) throw new Error("Este comando solo funciona dentro del servidor.");
  if (!db) throw new Error("No hay conexión con la base de datos.");

  const accessRole = await quizPromise.resolveAccessRole(guild);
  if (!accessRole) throw new Error("No pude encontrar el rol de acceso configurado.");
  const promiseRole = await quizPromise.resolvePromiseRole(guild);
  const targetUserId = String(member.id ?? member.user?.id);

  const cache = member.roles?.cache;
  const hannyIds = new Set(umaru.HANNY_ROLES.map(r => String(r.roleId)));
  const hadHanny = [];
  for (const roleId of hannyIds) {
    if (cache?.has?.(roleId)) hadHanny.push(roleId);
  }

  // Si ya había una promesa pendiente (re-suspensión), conservamos los roles previos originales.
  const priorPending = await quizPromise.isPending(db, targetUserId).catch(() => null);
  const previousAll = [...new Set([...(priorPending?.previousRoleIds || []).map(String), ...hadHanny])];

  const warnings = [];
  const removedRoleIds = [];
  // Se quitan TODOS los roles Hanny, incluido ハニー (que también es el rol de acceso).
  for (const roleId of hadHanny) {
    try {
      await member.roles.remove(roleId);
      removedRoleIds.push(roleId);
    } catch (err) {
      warnings.push(`No pude quitar el rol ${roleId}: ${err.message}`);
    }
  }

  let promiseRoleId = null;
  if (promiseRole) {
    if (cache?.has?.(promiseRole.id)) {
      promiseRoleId = promiseRole.id;
    } else {
      try {
        await member.roles.add(promiseRole.id);
        promiseRoleId = promiseRole.id;
      } catch (err) {
        warnings.push(`No pude ponerle el rol ${promiseRole.name}: ${err.message}`);
      }
    }
  }

  const duration = Number(durationMs);
  const suspendedUntil = Number.isFinite(duration) && duration > 0
    ? new Date(now.getTime() + duration)
    : null;

  const promise = await quizPromise.startPromise(db, {
    discordId: targetUserId,
    guildId: guild.id,
    channelId,
    promiseRoleId,
    accessRoleId: accessRole.id,
    source: "admin",
    forcedBy: adminId,
    reason,
    previousRoleIds: previousAll,
    suspendedUntil,
    now
  });

  return {
    member,
    accessRole,
    promiseRole,
    promiseRoleId,
    previousRoleIds: previousAll,
    removedRoleIds,
    suspendedUntil,
    warnings,
    promise
  };
}

// Devuelve el acceso a quienes tenían una suspensión con `time` ya vencida (sin hacer quiz).
// Restaura sus roles Hanny previos (más ハニー si hiciera falta), quita FE@ SIN QUIZ,
// completa la promesa y avisa en el canal del quiz.
export async function releaseExpiredSuspensions(client, { now = new Date() } = {}) {
  const db = client?.db;
  if (!db || typeof db.find !== "function") return { released: [], failed: [] };
  const promises = await quizPromise.listExpiredSuspensions(db, now);
  const released = [];
  const failed = [];

  for (const promise of promises) {
    const userId = String(promise.discordId);
    try {
      const guild = client.guilds?.cache?.get?.(promise.guildId)
        || await client.guilds?.fetch?.(promise.guildId).catch(() => null);
      if (!guild) { failed.push({ userId, reason: "guild" }); continue; }
      const member = await guild.members?.fetch?.(userId).catch(() => null);
      if (!member) { failed.push({ userId, reason: "member" }); continue; }

      const accessRole = await quizPromise.resolveAccessRole(guild);
      const promiseRole = promise.promiseRoleId
        ? (guild.roles?.cache?.get?.(promise.promiseRoleId) || await guild.roles?.fetch?.(promise.promiseRoleId).catch(() => null))
        : await quizPromise.resolvePromiseRole(guild, { create: false });
      const cache = member.roles?.cache;
      const roleCache = guild.roles?.cache;
      const restoreIds = new Set((promise.previousRoleIds || []).map(String));
      if (accessRole?.id) restoreIds.add(String(accessRole.id));

      const warnings = [];
      for (const roleId of restoreIds) {
        if (cache?.has?.(roleId)) continue;
        // Si el rol ya no existe en el servidor, lo ignoramos.
        if (roleCache?.has && !roleCache.has(roleId)) continue;
        try {
          await member.roles.add(roleId);
        } catch (err) {
          warnings.push(`No pude devolver el rol ${roleId}: ${err.message}`);
        }
      }

      const removeRoleId = promiseRole?.id || promise.promiseRoleId || null;
      if (removeRoleId && cache?.has?.(removeRoleId)) {
        try {
          await member.roles.remove(removeRoleId);
        } catch (err) {
          warnings.push(`No pude quitar el rol ${removeRoleId}: ${err.message}`);
        }
      }

      // Si no pudo recuperar el rol de acceso, lo dejamos pendiente para reintentar luego.
      if (accessRole?.id && cache && !cache.has(accessRole.id)) {
        failed.push({ userId, reason: "access-role", warnings });
        continue;
      }

      await quizPromise.completePromise(db, userId, { now, by: "timeout" });

      const quizChannelId = config.UMARU.quizEntryChannelId || config.CHANNELS.quizEntry;
      const channel = guild.channels?.cache?.get?.(quizChannelId)
        || await guild.channels?.fetch?.(quizChannelId).catch(() => null);
      const isOwner = userId === String(config.UMARU.ownerId);
      await channel?.send?.({
        content: `⏰ **Suspensión cumplida:** ${umaru.targetFor(userId)} recupera su acceso al club. Ya no necesita hacer el quiz.`,
        allowedMentions: { parse: [], users: isOwner ? [] : [userId] }
      }).catch(() => {});

      released.push({ userId, restoredRoleIds: [...restoreIds], removedRoleId: removeRoleId, warnings });
    } catch (err) {
      failed.push({ userId, reason: err?.message || String(err) });
    }
  }

  return { released, failed };
}

export async function handleQuizPromiseInteraction(interaction) {
  const parts = String(interaction.customId || "").split(":");
  if (parts[0] !== "quizpromise") return false;
  const action = parts[1];
  const targetUserId = parts[2];
  if (!targetUserId) return false;
  if (action === "help") await handleHelp(interaction, targetUserId);
  else if (action === "later") await handleLater(interaction, targetUserId);
  else return false;
  return true;
}

export default { buildPromisePrompt, buildSuspendedPrompt, handleQuizPromiseInteraction, forceQuizPromise, releaseExpiredSuspensions };
