import { startVoiceTracker } from "../lib/voiceTracker.js";

export default {
  name: "clientReady",
  once: true,

  execute(client) {
    console.log(`Logged in as ${client.user.tag}`);
    try {
      startVoiceTracker(client);
    } catch (err) {
      console.warn("[logros] No pude iniciar el seguimiento de VC:", err?.message || err);
    }
  }
};
