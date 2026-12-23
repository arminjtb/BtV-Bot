import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import {
  SteamError,
  clampThreshold,
  getSteamConfig,
  getWishlist,
  resolveSteamAccount
} from "../../lib/steam.js";
import {
  deleteSteamLink,
  getSteamLink,
  getSteamState,
  runWishlistCheck,
  saveSteamLink,
  steamStateDocId,
  steamUserDocId
} from "../../lib/steamWishlist.js";

function formatInterval(minutes) {
  const value = Number(minutes);
  if (!Number.isFinite(value) || value <= 0) return "unas horas";
  if (value < 60) return `${Math.round(value)} min`;
  const hours = value / 60;
  const label = Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(".", ",");
  return `${label} h`;
}

function timestamp(seconds) {
  return Math.floor(new Date(seconds).getTime() / 1000);
}

async function handleLink(interaction) {
  const input = interaction.options.getString("cuenta", true);
  const config = getSteamConfig();
  const account = await resolveSteamAccount(input, { config });
  const wishlistIds = await getWishlist(account.steamId, { config });
  const db = interaction.client.db;
  if (!db) throw new Error("La base de datos no está disponible.");

  const discordId = interaction.user.id;
  const existing = await getSteamLink(db, discordId);
  if (existing && existing.steamId !== account.steamId) {
    await db.deleteOne({ _id: steamStateDocId(discordId) });
  }

  const threshold = clampThreshold(existing?.threshold ?? config.defaultThreshold, config.defaultThreshold);
  await saveSteamLink(db, discordId, {
    steamId: account.steamId,
    steamName: account.personaName,
    avatar: account.avatar,
    profileUrl: account.profileUrl,
    privacyState: account.privacyState,
    threshold,
    wishlistCount: wishlistIds.length,
    lastError: null
  });

  const hasWishlist = wishlistIds.length > 0;
  const embed = new EmbedBuilder()
    .setColor(hasWishlist ? 0x57F287 : 0xFEE75C)
    .setTitle("Cuenta de Steam vinculada")
    .setAuthor({
      name: account.personaName,
      iconURL: account.avatar || undefined,
      url: account.profileUrl
    })
    .addFields(
      { name: "SteamID64", value: `\`${account.steamId}\``, inline: true },
      { name: "Umbral de aviso", value: `≥ ${threshold}%`, inline: true },
      { name: "Wishlist", value: `${wishlistIds.length} juego(s)`, inline: true }
    )
    .setDescription(
      hasWishlist
        ? `Reviso tu wishlist aproximadamente cada **${formatInterval(config.pollMinutes)}** y te aviso por DM cuando haya descuentos que alcancen tu umbral.\nPuedes cambiar el umbral con \`/steam umbral\` o revisar ahora con \`/steam probar\`.`
        : `⚠️ Steam devolvió **0 juegos**. Puede que tu wishlist esté vacía o sea privada.\nSi tienes juegos ahí, pon tu wishlist pública en la privacidad del perfil de Steam y usa \`/steam probar\`.\nAun así guardé el vínculo; reviso tu wishlist cada **${formatInterval(config.pollMinutes)}**.`
    );

  return interaction.editReply({ embeds: [embed] });
}

async function handleThreshold(interaction) {
  const percentage = clampThreshold(interaction.options.getInteger("porcentaje", true), getSteamConfig().defaultThreshold);
  const db = interaction.client.db;
  const discordId = interaction.user.id;
  const link = await getSteamLink(db, discordId);

  if (!link) {
    return interaction.editReply({ content: "Primero vincula tu cuenta con `/steam vincular`." });
  }

  const before = clampThreshold(link.threshold, getSteamConfig().defaultThreshold);
  await db.updateOne(
    { _id: steamUserDocId(discordId) },
    { $set: { threshold: percentage, updatedAt: new Date() } }
  );

  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle("Umbral de descuento actualizado")
    .setDescription(
      `${before === percentage ? "El umbral sigue en" : "Cambiado de"} **≥ ${before}%** ${before === percentage ? "" : `→ **≥ ${percentage}%**`}\n` +
      (percentage === 0
        ? "Con 0% se avisa cualquier descuento mayor que 0%."
        : "Solo se avisarán juegos con un descuento de ese porcentaje o mayor.") +
      "\n\nSe aplicará en la próxima revisión. Usa `/steam probar` si quieres revisar ahora."
    );

  return interaction.editReply({ embeds: [embed] });
}

