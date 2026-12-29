// Poller de /recordatorio: cada 15 s envía los recordatorios pendientes cuya hora ya llegó.
import reminders from "../lib/reminders.js";

const POLL_MS = 15 * 1000;

export default {
  name: "clientReady",
  once: true,

  execute(client) {
    if (client.reminderPoller) return;

    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        const due = await reminders.getDueReminders(client.db, new Date(), 50);
        for (const reminder of due) {
          const result = await reminders.deliverReminder(client, reminder);
          if (result.sent) {
            console.log(`[reminderPoller] Recordatorio ${reminder.reminderId} enviado a ${reminder.userId}`);
          } else if (result.reason !== "already") {
            console.warn(`[reminderPoller] No pude enviar ${reminder.reminderId}: ${result.reason}`);
          }
        }
      } catch (err) {
        console.error("[reminderPoller] Error:", err?.message || err);
      } finally {
        running = false;
      }
    };

    client.reminderPoller = setInterval(run, POLL_MS);
    client.reminderPoller.unref?.();
    const initial = setTimeout(run, 4000);
    initial.unref?.();
    console.log("[reminderPoller] Started.");
  }
};
