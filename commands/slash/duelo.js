import {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder
} from "discord.js";
import config from "../../lib/config.js";
import umaru from "../../lib/umaru.js";
import duel from "../../lib/duel.js";
import { LEVEL_CONFIG, getLevelConfig } from "../../lib/quizLevels.js";
import { generateDuelCard, cleanupDuelCard, accentForLevel, accentColorInt } from "../../lib/duelCard.js";
import { generateHannyCard, cleanupHannyCard } from "../../lib/hannyCards.js";
import nativeQuiz from "../../lib/nativeQuiz.js";

const DECK_CHOICES = Object.entries(LEVEL_CONFIG).map(([value, cfg]) => ({
  name: `btv${cfg.level} · ${cfg.label}`,
  value
}));

function isAllowedChannel(channelId) {
  return config.DUEL.channelIds.includes(String(channelId));
}

function allowedChannelsText() {
  return config.DUEL.channelIds.map(id => `<#${id}>`).join(", ") || "(ninguno configurado)";
}

function targetFor(userId) {
  return umaru.targetFor(userId, config.UMARU.ownerId);
}

function mentionUsers(ids) {
  return ids.map(String).filter(id => id !== String(config.UMARU.ownerId));
}

function participantsText(match) {
  return duel.playerIdsOf(match).map(targetFor).join(" vs ");
}

function otherIdsFor(match, excludeId) {
  return duel.playerIdsOf(match).filter(id => id !== String(excludeId));
}

function othersText(match, excludeId) {
  const ids = otherIdsFor(match, excludeId);
  return ids.length > 0 ? ids.map(targetFor).join(" と ") : "みんな";
}

function formatGoal(match) {
  const cfg = getLevelConfig(match.deck);
  const modeLabel = match.mode === "ranked" ? "🏆 Ranked (cuenta para Elo)" : "🎮 Casual (sin Elo)";
  const expires = Math.floor(new Date(match.expiresAt).getTime() / 1000);
  const target = Number(match.scoreLimit) || 20;
  return `**Deck:** ${cfg ? `btv${cfg.level} · ${cfg.label}` : match.deck}\n**Modo:** ${modeLabel}\n**Preguntas:** ${target}\n**Caduca:** <t:${expires}:R>`;
}

function challengePayload(match, phrase, statusLines = []) {
  const embed = new EmbedBuilder()
    .setColor(match.mode === "ranked" ? 0xf1c40f : 0x5865f2)
    .setTitle("⚔️ Reto de duelo")
    .setDescription([phrase, ...statusLines, formatGoal(match)].filter(Boolean).join("\n\n"))
    .addFields({
      name: "Participantes",
      value: participantsText(match),
      inline: false
    })
    .setFooter({ text: "Todos los retados deben aceptar el duelo" });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`duelo:accept:${match.matchId}`)
      .setLabel("Aceptar duelo")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`duelo:cancel:${match.matchId}`)
      .setLabel("Cancelar")
      .setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row] };
}

function acceptedPayload(match, phrase) {
  const instructions = duel.buildDuelInstructions(match);
  const embed = new EmbedBuilder()
    .setColor(match.mode === "ranked" ? 0xf1c40f : 0x5865f2)
    .setTitle("⚔️ Duelo aceptado")
    .setDescription(`${phrase}\n\n${instructions.text}`)
    .addFields({
      name: "Participantes",
      value: participantsText(match),
      inline: false
    })
    .setFooter({ text: `Duelo ${match.matchId} · ${match.mode}` });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`duelo:cancel:${match.matchId}`)
      .setLabel("Cancelar duelo")
      .setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row] };
}

function cancelledPayload(match, phrase) {
  const embed = new EmbedBuilder()
    .setColor(0x95a5a6)
    .setTitle("⚔️ Duelo cancelado")
    .setDescription(phrase)
    .setFooter({ text: `Duelo ${match.matchId}` });
  return { embeds: [embed], components: [] };
}

