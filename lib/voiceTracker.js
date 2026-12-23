// Seguimiento de tiempo en llamadas de voz para los logros de VC.
// Mantiene el tiempo en memoria y lo vuelca a Mongo cada 60s o al salir de la llamada.
import achievements from "./achievements.js";
import { announceUnlocked } from "./achievementAnnounce.js";

const active = new Map(); // "guildId:userId" -> { guildId, userId, startedAt }
let timer = null;
let trackedClient = null;
export const VOICE_FLUSH_MS = 60000;

function entryKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

export function isCountableVoiceState(state) {
  if (!state) return false;
  if (state.member?.user?.bot) return false;
  const channelId = state.channelId ? String(state.channelId) : null;
  if (!channelId) return false;
  const afkId = state.guild?.afkChannelId ? String(state.guild.afkChannelId) : null;
  if (afkId && channelId === afkId) return false;
  return true;
}

async function awardVoice(client, guild, guildId, userId, seconds) {
  if (!client?.db || seconds < 1) return;
  try {
    const unlocked = await achievements.recordVoiceSeconds(client.db, userId, seconds);
    if (unlocked.length > 0) {
      await announceUnlocked({ client, guild: guild || client.guilds?.cache?.get?.(guildId) || null, userId, unlocked });
    }
  } catch (err) {
    console.error("[logros] Error registrando tiempo en VC:", err?.message || err);
  }
}

export async function flushVoiceTracker({ now = Date.now() } = {}) {
  if (!trackedClient) return;
  const entries = [...active.values()];
  for (const entry of entries) {
    const elapsed = Math.trunc((now - entry.startedAt) / 1000);
    if (elapsed < 60) continue;
    entry.startedAt = now;
    await awardVoice(trackedClient, null, entry.guildId, entry.userId, elapsed);
  }
}

export function resetVoiceTracker() {
  active.clear();
  if (timer) clearInterval(timer);
  timer = null;
  trackedClient = null;
}

export function startVoiceTracker(client) {
  trackedClient = client;
  if (!timer) {
    timer = setInterval(() => {
      flushVoiceTracker().catch(err => console.error("[logros] flush VC:", err?.message || err));
    }, VOICE_FLUSH_MS);
    if (typeof timer.unref === "function") timer.unref();
  }
  // Si el bot arranca con gente ya en llamada, empezamos a contar desde ahora.
  const now = Date.now();
  for (const guild of client.guilds?.cache?.values?.() || []) {
    for (const state of guild.voiceStates?.cache?.values?.() || []) {
      if (!isCountableVoiceState(state)) continue;
      const userId = String(state.id || state.member?.id || "");
      if (!userId) continue;
      const key = entryKey(String(guild.id), userId);
      if (!active.has(key)) active.set(key, { guildId: String(guild.id), userId, startedAt: now });
    }
  }
}

export async function handleVoiceStateUpdate(client, oldState, newState) {
  if (!client?.db) return;
  const guild = newState?.guild || oldState?.guild || null;
  const member = newState?.member || oldState?.member || null;
  const userId = String(member?.id || newState?.id || oldState?.id || "");
  if (!userId || member?.user?.bot) return;
  const guildId = String(guild?.id || "");
  if (!guildId) return;

  const key = entryKey(guildId, userId);
  const was = isCountableVoiceState(oldState);
  const now = isCountableVoiceState(newState);
  const currentTime = Date.now();

  if (was && !now) {
    const entry = active.get(key);
    active.delete(key);
    if (entry) {
      const seconds = Math.trunc((currentTime - entry.startedAt) / 1000);
      await awardVoice(client, guild, guildId, userId, seconds);
    }
    return;
  }
  if (!was && now) {
    active.set(key, { guildId, userId, startedAt: currentTime });
    return;
  }
  if (was && now && String(oldState.channelId) !== String(newState.channelId)) {
    // Cambio de canal: seguimos contando sin cortar el tiempo.
    if (!active.has(key)) active.set(key, { guildId, userId, startedAt: currentTime });
  }
}

export default {
  VOICE_FLUSH_MS,
  isCountableVoiceState,
  flushVoiceTracker,
  resetVoiceTracker,
  startVoiceTracker,
  handleVoiceStateUpdate
};
