// Registra el tiempo en llamadas de voz para los logros de VC.
import { handleVoiceStateUpdate } from "../lib/voiceTracker.js";

export default {
  name: "voiceStateUpdate",
  async execute(oldState, newState, client) {
    try {
      await handleVoiceStateUpdate(client, oldState, newState);
    } catch (err) {
      console.error("[logros] voiceStateUpdate:", err?.message || err);
    }
  }
};