function pendingAcceptanceStatus(match) {
  const accepted = new Set([String(match.challengerId), ...(match.acceptedIds || []).map(String)]);
  const acceptedIds = duel.playerIdsOf(match).filter(id => accepted.has(id));
  const missingIds = duel.opponentIdsOf(match).filter(id => !accepted.has(id));
  const lines = [];
  if (acceptedIds.length > 1) lines.push(`✅ Aceptaron: ${acceptedIds.map(targetFor).join(", ")}`);
  if (missingIds.length > 0) lines.push(`⏳ Faltan: ${missingIds.map(targetFor).join(", ")}`);
  return { lines, missingIds };
}

async function handleRetar(interaction) {
  if (!interaction.guild) {
    return interaction.reply({ content: "Los duelos solo funcionan dentro del servidor.", flags: 64 });
  }
  if (!isAllowedChannel(interaction.channelId)) {
    return interaction.reply({
      content: `Los duelos solo se pueden jugar en: ${allowedChannelsText()}.`,
      flags: 64
    });
  }
  const rival = interaction.options.getUser("rival", true);
  const extraRivals = ["rival2", "rival3"]
    .map(name => interaction.options.getUser(name))
    .filter(Boolean);
  const rivals = [rival, ...extraRivals];
  const mode = interaction.options.getString("modo") || "ranked";
  const deck = interaction.options.getString("deck") || "btv1";
  const preguntas = interaction.options.getInteger("preguntas");
  const scoreLimit = mode === "casual" ? (preguntas || 20) : 20;

  if (rivals.some(user => user.bot)) {
    return interaction.reply({ content: "No puedes retar a un bot... bueno, a mí tampoco me ganas.", flags: 64 });
  }
  if (rivals.some(user => String(user.id) === String(interaction.user.id))) {
    return interaction.reply({ content: "No puedes retarte a ti mismo.", flags: 64 });
  }
  if (new Set(rivals.map(user => String(user.id))).size !== rivals.length) {
    return interaction.reply({ content: "No puedes retar a la misma persona dos veces.", flags: 64 });
  }
  if (rivals.length + 1 > duel.MAX_DUEL_PLAYERS) {
    return interaction.reply({
      content: `Un duelo puede tener como máximo ${duel.MAX_DUEL_PLAYERS} participantes (tú y ${duel.MAX_DUEL_PLAYERS - 1} rivales).`,
      flags: 64
    });
  }
  if (!interaction.client.db) {
    return interaction.reply({ content: "La base de datos no está disponible.", flags: 64 });
  }

  const created = await duel.createMatch(interaction.client.db, {
    challengerId: interaction.user.id,
    opponentIds: rivals.map(user => user.id),
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    deck,
    mode,
    scoreLimit
  });

  if (!created.ok) {
    const text = created.error === "busy"
      ? "Ya hay un duelo pendiente o en curso con uno de los participantes. Termínenlo o cancelen el anterior primero."
      : created.error === "too-many"
        ? `Un duelo puede tener como máximo ${duel.MAX_DUEL_PLAYERS} participantes.`
        : "No pude crear el duelo (revisa el modo y el deck).";
    return interaction.reply({ content: text, flags: 64 });
  }

  const phrases = [];
  for (const user of rivals) {
    const tone = await umaru.toneForUser(interaction.guild, user.id, "none");
    phrases.push(umaru.phraseFor({
      category: "duelChallenge",
      tone,
      userId: user.id,
      vars: {
        target: targetFor(user.id),
        opponent: targetFor(interaction.user.id)
      }
    }));
  }
  const phrase = phrases.join("\n");

  const reply = await interaction.reply({
    ...challengePayload(created.match, phrase),
    allowedMentions: { parse: [], users: mentionUsers([...rivals.map(u => u.id), interaction.user.id]) }
  }).then(() => interaction.fetchReply().catch(() => null));

  if (reply?.id) {
    await interaction.client.db.updateOne(
      { _id: created.match._id },
      { $set: { messageId: reply.id } }
    ).catch(() => {});
  }
}

