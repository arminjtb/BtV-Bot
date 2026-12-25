import { startVoiceTracker } from "../lib/voiceTracker.js";
import { startUmaruAvatar } from "../lib/umaruAvatar.js";
import { ensureTorboxIntro } from "../lib/torboxIntro.js";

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
    try {
      startUmaruAvatar(client);
    } catch (err) {
      console.warn("[umaruAvatar] No pude iniciar el sistema de avatar:", err?.message || err);
    }
    ensureTorboxIntro(client).catch(err =>
      console.warn("[torboxIntro] Error preparando la bienvenida:", err?.message || err)
    );
  }
};
