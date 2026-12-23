import { SlashCommandBuilder } from "discord.js";
import config from "../../lib/config.js";
import nativeQuiz from "../../lib/nativeQuiz.js";
import { LEVEL_CONFIG, getLevelConfig } from "../../lib/quizLevels.js";

const DECK_CHOICES = Object.entries(LEVEL_CONFIG).map(([value, cfg]) => ({
  name: `btv${cfg.level} · ${cfg.label}`,
  value
}));

function ephemeral(content) {
  return { content, flags: 64 };
}

export default {
  data: new SlashCommandBuilder()
    .setName("practicar")
    .setDescription("Modo práctica: entrena con cualquier deck sin gastar intentos ni afectar Elo/roles")
    .addStringOption(opt =>
      opt
        .setName("nivel")
        .setDescription("Deck para practicar (por defecto btv1)")
        .addChoices(...DECK_CHOICES)
        .setRequired(false)
    )
    .addIntegerOption(opt =>
      opt
        .setName("preguntas")
        .setDescription("Cuántos aciertos completar (1-50, por defecto 10)")
        .setMinValue(1)
        .setMaxValue(50)
        .setRequired(false)
    )
    .addBooleanOption(opt =>
      opt
        .setName("cancelar")
        .setDescription("Cancela tu práctica activa")
        .setRequired(false)
    ),

  async execute(interaction) {
    const userId = String(interaction.user.id);
    if (interaction.options.getBoolean("cancelar")) {
      const stopped = await nativeQuiz.stopPracticeByUser(userId, "cancelada");
      return interaction.reply(ephemeral(stopped ? "🛑 Práctica cancelada." : "No tienes una práctica activa en este momento."));
    }

    if (!interaction.guild) return interaction.reply(ephemeral("El modo práctica solo funciona dentro del servidor."));
    const channelId = String(interaction.channelId || "");
    const quizTargets = config.CHANNELS.quizTargets.map(String);
    const inThread = Boolean(interaction.channel?.isThread?.() && quizTargets.includes(String(interaction.channel.parentId || "")));
    if (!quizTargets.includes(channelId) && !inThread) {
      return interaction.reply(ephemeral(`Practica en el canal de quizzes: <#${config.CHANNELS.quizEntry}> (o en un hilo suyo).`));
    }

    const deck = interaction.options.getString("nivel") || "btv1";
    const levelCfg = getLevelConfig(deck);
    if (!levelCfg) return interaction.reply(ephemeral("Nivel inválido."));
    const questions = interaction.options.getInteger("preguntas") || 10;

    await interaction.deferReply({ flags: 64 });
    if (nativeQuiz.getSession(channelId)) {
      return interaction.editReply({ content: "Ya hay un quiz activo en este canal. Espera a que termine o cancélalo primero." });
    }

    const quizChannel = interaction.channel || await interaction.client.channels.fetch(channelId).catch(() => null);
    const started = await nativeQuiz.startPracticeQuiz({
      client: interaction.client,
      userId,
      deckShortName: deck,
      guild: interaction.guild,
      channel: quizChannel,
      questions
    });
    if (!started.ok) {
      const msg = started.error === "busy"
        ? "Ya hay un quiz activo en este canal."
        : started.error === "deck-data"
          ? "No encontré las preguntas de ese nivel."
          : "No pude iniciar la práctica.";
      return interaction.editReply({ content: msg });
    }
    return interaction.editReply({
      content: `🎯 **Práctica ${deck.toUpperCase()} · ${levelCfg.label}** iniciada: **${started.target} aciertos**. Sin roles ni Elo; responde escribiendo la lectura (hiragana, katakana o romaji).`
    });
  }
};