async function handleCancelar(interaction) {
  const db = interaction.client.db;
  if (!db || !interaction.guild) {
    return interaction.reply({ content: "La base de datos no está disponible.", flags: 64 });
  }
  const now = new Date();
  const matchDoc = await db.findOne({
    kind: duel.DUEL_MATCH_KIND,
    status: { $in: ["pending", "ready"] },
    guildId: String(interaction.guildId),
    playerIds: String(interaction.user.id),
    expiresAt: { $gt: now }
  });
  if (!matchDoc) {
    return interaction.reply({ content: "No tienes ningún duelo pendiente en este servidor.", flags: 64 });
  }
  const match = await duel.cancelMatch(db, matchDoc.matchId, interaction.user.id, now);
  if (!match) {
    return interaction.reply({ content: "Ese duelo ya no está activo.", flags: 64 });
  }
  await nativeQuiz.stopByMatch(matchDoc.matchId, "cancelado");
  const otherIds = otherIdsFor(match, interaction.user.id);
  const tone = await umaru.toneForUser(interaction.guild, interaction.user.id, "none");
  const phrase = umaru.phraseFor({
    category: "duelCancelled",
    tone,
    userId: interaction.user.id,
    vars: { target: targetFor(interaction.user.id), opponent: othersText(match, interaction.user.id) }
  });
  const allowedMentions = { parse: [], users: mentionUsers(otherIds) };

  if (match.messageId) {
    const channel = await interaction.guild.channels.fetch(match.channelId).catch(() => null);
    const msg = await channel?.messages?.fetch(match.messageId).catch(() => null);
    if (msg) {
      await msg.edit({
        ...cancelledPayload(match, phrase),
        allowedMentions
      }).catch(() => {});
      return interaction.reply({
        content: "Duelo cancelado.",
        flags: 64
      });
    }
  }
  return interaction.reply({
    ...cancelledPayload(match, phrase),
    allowedMentions
  });
}

async function handleRanking(interaction) {
  const db = interaction.client.db;
  if (!db) {
    return interaction.reply({ content: "La base de datos no está disponible.", flags: 64 });
  }
  await interaction.deferReply();
  const all = await duel.getRanking(db, 100);
  if (all.length === 0) {
    return interaction.editReply({ content: "Todavía no hay duelos ranked registrados. ¡Reta a alguien con `/duelo retar`!" });
  }
  const top = all.slice(0, 10);
  const lines = top.map((doc, index) => {
    const medal = ["🥇", "🥈", "🥉"][index] || `#${index + 1}`;
    const name = targetFor(doc.discordId);
    return `${medal} ${name} — **${doc.rating}** Elo · ${doc.games || 0} partidas (${doc.wins || 0}V ${doc.losses || 0}D ${doc.draws || 0}E)`;
  });
  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle("🏆 Ranking de duelos (Elo)")
    .setDescription(lines.join("\n"))
    .setFooter({ text: `Base ${config.DUEL.baseRating} · K=${config.DUEL.k} (${config.DUEL.kPlacement} en colocación)` });
  const ownIndex = all.findIndex(doc => String(doc.discordId) === String(interaction.user.id));
  if (ownIndex >= 10) {
    embed.addFields({
      name: "Tu posición",
      value: `#${ownIndex + 1} — ${targetFor(interaction.user.id)}: **${all[ownIndex].rating}** Elo`,
      inline: false
    });
  }

  let cardPath = null;
  try {
    const entries = await Promise.all(top.map(async (doc, index) => {
      let name;
      if (String(doc.discordId) === String(config.UMARU.ownerId)) {
        name = "お兄ちゃん";
      } else {
        const member = await interaction.guild?.members.fetch(doc.discordId).catch(() => null);
        const user = member?.user || await interaction.client.users.fetch(doc.discordId).catch(() => null);
        name = member?.displayName || user?.globalName || user?.username || `Usuario ${String(doc.discordId).slice(-4)}`;
      }
      const streak = Number(doc.streak) || 0;
      const streakText = streak > 0 ? `+${streak}` : String(streak);
      return {
        rank: index + 1,
        name,
        elo: Number(doc.rating) || 0,
        detail: `${doc.games || 0} partidas · ${doc.wins || 0}V ${doc.losses || 0}D ${doc.draws || 0}E · racha ${streakText}`
      };
    }));
    cardPath = await generateHannyCard("duel_ranking", { totalPlayers: all.length, entries });
  } catch (err) {
    console.warn("[duelo] No pude generar la tarjeta de ranking:", err.message);
    cardPath = null;
  }
  if (cardPath) {
    const file = new AttachmentBuilder(cardPath, { name: "duel-ranking.png" });
    try {
      await interaction.editReply({ files: [file] });
    } finally {
      cleanupHannyCard(cardPath);
    }
    return;
  }
  return interaction.editReply({ embeds: [embed] });
}

