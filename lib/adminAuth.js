import { PermissionFlagsBits } from "discord.js";

export function isBotAdmin(interaction) {
  if (!interaction?.user?.id) return false;

  const ownerId = process.env.OWNER_ID;
  if (ownerId && interaction.user.id === ownerId) return true;

  return Boolean(
    interaction.inGuild?.() &&
    interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)
  );
}

export default { isBotAdmin };
