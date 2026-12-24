import { SlashCommandBuilder } from "discord.js";
import config from "../../lib/config.js";
import quizPromise from "../../lib/quizPromise.js";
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
    .setName("quiz")
    .setDescription("Presenta el quiz nativo de Hanny (o cancela el que tengas en curso)")
    .addSubcommand(sub =>
      sub
        .setName("iniciar")
        .setDescription("Inicia un quiz individual en este canal")
        .addStringOption(opt =>
          opt
            .setName("nivel")
            .setDescription("Nivel del quiz (por defecto btv1)")
            .addChoices(...DECK_CHOICES)
            .setRequired(false)
        )
        .addIntegerOption(opt =>
          opt
            .setName("preguntas")
            .setDescription("Aciertos del quiz libre (1-50; si usas argumentos no cuenta para el rol)")
            .setMinValue(1)
            .setMaxValue(50)
            .setRequired(false)
        )
        .addIntegerOption(opt =>
          opt
            .setName("fallos")
            .setDescription("Fallos permitidos en quiz libre (0 = sin límite; no cuenta para el rol)")
            .setMinValue(0)
            .setMaxValue(50)
            .setRequired(false)
        )
        .addIntegerOption(opt =>
          opt
            .setName("tiempo")
            .setDescription("Segundos por pregunta en quiz libre (2-30; no cuenta para el rol)")
            .setMinValue(2)
            .setMaxValue(30)
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName("cancelar").setDescription("Cancela tu quiz individual en curso")
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand(true);
    const userId = String(interaction.user.id);

    if (sub === "cancelar") {
      const stopped = await nativeQuiz.stopSoloByUser(userId, "cancelado");
      return interaction.reply(ephemeral(stopped ? "🛑 Quiz cancelado." : "No tienes un quiz activo en este momento."));
    }

    if (!interaction.guild) return interaction.reply(ephemeral("El quiz solo funciona dentro del servidor."));
    const channelId = String(interaction.channelId || "");
    const quizTargets = config.CHANNELS.quizTargets.map(String);
    const inThread = Boolean(interaction.channel?.isThread?.() && quizTargets.includes(String(interaction.channel.parentId || "")));
    if (!quizTargets.includes(channelId) && !inThread) {
      return interaction.reply(ephemeral(`Haz el quiz en el canal de quizzes: <#${config.CHANNELS.quizEntry}> (o en un hilo suyo).`));
    }
    const deck = interaction.options.getString("nivel") || "btv1";
    const levelCfg = getLevelConfig(deck);
    if (!levelCfg) return interaction.reply(ephemeral("Nivel inválido."));

    const preguntasOpt = interaction.options.getInteger("preguntas");
    const fallosOpt = interaction.options.getInteger("fallos");
    const tiempoOpt = interaction.options.getInteger("tiempo");
    const isCustom = preguntasOpt != null || fallosOpt != null || tiempoOpt != null;
    const custom = isCustom
      ? {
          questions: preguntasOpt ?? 10,
          maxMissed: fallosOpt != null && fallosOpt > 0 ? fallosOpt : null,
          timeMs: (tiempoOpt ?? 8) * 1000
        }
      : null;

    await interaction.deferReply({ flags: 64 });
    const member = await interaction.guild.members.fetch(userId).catch(() => null);
    if (!member) return interaction.editReply({ content: "No pude encontrarte en el servidor." });

    if (!isCustom) {
      const pending = interaction.client?.db
        ? await quizPromise.isPending(interaction.client.db, userId).catch(() => null)
        : null;
      if (!pending && member.roles.cache?.has(levelCfg.roleId)) {
        return interaction.editReply({ content: `Ya tienes el rol **${levelCfg.label}**. No necesitas repetir este quiz.` });
      }
    }
    if (nativeQuiz.getSession(channelId)) {
      return interaction.editReply({ content: "Ya hay un quiz activo en este canal. Espera a que termine o cancélalo primero." });
    }

    const quizChannel = interaction.channel || await interaction.client.channels.fetch(channelId).catch(() => null);
    const started = await nativeQuiz.startSoloQuiz({
      client: interaction.client,
      userId,
      deckShortName: deck,
      guild: interaction.guild,
      channel: quizChannel,
      custom
    });
    if (!started.ok) {
      const msg = started.error === "busy"
        ? "Ya hay un quiz activo en este canal."
        : started.error === "deck-data"
          ? "No encontré las preguntas de ese nivel."
          : "No pude iniciar el quiz.";
      return interaction.editReply({ content: msg });
    }
    if (isCustom) {
      const misses = started.maxMissed ? `${started.maxMissed}` : "sin límite";
      return interaction.editReply({
        content: `🧪 **Quiz libre ${deck.toUpperCase()} iniciado (no cuenta para rol ni promesa).** ${started.target} aciertos · ${Math.round(started.timeLimitMs / 1000)}s por pregunta · fallos: ${misses}. Responde escribiendo la lectura (hiragana, katakana o romaji).`
      });
    }
    return interaction.editReply({
      content: `📚 **Quiz ${deck.toUpperCase()} iniciado.** Responde escribiendo la lectura en este canal (hiragana, katakana o romaji).`
    });
  }
};