async function handleEstado(interaction) {
  const db = interaction.client.db;
  if (!db) {
    return interaction.reply({ content: "La base de datos no está disponible.", flags: 64 });
  }
  await interaction.deferReply();
  const targetUser = interaction.options.getUser("miembro") || interaction.user;
  const elo = await duel.getElo(db, targetUser.id);

  const all = await duel.getRanking(db, 1000).catch(() => []);
  const rankIndex = all.findIndex(doc => String(doc.discordId) === String(targetUser.id));
  const rank = rankIndex >= 0 ? rankIndex + 1 : null;
  const totalPlayers = all.length;

  const guild = interaction.guild;
  const member = guild ? await guild.members.fetch(targetUser.id).catch(() => null) : null;
  const hannyLevel = member ? umaru.getHannyLevel(member) : 0;
  const roleName = hannyLevel > 0 ? (LEVEL_CONFIG[`btv${hannyLevel}`]?.label || "見習い") : "見習い";
  const isOwner = String(targetUser.id) === String(config.UMARU.ownerId);
  const displayName = isOwner ? "お兄ちゃん" : (member?.displayName || targetUser.globalName || targetUser.username || "Unknown");

  let active = null;
  if (targetUser.id === interaction.user.id) {
    active = await db.findOne({
      kind: duel.DUEL_MATCH_KIND,
      status: { $in: ["pending", "ready"] },
      guildId: String(interaction.guildId),
      playerIds: String(interaction.user.id),
      expiresAt: { $gt: new Date() }
    });
  }

  const theme = accentForLevel(hannyLevel);
  const streakText = elo.streak > 0 ? `+${elo.streak}` : String(elo.streak);
  const rankText = rank ? `#${rank} de ${totalPlayers}` : "Sin partidas ranked";
  const embed = new EmbedBuilder()
    .setColor(accentColorInt(hannyLevel))
    .setTitle(`⚔️ Perfil de duelo · ${roleName}`)
    .setDescription(
      `${isOwner ? "**お兄ちゃん**" : `<@${targetUser.id}>`} — ${rankText}\n` +
      `**${elo.rating}** Elo (pico ${elo.peak}) · ${elo.games} partidas · racha ${streakText}`
    );

  if (active) {
    const { missingIds } = pendingAcceptanceStatus(active);
    embed.addFields({
      name: active.status === "pending" ? "⏳ Reto pendiente" : "⚔️ Duelo en curso",
      value: `${participantsText(active)} · ${active.mode} · ${active.deck}` +
        (active.status === "pending" && missingIds.length > 0 ? `\nFaltan por aceptar: ${missingIds.map(targetFor).join(", ")}` : ""),
      inline: false
    });
  }
  embed.setFooter({ text: `BtV · Kotoba Duels · Elo base ${config.DUEL.baseRating} · K=${config.DUEL.k} (${config.DUEL.kPlacement} en colocación)` });

  let cardPath = null;
  try {
    cardPath = await generateDuelCard({
      avatarUrl: targetUser.displayAvatarURL({ extension: "png", size: 256 }),
      username: displayName,
      roleName,
      rating: Number(elo.rating) || 0,
      peak: Number(elo.peak) || Number(elo.rating) || 0,
      rank,
      totalPlayers,
      games: Number(elo.games) || 0,
      wins: Number(elo.wins) || 0,
      losses: Number(elo.losses) || 0,
      draws: Number(elo.draws) || 0,
      streak: Number(elo.streak) || 0,
      bestStreak: Number(elo.bestStreak) || 0,
      accent: theme.accent,
      accent2: theme.accent2
    });
  } catch (err) {
    console.warn("[duelo] No pude generar la tarjeta de perfil:", err.message);
    cardPath = null;
  }

  if (cardPath) {
    const file = new AttachmentBuilder(cardPath, { name: "duel-card.png" });
    const payload = { files: [file] };
    if (active) {
      const { missingIds } = pendingAcceptanceStatus(active);
      const statusLabel = active.status === "pending" ? "⏳ Reto pendiente" : "⚔️ Duelo en curso";
      payload.content = `${statusLabel}: ${participantsText(active)} · ${active.mode} · ${active.deck}` +
        (active.status === "pending" && missingIds.length > 0 ? ` · Faltan: ${missingIds.map(targetFor).join(", ")}` : "");
      payload.allowedMentions = { parse: [], users: mentionUsers(duel.playerIdsOf(active)) };
    }
    try {
      await interaction.editReply(payload);
    } finally {
      cleanupDuelCard(cardPath);
    }
    return;
  }
  return interaction.editReply({ embeds: [embed] });
}

