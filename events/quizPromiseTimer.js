// Revisa periódicamente las suspensiones con `time`: al vencer devuelve el acceso sin quiz.
import { releaseExpiredSuspensions } from "../lib/quizPromiseFlow.js";

const POLL_MS = 30 * 1000;

export default {
  name: "clientReady",
  once: true,

  execute(client) {
    if (client.quizPromiseTimer) return;

    const warned = new Set();
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        const result = await releaseExpiredSuspensions(client);
        for (const item of result.released) {
          console.log(`[quizPromiseTimer] Suspensión cumplida: ${item.userId} recupera acceso${item.warnings?.length ? ` (${item.warnings.join("; ")})` : ""}`);
        }
        for (const item of result.failed) {
          const key = `${item.userId}:${item.reason}`;
          if (warned.has(key)) continue;
          warned.add(key);
          console.warn(`[quizPromiseTimer] No pude liberar a ${item.userId}: ${item.reason}`);
        }
      } catch (err) {
        console.error("[quizPromiseTimer] Error:", err?.message || err);
      } finally {
        running = false;
      }
    };

    client.quizPromiseTimer = setInterval(run, POLL_MS);
    client.quizPromiseTimer.unref?.();
    setTimeout(run, 5000);
    console.log("[quizPromiseTimer] Started.");
  }
};