async function handleStatus(interaction) {
  const db = interaction.client.db;
  const discordId = interaction.user.id;
  const config = getSteamConfig();
  const link = await getSteamLink(db, discordId);

  if (!link) {
    return interaction.editReply({ content: "No tienes una cuenta de Steam vinculada. Usa `/steam vincular`." });
  }

  const state = await getSteamState(db, discordId);
  const items = state?.items || {};
  const threshold = clampThreshold(link.threshold ?? config.defaultThreshold, config.defaultThreshold);
  const tracked = Object.keys(items).length;
  const activeNotified = Object.values(items).filter(item => {
    const discount = Number(item?.lastDiscount) || 0;
    return discount > 0 && discount >= threshold && item?.notifiedDiscount !== null && item?.notifiedDiscount !== undefined;
  }).length;

  const embed = new EmbedBuilder()
    .setColor(link.lastError ? 0xF59E0B : 0x57F287)
    .setTitle("Tu wishlist de Steam")
    .setAuthor({
      name: link.steamName || `Steam ${link.steamId}`,
      iconURL: link.avatar || undefined,
      url: link.profileUrl || `https://steamcommunity.com/profiles/${link.steamId}/`
    })
    .addFields(
      { name: "SteamID64", value: `\`${link.steamId}\``, inline: true },
      { name: "Umbral de aviso", value: `≥ ${threshold}%`, inline: true },
      { name: "Wishlist", value: `${link.wishlistCount ?? tracked} juego(s)`, inline: true },
      {
        name: "Última revisión",
        value: link.lastCheckedAt ? `<t:${timestamp(link.lastCheckedAt)}:R>` : "Nunca",
        inline: true
      },
      {
        name: "Avisos activos",
        value: `${activeNotified} juego(s) en descuento ya avisados`,
        inline: true
      }
    )
    .setFooter({ text: "Revisa ahora con /steam probar · cámbialo con /steam umbral" });

  if (link.lastError) {
    embed.addFields({ name: "Último problema", value: String(link.lastError).slice(0, 1024), inline: false });
  }

  return interaction.editReply({ embeds: [embed] });
}

async function handleTest(interaction) {
  const db = interaction.client.db;
  const discordId = interaction.user.id;
  const config = getSteamConfig();
  const link = await getSteamLink(db, discordId);

  if (!link) {
    return interaction.editReply({ content: "No tienes una cuenta de Steam vinculada. Usa `/steam vincular`." });
  }

  const threshold = clampThreshold(link.threshold ?? config.defaultThreshold, config.defaultThreshold);
  const result = await runWishlistCheck(interaction.client, link, { forceNotify: true, config });

  if (!result.ok) {
    return interaction.editReply({ content: `❌ ${result.error}` });
  }

  if (result.deals.length === 0) {
    return interaction.editReply({
      content: `Revisé tu wishlist (${result.wishlistCount} juego(s)), pero ahora mismo no hay descuentos de ≥ ${threshold}%.`
    });
  }

  return interaction.editReply({
    content: `✅ Te envié un DM con ${result.deals.length} descuento(s) de tu wishlist (umbral ≥ ${threshold}%).`
  });
}

async function handleUnlink(interaction) {
  const db = interaction.client.db;
  const discordId = interaction.user.id;
  const link = await getSteamLink(db, discordId);

  if (!link) {
    return interaction.editReply({ content: "No tienes una cuenta de Steam vinculada." });
  }

  await deleteSteamLink(db, discordId);
  const label = link.steamName ? ` (${link.steamName})` : "";
  return interaction.editReply({ content: `✅ Desvinculé tu cuenta de Steam${label} y borré tu estado de descuentos.` });
}

export default {
  data: new SlashCommandBuilder()
    .setName("steam")
    .setDescription("Vincula tu wishlist de Steam y recibe avisos de descuentos por DM")
    .addSubcommand(sub =>
      sub.setName("vincular")
        .setDescription("Vincula tu cuenta pública de Steam")
        .addStringOption(o =>
          o.setName("cuenta")
            .setDescription("SteamID64, URL de perfil de Steam o vanity")
            .setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("umbral")
        .setDescription("Porcentaje mínimo de descuento para recibir avisos")
        .addIntegerOption(o =>
          o.setName("porcentaje")
            .setDescription("Descuento mínimo del 0 al 100")
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(100)
        )
    )
    .addSubcommand(sub =>
      sub.setName("estado")
        .setDescription("Muestra tu vínculo de Steam y la última revisión")
    )
    .addSubcommand(sub =>
      sub.setName("probar")
        .setDescription("Revisa tu wishlist ahora y manda los descuentos por DM")
    )
    .addSubcommand(sub =>
      sub.setName("desvincular")
        .setDescription("Elimina tu cuenta de Steam y tus avisos guardados")
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: 64 });
    const subcommand = interaction.options.getSubcommand();

    try {
      if (subcommand === "vincular") return await handleLink(interaction);
      if (subcommand === "umbral") return await handleThreshold(interaction);
      if (subcommand === "estado") return await handleStatus(interaction);
      if (subcommand === "probar") return await handleTest(interaction);
      if (subcommand === "desvincular") return await handleUnlink(interaction);
      return interaction.editReply({ content: "Subcomando no reconocido." });
    } catch (err) {
      const message = err instanceof SteamError
        ? err.message
        : "Ocurrió un error inesperado con Steam. Inténtalo de nuevo.";
      if (!(err instanceof SteamError)) console.error("[steam] Error en comando:", err);
      await interaction.editReply({ content: `❌ ${message}` }).catch(() => {});
    }
  }
};