export default {
  data: new SlashCommandBuilder()
    .setName("duelo")
    .setDescription("Duelos de Kotoba (2 a 4 jugadores) con Elo")
    .addSubcommand(sub =>
      sub
        .setName("retar")
        .setDescription("Reta a 1-3 personas a un duelo")
        .addUserOption(o =>
          o.setName("rival").setDescription("La persona a la que retas").setRequired(true)
        )
        .addUserOption(o =>
          o.setName("rival2").setDescription("Segundo rival (opcional)").setRequired(false)
        )
        .addUserOption(o =>
          o.setName("rival3").setDescription("Tercer rival (opcional)").setRequired(false)
        )
        .addStringOption(o =>
          o.setName("modo")
            .setDescription("Ranked cuenta para Elo; casual no")
            .addChoices(
              { name: "Ranked (cuenta para Elo)", value: "ranked" },
              { name: "Casual (sin Elo)", value: "casual" }
            )
        )
        .addStringOption(o =>
          o.setName("deck")
            .setDescription("Deck del quiz (por defecto btv1)")
            .addChoices(...DECK_CHOICES)
        )
        .addIntegerOption(o =>
          o.setName("preguntas")
            .setDescription("Aciertos/preguntas para ganar en casual (3-30; por defecto 20)")
            .setMinValue(3)
            .setMaxValue(30)
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName("cancelar").setDescription("Cancela tu duelo pendiente")
    )
    .addSubcommand(sub =>
      sub.setName("ranking").setDescription("Muestra el ranking de Elo")
    )
    .addSubcommand(sub =>
      sub
        .setName("estado")
        .setDescription("Muestra tu Elo y tu duelo actual")
        .addUserOption(o =>
          o.setName("miembro").setDescription("Ver el estado de otra persona").setRequired(false)
        )
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === "retar") return handleRetar(interaction);
    if (sub === "cancelar") return handleCancelar(interaction);
    if (sub === "ranking") return handleRanking(interaction);
    if (sub === "estado") return handleEstado(interaction);
  },

  async handleButton(interaction) {
    const parts = String(interaction.customId || "").split(":");
    if (parts[0] !== "duelo") return false;
    const action = parts[1];
    const matchId = parts[2];
    const db = interaction.client?.db;
    if (!db || !matchId) return false;

    if (action === "accept") {
      const match = await duel.getMatch(db, matchId);
      if (!match || match.status !== "pending" || new Date(match.expiresAt).getTime() <= Date.now()) {
        await interaction.reply({ content: "Este reto ya expiró o fue cancelado.", flags: 64 }).catch(() => {});
        return true;
      }
      const userId = String(interaction.user.id);
      const opponents = duel.opponentIdsOf(match);
      if (!opponents.includes(userId)) {
        await interaction.reply({ content: "Solo las personas retadas pueden aceptar este duelo.", flags: 64 }).catch(() => {});
        return true;
      }
      if ((match.acceptedIds || []).map(String).includes(userId)) {
        const { missingIds } = pendingAcceptanceStatus(match);
        await interaction.reply({
          content: missingIds.length > 0
            ? `Ya aceptaste este reto. Faltan: ${missingIds.map(targetFor).join(", ")}.`
            : "Ya aceptaste este reto.",
          flags: 64
        }).catch(() => {});
        return true;
      }
      const accepted = await duel.acceptMatch(db, matchId, userId);
      if (!accepted) {
        await interaction.reply({ content: "No pude aceptar el duelo; puede haber expirado.", flags: 64 }).catch(() => {});
        return true;
      }

      if (accepted.status !== "ready") {
        const { lines, missingIds } = pendingAcceptanceStatus(accepted);
        const nextRival = missingIds[0] || accepted.challengerId;
        const tone = await umaru.toneForUser(interaction.guild, nextRival, "none");
        const phrase = umaru.phraseFor({
          category: "duelChallenge",
          tone,
          userId: nextRival,
          vars: {
            target: targetFor(nextRival),
            opponent: targetFor(userId)
          }
        });
        await interaction.update({
          ...challengePayload(accepted, phrase, lines),
          allowedMentions: { parse: [], users: mentionUsers(duel.playerIdsOf(accepted)) }
        }).catch(err => console.error("[duelo] Error actualizando reto pendiente:", err));
        return true;
      }

      const tone = await umaru.toneForUser(interaction.guild, accepted.challengerId, "none");
      const phrase = umaru.phraseFor({
        category: "duelAccepted",
        tone,
        userId: accepted.challengerId,
        vars: {
          target: targetFor(accepted.challengerId),
          opponent: targetFor(userId)
        }
      });
      await interaction.update({
        ...acceptedPayload(accepted, phrase),
        allowedMentions: { parse: [], users: mentionUsers(duel.playerIdsOf(accepted)) }
      }).catch(err => console.error("[duelo] Error actualizando reto aceptado:", err));
      const quizChannel = interaction.channel || await interaction.client.channels.fetch(interaction.channelId).catch(() => null);
      const started = await nativeQuiz.startDuelQuiz({
        client: interaction.client,
        match: accepted,
        channel: quizChannel,
        guild: interaction.guild
      });
      if (!started.ok) {
        await quizChannel?.send?.({
          content: started.error === "busy"
            ? "⚠️ Ya hay un quiz activo en este canal; cancelen el anterior antes de iniciar este duelo."
            : "⚠️ No pude iniciar el quiz del duelo.",
          allowedMentions: { parse: [] }
        }).catch(() => {});
      }
      return true;
    }

    if (action === "cancel") {
      const match = await duel.getMatch(db, matchId);
      if (!match || !["pending", "ready"].includes(match.status)) {
        await interaction.reply({ content: "Este duelo ya no está activo.", flags: 64 }).catch(() => {});
        return true;
      }
      if (!duel.playerIdsOf(match).includes(String(interaction.user.id))) {
        await interaction.reply({ content: "Solo los participantes pueden cancelar este duelo.", flags: 64 }).catch(() => {});
        return true;
      }
      const cancelled = await duel.cancelMatch(db, matchId, interaction.user.id);
      if (!cancelled) {
        await interaction.reply({ content: "No pude cancelar el duelo.", flags: 64 }).catch(() => {});
        return true;
      }
      await nativeQuiz.stopByMatch(matchId, "cancelado");
      const tone = await umaru.toneForUser(interaction.guild, interaction.user.id, "none");
      const phrase = umaru.phraseFor({
        category: "duelCancelled",
        tone,
        userId: interaction.user.id,
        vars: {
          target: targetFor(interaction.user.id),
          opponent: othersText(cancelled, interaction.user.id)
        }
      });
      await interaction.update({
        ...cancelledPayload(cancelled, phrase),
        allowedMentions: { parse: [], users: mentionUsers(duel.playerIdsOf(cancelled)) }
      }).catch(err => console.error("[duelo] Error actualizando duelo cancelado:", err));
      return true;
    }
    return false;
  }
};
