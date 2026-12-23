import { SlashCommandBuilder } from "discord.js";
import config from "../../lib/config.js";
import umaru from "../../lib/umaru.js";
import quizPromise from "../../lib/quizPromise.js";
import nativeQuiz from "../../lib/nativeQuiz.js";
import { getLevelConfig } from "../../lib/quizLevels.js";

function ephemeral(content) {
  return { content, flags: 64 };
}

// Devuelve el siguiente deck que le toca al miembro según su rol Hanny actual.
// Si tiene una promesa del quiz pendiente, le toca btv1 (aunque ya tenga el rol de acceso ハニー).
export function nextDeckForMember(member, pendingPromise = false) {
  if (pendingPromise) return "btv1";
  const currentLevel = umaru.getHannyLevel(member);
  if (currentLevel >= 9) return null;
  return `btv${currentLevel + 1}`;
}

export default {
  data: new SlashCommandBuilder()
    .setName("next")
    .setDescription("Tu siguiente paso en el club")
    .addSubcommand(sub =>
      sub
        .setName("quiz")
        .setDescription("Inicia automáticamente el quiz que te toca según tu nivel Hanny")
    ),

  async execute(interaction) {
    if (!interaction.guild) return interaction.reply(ephemeral("Este comando solo funciona dentro del servidor."));
    const channelId = String(interaction.channelId || "");
    const quizTargets = config.CHANNELS.quizTargets.map(String);
    const inThread = Boolean(interaction.channel?.isThread?.() && quizTargets.includes(String(interaction.channel.parentId || "")));
    if (!quizTargets.includes(channelId) && !inThread) {
      return interaction.reply(ephemeral(`Usa \`/next quiz\` en el canal de quizzes: <#${config.CHANNELS.quizEntry}> (o en un hilo suyo).`));
    }

    const userId = String(interaction.user.id);
    await interaction.deferReply({ flags: 64 });
    const member = await interaction.guild.members.fetch(userId).catch(() => null);
    if (!member) return interaction.editReply({ content: "No pude encontrarte en el servidor." });

    const pending = interaction.client?.db
      ? await quizPromise.isPending(interaction.client.db, userId).catch(() => null)
      : null;
    const deck = nextDeckForMember(member, Boolean(pending));
    if (!deck) {
      return interaction.editReply({ content: "Ya tienes el nivel máximo (**ハニーキング**). ¡No te queda quiz por presentar! 👑" });
    }
    const levelCfg = getLevelConfig(deck);
    if (!levelCfg) return interaction.editReply({ content: "No pude determinar tu siguiente quiz." });

    if (nativeQuiz.getSession(channelId)) {
      return interaction.editReply({ content: "Ya hay un quiz activo en este canal. Espera a que termine o cancélalo primero." });
    }

    const started = await nativeQuiz.startSoloQuiz({
      client: interaction.client,
      userId,
      deckShortName: deck,
      guild: interaction.guild,
      channel: interaction.channel
    });
    if (!started.ok) {
      const msg = started.error === "busy"
        ? "Ya hay un quiz activo en este canal."
        : started.error === "deck-data"
          ? "No encontré las preguntas de ese nivel."
          : "No pude iniciar el quiz.";
      return interaction.editReply({ content: msg });
    }

    const extra = pending ? " (tienes una promesa pendiente, así que te toca el quiz de entrada)" : "";
    return interaction.editReply({
      content: `🎯 Te toca **${deck.toUpperCase()} · ${levelCfg.label}**${extra}. ¡Quiz iniciado en este canal! Responde escribiendo la lectura (hiragana, katakana o romaji).`
    });
  }
};
