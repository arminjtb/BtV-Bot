import axios from "./http.js";
import {
  SteamError,
  buildDealMessages,
  clampThreshold,
  evaluateWishlist,
  fetchStoreItems,
  getSteamConfig,
  getWishlist,
  revertFailedNotifications
} from "./steam.js";

export const STEAM_USER_KIND = "steamUser";
export const STEAM_STATE_KIND = "steamWishlistState";
export const STEAM_USER_PREFIX = "steam-user:";
export const STEAM_STATE_PREFIX = "steam-state:";

export function steamUserDocId(discordId) {
  return `${STEAM_USER_PREFIX}${discordId}`;
}

export function steamStateDocId(discordId) {
  return `${STEAM_STATE_PREFIX}${discordId}`;
}

export async function getSteamLink(db, discordId) {
  return db.findOne({ _id: steamUserDocId(discordId) });
}

export async function getSteamState(db, discordId) {
  return db.findOne({ _id: steamStateDocId(discordId) });
}

export async function deleteSteamLink(db, discordId) {
  await db.deleteMany({ _id: { $in: [steamUserDocId(discordId), steamStateDocId(discordId)] } });
}

export async function saveSteamLink(db, discordId, fields) {
  const now = new Date();
  const docId = steamUserDocId(discordId);
  const existing = await db.findOne({ _id: docId });
  await db.updateOne(
    { _id: docId },
    {
      $set: {
        kind: STEAM_USER_KIND,
        discordId,
        ...fields,
        updatedAt: now
      },
      $setOnInsert: {
        linkedAt: now
      }
    },
    { upsert: true }
  );
  return { ...(existing || {}), ...fields, updatedAt: now };
}

export async function runWishlistCheck(client, link, {
  forceNotify = false,
  config = getSteamConfig(),
  priceCache = null,
  http = axios
} = {}) {
  const db = client?.db;
  if (!db) {
    return { ok: false, error: "La base de datos no está disponible.", code: "NO_DB", wishlistCount: null, deals: [], sent: false };
  }

  const discordId = link?.discordId;
  const steamId = link?.steamId;
  const now = new Date();

  try {
    if (!discordId || !steamId) {
      throw new SteamError("El vínculo de Steam está incompleto. Vuelve a usar `/steam vincular`.", { code: "STEAM_INVALID_LINK" });
    }

    const wishlistIds = await getWishlist(steamId, { config, http });

    const cache = priceCache instanceof Map ? priceCache : new Map();
    const missingIds = wishlistIds.filter(id => !cache.has(String(id)));

    if (missingIds.length > 0) {
      const fetched = await fetchStoreItems(missingIds, { config, http });
      const foundIds = new Set();
      for (const item of fetched) {
        cache.set(String(item.appId), item);
        foundIds.add(String(item.appId));
      }
      for (const id of missingIds) {
        const key = String(id);
        if (!foundIds.has(key)) cache.set(key, { appId: id, missing: true });
      }
    }

    const items = wishlistIds.map(id => cache.get(String(id)) || { appId: id, missing: true });
    const previousState = await getSteamState(db, discordId);
    const previousItems = previousState?.items || {};
    const threshold = clampThreshold(link.threshold ?? config.defaultThreshold, config.defaultThreshold);

    const { notifications, nextItems } = evaluateWishlist(items, previousItems, threshold, now, { forceNotify });

    let dmError = null;
    let sent = false;

    if (notifications.length > 0) {
      try {
        const user = await client.users.fetch(discordId);
        if (!user) throw new Error("Usuario de Discord no encontrado.");
        const messages = buildDealMessages(notifications, threshold, { test: forceNotify });
        for (const payload of messages) {
          await user.send(payload);
        }
        sent = true;
      } catch {
        dmError = "No pude enviarte el DM. Revisa que tus mensajes directos estén abiertos para este servidor.";
      }
    }

    const itemsToSave = dmError
      ? revertFailedNotifications(nextItems, previousItems, notifications)
      : nextItems;

    await db.updateOne(
      { _id: steamStateDocId(discordId) },
      {
        $set: {
          kind: STEAM_STATE_KIND,
          discordId,
          steamId,
          items: itemsToSave,
          updatedAt: now
        }
      },
      { upsert: true }
    );

    await db.updateOne(
      { _id: steamUserDocId(discordId) },
      {
        $set: {
          lastCheckedAt: now,
          wishlistCount: wishlistIds.length,
          lastError: dmError,
          updatedAt: now
        }
      }
    );

    return {
      ok: !dmError,
      error: dmError,
      code: dmError ? "STEAM_DM_FAILED" : null,
      wishlistCount: wishlistIds.length,
      deals: notifications,
      sent
    };
  } catch (err) {
    const message = err instanceof SteamError
      ? err.message
      : "No pude consultar Steam en este momento. Inténtalo de nuevo más tarde.";
    const code = err instanceof SteamError ? err.code : "STEAM_ERROR";

    if (!(err instanceof SteamError)) {
      console.error("[steamWishlist] Error inesperado:", err);
    }

    await db.updateOne(
      { _id: steamUserDocId(discordId) },
      { $set: { lastCheckedAt: new Date(), lastError: message, updatedAt: new Date() } }
    ).catch(() => {});

    return { ok: false, error: message, code, wishlistCount: null, deals: [], sent: false };
  }
}
