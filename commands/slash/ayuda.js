import { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import config from "../../lib/config.js";

const SECTIONS = {
  main: { label: "Guía de Umaru", emoji: "🌸", color: 0xC99A2E },
  roles: { label: "Roles y quizzes", emoji: "🎌", color: 0xC99A2E },
  duelos: { label: "Duelos", emoji: "⚔️", color: 0xB8862B },
  inmersion: { label: "Inmersión", emoji: "📚", color: 0x4A82A6 },
  social: { label: "Social", emoji: "🎂", color: 0x8E3B46 },
  comandos: { label: "Comandos", emoji: "🛠️", color: 0x5E9B6E }
};

function sectionEmbed(section) {
  const meta = SECTIONS[section] || SECTIONS.main;
  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setTitle(`${meta.emoji} ${meta.label} · Ayuda`)
    .setFooter({ text: "Usa los botones para navegar · BtV" });

  if (section === "roles") {
    embed.setDescription(
      "Sube de nivel presentando **quizzes de Hanny** en el canal de quizzes (o en un hilo).\n" +
      "Cada nivel desbloquea un rol:\n" +
      "`ハニー → グリーンハニー → ブルーハニー → レッドハニー → ブラックハニー → 凶悪ハニー → スーパーハニー → ゴールデンハニー → ハニーキング`\n\n" +
      "**Comandos**\n" +
      "• `/next quiz` → inicia automáticamente el quiz que te toca.\n" +
      "• `/quiz iniciar nivel:btvN` → presenta un nivel concreto (cuenta para rol).\n" +
      "• `/quiz iniciar nivel:btvN preguntas:10 fallos:3 tiempo:5` → quiz libre con configuración propia; **no cuenta para rol**.\n" +
      "• `/quiz cancelar` → cancela tu quiz individual.\n" +
      "• `/practicar nivel:btvN preguntas:10` → entrena sin dar roles ni afectar Elo.\n\n" +
      "**Reglas del quiz individual**\n" +
      "• **50 aciertos** para aprobar · **8s** por pregunta.\n" +
      "• Responde en **hiragana, katakana o romaji**; puedes fallar e intentar de nuevo dentro del tiempo.\n" +
      "• Límite de fallos: btv1 → 5, btv2–btv6 → 10, btv7–btv9 → 5.\n" +
      "• Tras cada ronda se muestra la respuesta correcta y su significado.\n\n" +
      "Si pospones el quiz de entrada recibes acceso provisional y el rol `FE@ SIN QUIZ`; al aprobar `btv1` se quitan."
    );
  } else if (section === "duelos") {
    embed.setDescription(
      "**Cómo retar**\n" +
      "• `/duelo retar rival:@persona [rival2] [rival3] modo:ranked|casual deck:btvN`\n" +
      "• Todos los retados deben pulsar **Aceptar duelo**.\n\n" +
      "**Reglas**\n" +
      "• **2 a 4 jugadores**; máximo 20 puntos para ganar en ranked.\n" +
      "• En **casual** puedes elegir `preguntas:3-30` (por defecto 20) y no afecta al Elo.\n" +
      "• **8s** por pregunta; al primer acierto hay **2s de gracia** para que los demás también sumen.\n" +
      "• Puedes fallar y reintentar mientras una respuesta sea correcta.\n" +
      "• Si nadie acierta en 8s, nadie suma.\n" +
      "• Si hay empate en la cima: **muerte súbita** (el tiempo baja 1s por ronda hasta 3s; fallar elimina).\n" +
      "• Tras cada ronda se revela la respuesta correcta y su significado.\n\n" +
      "**Otros comandos**\n" +
      "• `/duelo estado [miembro]`, `/duelo ranking`, `/duelo cancelar`.\n" +
      "• `/comparar miembro rival` → tarjeta cara a cara: marcador de enfrentamientos, Elo, récords y últimos duelos.\n" +
      "• `/duelo cancelar` o el botón Cancelar detiene el quiz en curso y anula el duelo.\n" +
      "• Al terminar un duelo se envía una tarjeta por participante ordenadas por puesto (con Elo y puesto en ranked)."
    );
  } else if (section === "inmersion") {
    embed.setDescription(
      "**Tu inmersión en NihongoTracker**\n" +
      "• `/link` → vincula tu cuenta con tu API Key.\n" +
      "• `/log` → registra lo que consumiste (anime, manga, VN, lectura…).\n" +
      "• `/ranking` → ranking del club.\n" +
      "• `/inmersion-activa` → quién está inmerso en qué ahora mismo.\n" +
      "• `/readathon` → información y progreso del readathon.\n" +
      "• `/media` → busca contenido para registrar.\n" +
      "• `/calendario` y `/voting` → estrenos y votaciones del club.\n" +
      "• `/bookmarks` → guarda mensajes con la reacción 🔖 y recíbelos por DM.\n" +
      "• `/koreader` → token para el plugin de KOReader.\n" +
      "• `/personajes-obra`, `/mis-personajes`, `/obras-disponibles`, `/obras-del-reto` → colección y retos de personajes."
    );
  } else if (section === "social") {
    embed.setDescription(
      "**Umaru y el club**\n" +
      "• `/perfil [miembro]` → tarjeta Hanny con nivel, siguiente rol, Elo, récord de duelos, cumpleaños y antigüedad.\n" +
      "• `/logros [miembro]` → tus medallas Hanny (bronce/plata/oro) y el progreso de cada categoría.\n" +
      "• `/cumpleanos poner|ver|borrar|no-me-interesa` → registra tu cumpleaños para que Umaru te felicite; `no-me-interesa` desactiva los recordatorios.\n" +
      "• `/hora poner|ver|borrar` → guárdale tu hora local actual para que sepa cuándo es tarde para ti.\n" +
      "• `/recordatorio crear que:... cuando:...` → te avisa con una mención y un embed (acepta `30m`, `3h`, `1d`, `25/12/26`, `2026-12-31 18:30`, `mañana 9:00`…); `lista` y `cancelar` para gestionarlos.\n" +
      "• `/fallos ranking|mias|de|borrar` → palabras que fallas en quizzes y duelos: ranking anónimo del servidor, tu lista (con botón para exportar `.txt` y `.tsv`), la de otro miembro y borrar tu historial.\n" +
      "• `/steam vincular|umbral|estado|probar|desvincular` → wishlist con avisos por DM cuando hay descuentos.\n" +
      "• `/updates` → novedades del servidor (solo admin/owner).\n" +
      "• `/eventos` → activa o pausa logs/personajes (admin).\n" +
      "• `/suspender miembro [motivo] [time]` → quita los roles Hanny y obliga a repetir el quiz; con `time` (ej. `1d`, `1w`) vuelve solo al cumplirse (admin).\n\n" +
      "Umaru también reacciona a menciones, logros, regresos, festivos y días especiales, siempre según tu rol Hanny."
    );
  } else if (section === "comandos") {
    embed.setDescription(
      "**Inmersión**\n" +
      "`/link` · `/log` · `/borrar-log` · `/ranking` · `/media` · `/inmersion-activa` · `/readathon` · `/calendario` · `/voting` · `/koreader` · `/bookmarks`\n\n" +
      "**Quizzes y duelos**\n" +
      "`/quiz` · `/next` · `/practicar` · `/duelo` · `/comparar` · `/perfil` · `/logros` · `/recordatorio` · `/fallos`\n\n" +
      "**Social**\n" +
      "`/cumpleanos` · `/hora` · `/steam` · `/updates`\n\n" +
      "**Personajes y eventos**\n" +
      "`/personajes-obra` · `/mis-personajes` · `/personaje` · `/obras-disponibles` · `/obras-del-reto` · `/eventos` · `/anilist` · `/importexpressions` · `/reto-prueba` · `/sync-inmersion`\n\n" +
      "**Administración**\n" +
      "`/suspender` · `/nt-api`"
    );
  } else {
    embed.setDescription(
      "¡Hola! Soy Umaru, tu guía en **BtV**, la comunidad de inmersión en japonés. 🌸\n\n" +
      "Elige una sección con los botones de abajo:\n" +
      "🎌 **Roles y quizzes** — cómo subir de nivel Hanny.\n" +
      "⚔️ **Duelos** — retos, Elo, reglas y tarjetas.\n" +
      "📚 **Inmersión** — registra y consulta tu estudio.\n" +
      "🎂 **Social** — perfil, cumpleaños, hora, Steam y más.\n" +
      "🛠️ **Comandos** — lista completa."
    );
  }
  return embed;
}

function navRow(section, userId) {
  if (section === "main") {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ayuda:roles:${userId}`).setLabel("Roles y quizzes").setEmoji("🎌").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ayuda:duelos:${userId}`).setLabel("Duelos").setEmoji("⚔️").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ayuda:inmersion:${userId}`).setLabel("Inmersión").setEmoji("📚").setStyle(ButtonStyle.Primary)
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ayuda:social:${userId}`).setLabel("Social").setEmoji("🎂").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ayuda:comandos:${userId}`).setLabel("Comandos").setEmoji("🛠️").setStyle(ButtonStyle.Secondary)
      )
    ];
  }
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ayuda:main:${userId}`).setLabel("Volver al inicio").setEmoji("🏠").setStyle(ButtonStyle.Secondary)
    )
  ];
}

export function buildHelpPayload(section, userId) {
  const safe = SECTIONS[section] ? section : "main";
  return {
    embeds: [sectionEmbed(safe === "main" ? "main" : safe)],
    components: navRow(safe, userId)
  };
}

export default {
  data: new SlashCommandBuilder()
    .setName("ayuda")
    .setDescription("Guía interactiva de BtV: roles, quizzes, duelos, inmersión y comandos"),

  async execute(interaction) {
    const userId = String(interaction.user.id);
    const payload = buildHelpPayload("main", userId);
    return interaction.reply({ ...payload, flags: 64 });
  },

  async handleButton(interaction) {
    const parts = String(interaction.customId || "").split(":");
    if (parts[0] !== "ayuda") return false;
    const section = parts[1] || "main";
    const ownerId = parts[2];
    if (ownerId && String(interaction.user.id) !== String(ownerId)) {
      await interaction.reply({ content: "Este menú de ayuda no es para ti. Usa `/ayuda` para abrir el tuyo.", flags: 64 }).catch(() => {});
      return true;
    }
    const payload = buildHelpPayload(section, ownerId || interaction.user.id);
    await interaction.update(payload).catch(() => {});
    return true;
  }
};
