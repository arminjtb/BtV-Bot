import { Events } from "discord.js";
import config from "../lib/config.js";

const RULE_2_TERMS = [
  "hornet",
  "little",
  "princess",
  "panties",
  "demon lord",
  "rey demonio"
];

export function countLetters(text) {
  return [...text.matchAll(/\p{L}/gu)].length;
}

export function getRedHannyRoleId() {
  const envId = String(process.env.RED_HANNY_ROLE_ID || "").trim();
  if (/^\d{15,25}$/.test(envId)) return envId;
  const fallback = String(config.ROLES?.redHanny || "").trim();
  return /^\d{15,25}$/.test(fallback) ? fallback : null;
}

export async function hasRedHannyRole(message) {
  const roleId = getRedHannyRoleId();
  if (!roleId || !message) return false;

  let member = message.member || null;
  if (!member && message.guild && message.author?.id) {
    try {
      member = await message.guild.members.fetch(message.author.id);
    } catch {
      member = null;
    }
  }
  if (!member) return false;

  const roles = member.roles;
  if (!roles) return false;
  if (roles.cache?.has?.(roleId)) return true;
  if (Array.isArray(roles)) return roles.some(role => (typeof role === "string" ? role : role?.id) === roleId);
  if (typeof roles.some === "function") return roles.some(role => role?.id === roleId);
  return false;
}

function hasWord(text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`\\b${escaped}\\b`, "iu");
  return regex.test(text);
}

export default {
  name: Events.MessageCreate,

  async execute(message) {
    if (message.author.bot) return;
    const channelId = String(message.channel?.id || "");
    if (channelId && config.CHANNELS.quizTargets.map(String).includes(channelId)) return;

    const content = message.content.trim();
    const contentLower = content.toLowerCase();

    if (countLetters(content) === 8) {
      if (await hasRedHannyRole(message)) return;
      await message.reply("comeme mi biscocho");
      return;
    }

    const hasRule2Term = RULE_2_TERMS.some(term =>
      contentLower.includes(term)
    );

    const hasQueAndAnio =
      hasWord(contentLower, "que") &&
      (hasWord(contentLower, "año") || hasWord(contentLower, "ano"));

    if (hasRule2Term || hasQueAndAnio) {
      await message.reply("リトルプリンセス.");
      return;
    }

    if (hasWord(contentLower, "divulgación") || hasWord(contentLower, "divulgacion")) {
      await message.reply("delfos");
      return;
    }

    if (contentLower.includes("gi0998")) {
      await message.reply("RANCE WAS BORN.");
    }
  }
};
