import { setTimeout as sleep } from "node:timers/promises";
import { getSteamConfig } from "../lib/steam.js";
import { STEAM_USER_KIND, runWishlistCheck } from "../lib/steamWishlist.js";

export async function pollWishlists(client, {
  config = getSteamConfig(),
  priceCache = new Map(),
  betweenUsersMs = 400
} = {}) {
  const db = client?.db;
  if (!db) return;

  const users = await db.find({ kind: STEAM_USER_KIND }).toArray();
  if (users.length === 0) return;

  const cache = priceCache instanceof Map ? priceCache : new Map();

  for (let index = 0; index < users.length; index++) {
    const link = users[index];
    if (!link?.discordId || !link?.steamId) continue;

    try {
      const result = await runWishlistCheck(client, link, { config, priceCache: cache });
      if (!result.ok) {
        console.warn(`[steamWishlist] ${link.discordId}: ${result.error}`);
      } else if (result.sent) {
        console.log(`[steamWishlist] DM a ${link.discordId}: ${result.deals.length} descuento(s)`);
      }
    } catch (err) {
      console.error(`[steamWishlist] Error con ${link.discordId}:`, err?.message || err);
    }

    if (betweenUsersMs > 0 && index < users.length - 1) {
      await sleep(betweenUsersMs);
    }
  }
}

export default {
  name: "clientReady",
  once: true,

  execute(client) {
    if (client.steamWishlistPoller) return;

    const config = getSteamConfig();
    const pollMs = config.pollMinutes * 60 * 1000;
    let running = false;

    const run = async () => {
      if (running) return;
      running = true;
      try {
        await pollWishlists(client, { config });
      } catch (err) {
        console.error("[steamWishlist] Error:", err?.message || err);
      } finally {
        running = false;
      }
    };

    client.steamWishlistPoller = setInterval(run, pollMs);
    client.steamWishlistInitialTimeout = setTimeout(run, 60 * 1000);
    console.log(`[steamWishlist] Started (cada ${config.pollMinutes} min).`);
  }
};
