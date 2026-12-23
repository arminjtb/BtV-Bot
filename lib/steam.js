import axios from "./http.js";
import { EmbedBuilder } from "discord.js";

const STEAM_API_BASE = "https://api.steampowered.com";
const STEAM_COMMUNITY_BASE = "https://steamcommunity.com";
const STORE_BROWSE_URL = `${STEAM_API_BASE}/IStoreBrowseService/GetItems/v1/`;
const USER_AGENT = "BtV-Bot/1.0 (+Discord bot)";
const DEFAULT_TIMEOUT_MS = 20_000;
const STORE_CHUNK_SIZE = 50;
const STORE_CHUNK_DELAY_MS = 350;
const MAX_DEAL_FIELDS_PER_EMBED = 8;
const MAX_EMBEDS_PER_MESSAGE = 2;

export class SteamError extends Error {
  constructor(message, { code = "STEAM_ERROR", cause = null } = {}) {
    super(message);
    this.name = "SteamError";
    this.code = code;
    if (cause) this.cause = cause;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function clampThreshold(value, fallback = 20) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(100, Math.max(0, Math.round(num)));
}

export function getSteamConfig(env = process.env) {
  const ccRaw = String(env.STEAM_CC || "MX").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
  const pollRaw = Number(env.STEAM_POLL_MINUTES);
  const thresholdRaw = Number(env.STEAM_DEFAULT_THRESHOLD);

  return {
    cc: ccRaw.length === 2 ? ccRaw : "MX",
    apiKey: String(env.STEAM_API_KEY || "").trim() || null,
    pollMinutes: Number.isFinite(pollRaw) && pollRaw > 0 ? pollRaw : 360,
    defaultThreshold: clampThreshold(thresholdRaw, 20)
  };
}

export function parseSteamInput(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return null;

  const profileMatch = raw.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
  if (profileMatch) return { type: "steamid", steamId: profileMatch[1] };

  const vanityUrlMatch = raw.match(/steamcommunity\.com\/id\/([^/?#\s]+)/i);
  if (vanityUrlMatch) {
    const vanity = decodeURIComponent(vanityUrlMatch[1]);
    if (/^[A-Za-z0-9_-]{2,64}$/.test(vanity)) return { type: "vanity", vanity };
    return null;
  }

  if (/^\d{17}$/.test(raw)) return { type: "steamid", steamId: raw };
  if (/^\d+$/.test(raw)) return null;
  if (/^[A-Za-z0-9_-]{2,64}$/.test(raw)) return { type: "vanity", vanity: raw };

  return null;
}

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractXmlTag(xml, tag) {
  const cdata = new RegExp(`<${tag}>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</${tag}>`).exec(xml);
  if (cdata) return decodeXmlEntities(cdata[1].trim());

  const plain = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return plain ? decodeXmlEntities(plain[1].trim()) : null;
}

export function parseProfileXml(xml) {
  if (typeof xml !== "string" || !xml.includes("<profile")) return null;

  const steamId = extractXmlTag(xml, "steamID64");
  if (!steamId || !/^\d{17}$/.test(steamId)) return null;

  return {
    steamId,
    personaName: extractXmlTag(xml, "steamID") || `Steam ${steamId}`,
    avatar: extractXmlTag(xml, "avatarMedium") || extractXmlTag(xml, "avatarFull") || null,
    privacyState: extractXmlTag(xml, "privacyState") || "unknown",
    profileUrl: `${STEAM_COMMUNITY_BASE}/profiles/${steamId}/`
  };
}

function toSteamHttpError(err, prefix) {
  if (err instanceof SteamError) return err;

  const status = err?.response?.status;
  if (status === 404) {
    return new SteamError(`${prefix} No encontré ese perfil de Steam. Revisa el enlace, el vanity o el SteamID.`, {
      code: "STEAM_NOT_FOUND",
      cause: err
    });
  }
  if (status === 403) {
    return new SteamError(`${prefix} Steam respondió 403 (puede que el perfil o la wishlist sean privados).`, {
      code: "STEAM_FORBIDDEN",
      cause: err
    });
  }
  if (status === 429) {
    return new SteamError(`${prefix} Steam está limitando las consultas (429). Inténtalo más tarde.`, {
      code: "STEAM_RATE_LIMITED",
      cause: err
    });
  }
  if (!err?.response) {
    return new SteamError(`${prefix} No pude conectar con Steam. Revisa la conexión e inténtalo de nuevo.`, {
      code: "STEAM_UNREACHABLE",
      cause: err
    });
  }
  return new SteamError(`${prefix} Steam respondió ${status}.`, {
    code: "STEAM_HTTP_ERROR",
    cause: err
  });
}

async function withRetries(fn, { attempts = 3, baseDelayMs = 1500, sleepFn = sleep } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.response?.status;
      const retryable = !status || status === 429 || status >= 500;
      if (!retryable || attempt === attempts - 1) throw err;
      await sleepFn(baseDelayMs * (attempt + 1));
    }
  }
  throw lastErr;
}

async function fetchProfileXmlFromUrl(url, http) {
  let response;
  try {
    response = await withRetries(
      () => http.get(url, {
        responseType: "text",
        timeout: DEFAULT_TIMEOUT_MS,
        headers: { "User-Agent": USER_AGENT, "Accept": "application/xml,text/xml,*/*" }
      }),
      { attempts: 2, baseDelayMs: 800 }
    );
  } catch (err) {
    throw toSteamHttpError(err, "No pude leer tu perfil de Steam.");
  }

  const profile = parseProfileXml(typeof response.data === "string" ? response.data : String(response.data ?? ""));
  if (!profile) {
    throw new SteamError("Steam no devolvió un perfil válido. Revisa la cuenta e inténtalo de nuevo.", {
      code: "STEAM_INVALID_PROFILE"
    });
  }
  return profile;
}

async function resolveVanityWithKey(vanity, config, http) {
  if (!config.apiKey) return null;
  try {
    const { data } = await http.get(`${STEAM_API_BASE}/ISteamUser/ResolveVanityURL/v1/`, {
      params: { key: config.apiKey, vanityurl: vanity },
      timeout: DEFAULT_TIMEOUT_MS,
      headers: { "User-Agent": USER_AGENT }
    });
    const response = data?.response;
    const steamId = String(response?.steamid || "");
    if (response?.success === 1 && /^\d{17}$/.test(steamId)) return steamId;
  } catch {
  }
  return null;
}

export async function resolveSteamAccount(input, { config = getSteamConfig(), http = axios } = {}) {
  const parsed = parseSteamInput(input);
  if (!parsed) {
    throw new SteamError(
      "No entendí la cuenta de Steam. Pega un SteamID64, una URL de perfil (`steamcommunity.com/id/...` o `/profiles/...`) o tu vanity.",
      { code: "STEAM_INVALID_INPUT" }
    );
  }

  let profile = null;
  let steamId = parsed.type === "steamid" ? parsed.steamId : null;

  if (parsed.type === "steamid") {
    profile = await fetchProfileXmlFromUrl(`${STEAM_COMMUNITY_BASE}/profiles/${parsed.steamId}/?xml=1`, http);
    steamId = profile.steamId;
  } else {
    let xmlError = null;
    try {
      profile = await fetchProfileXmlFromUrl(`${STEAM_COMMUNITY_BASE}/id/${encodeURIComponent(parsed.vanity)}/?xml=1`, http);
      steamId = profile.steamId;
    } catch (err) {
      xmlError = err;
    }

    if (!steamId) {
      const resolved = await resolveVanityWithKey(parsed.vanity, config, http);
      if (!resolved) throw xmlError || new SteamError("No pude resolver ese vanity de Steam.", { code: "STEAM_NOT_FOUND" });
      steamId = resolved;
    }

    if (!profile) {
      profile = await fetchProfileXmlFromUrl(`${STEAM_COMMUNITY_BASE}/profiles/${steamId}/?xml=1`, http).catch(() => null);
    }
  }

  if (!steamId || !/^\d{17}$/.test(steamId)) {
    throw new SteamError("Steam no devolvió un SteamID64 válido para esa cuenta.", { code: "STEAM_INVALID_PROFILE" });
  }

  return {
    steamId,
    personaName: profile?.personaName || `Steam ${steamId}`,
    avatar: profile?.avatar || null,
    privacyState: profile?.privacyState || "unknown",
    profileUrl: `${STEAM_COMMUNITY_BASE}/profiles/${steamId}/`
  };
}

async function steamApiGetWithKeyFallback(http, url, params, config) {
  const request = requestParams => withRetries(
    () => http.get(url, {
      params: requestParams,
      timeout: DEFAULT_TIMEOUT_MS,
      headers: { "User-Agent": USER_AGENT }
    }),
    { attempts: 3, baseDelayMs: 1200 }
  );

  if (config.apiKey) {
    try {
      return await request({ ...params, key: config.apiKey });
    } catch (err) {
      const status = err?.response?.status;
      if (status !== 401 && status !== 403) throw err;
    }
  }
  return request(params);
}

export async function getWishlist(steamId, { config = getSteamConfig(), http = axios } = {}) {
  const id = String(steamId || "");
  if (!/^\d{17}$/.test(id)) {
    throw new SteamError("SteamID inválido.", { code: "STEAM_INVALID_STEAMID" });
  }

  let response;
  try {
    response = await steamApiGetWithKeyFallback(
      http,
      `${STEAM_API_BASE}/IWishlistService/GetWishlist/v1/`,
      { steamid: id },
      config
    );
  } catch (err) {
    throw toSteamHttpError(err, "No pude leer tu wishlist de Steam.");
  }

  const data = response?.data?.response;
  const items = Array.isArray(data?.items) ? data.items : null;
  if (items) {
    const ids = items
      .map(item => Number(item?.appid))
      .filter(appid => Number.isInteger(appid) && appid > 0);
    return [...new Set(ids)];
  }

  let count = null;
  try {
    const countRes = await steamApiGetWithKeyFallback(
      http,
      `${STEAM_API_BASE}/IWishlistService/GetWishlistItemCount/v1/`,
      { steamid: id },
      config
    );
    const rawCount = countRes?.data?.response?.count;
    if (rawCount !== undefined && rawCount !== null) {
      const num = Number(rawCount);
      if (Number.isFinite(num)) count = num;
    }
  } catch {
  }

  if (Number.isFinite(count) && count > 0) {
    throw new SteamError(
      "Tu wishlist de Steam es privada (o Steam no la está mostrando). Ponla pública en la privacidad de tu perfil y vuelve a intentarlo.",
      { code: "STEAM_WISHLIST_PRIVATE" }
    );
  }

  return [];
}

function parseStoreItem(item) {
  if (!item || item.success === 0) return null;
  const appId = Number(item.appid);
  if (!Number.isInteger(appId) || appId <= 0) return null;

  const bpo = item.best_purchase_option && typeof item.best_purchase_option === "object"
    ? item.best_purchase_option
    : null;

  const discountPercent = bpo ? Math.max(0, Math.round(Number(bpo.discount_pct) || 0)) : 0;
  const finalCents = bpo && Number.isFinite(Number(bpo.final_price_in_cents))
    ? Number(bpo.final_price_in_cents)
    : null;
  const initialCents = bpo && Number.isFinite(Number(bpo.original_price_in_cents))
    ? Number(bpo.original_price_in_cents)
    : finalCents;

  const name = String(item.name || `Juego ${appId}`).slice(0, 200);
  const storePath = item.store_url_path || `app/${appId}`;
  const storeUrl = `https://store.steampowered.com/${String(storePath).replace(/^\/+/, "").replace(/\/?$/, "/")}`;

  return {
    appId,
    name,
    purchasable: Boolean(bpo),
    discountPercent,
    finalCents,
    initialCents,
    finalFormatted: bpo?.formatted_final_price || (finalCents !== null ? `$${(finalCents / 100).toFixed(2)}` : null),
    initialFormatted: bpo?.formatted_original_price || (initialCents !== null ? `$${(initialCents / 100).toFixed(2)}` : null),
    storeUrl
  };
}

export async function fetchStoreItems(appIds, {
  config = getSteamConfig(),
  http = axios,
  chunkSize = STORE_CHUNK_SIZE,
  delayMs = STORE_CHUNK_DELAY_MS,
  sleepFn = sleep
} = {}) {
  const uniqueIds = [...new Set(
    (Array.isArray(appIds) ? appIds : [])
      .map(Number)
      .filter(id => Number.isInteger(id) && id > 0)
  )];
  if (uniqueIds.length === 0) return [];

  const results = [];
  const size = Math.max(1, Math.min(STORE_CHUNK_SIZE, Number(chunkSize) || STORE_CHUNK_SIZE));

  for (let offset = 0; offset < uniqueIds.length; offset += size) {
    const chunk = uniqueIds.slice(offset, offset + size);
    const payload = {
      ids: chunk.map(appid => ({ appid })),
      context: { language: "spanish", country_code: config.cc || "MX" },
      data_request: { include_basic_info: true }
    };

    let response;
    try {
      response = await withRetries(
        () => http.get(STORE_BROWSE_URL, {
          params: { input_json: JSON.stringify(payload) },
          timeout: DEFAULT_TIMEOUT_MS,
          headers: { "User-Agent": USER_AGENT }
        }),
        { attempts: 3, baseDelayMs: 2000, sleepFn }
      );
    } catch (err) {
      throw toSteamHttpError(err, "No pude consultar los precios de Steam.");
    }

    const storeItems = response?.data?.response?.store_items;
    if (!Array.isArray(storeItems)) {
      throw new SteamError("Steam no devolvió precios válidos para la wishlist.", { code: "STEAM_BAD_STORE_RESPONSE" });
    }

    for (const rawItem of storeItems) {
      const parsed = parseStoreItem(rawItem);
      if (parsed) results.push(parsed);
    }

    if (offset + size < uniqueIds.length && delayMs > 0) {
      await sleepFn(delayMs);
    }
  }

  return results;
}

export function evaluateWishlist(items, previousItems = {}, threshold = 20, now = new Date(), { forceNotify = false } = {}) {
  const limit = clampThreshold(threshold, 20);
  const prev = previousItems && typeof previousItems === "object" ? previousItems : {};
  const nextItems = {};
  const notifications = [];

  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.appId === undefined || item.appId === null) continue;
    const id = String(item.appId);
    const previous = prev[id] && typeof prev[id] === "object" ? prev[id] : {};

    if (item.missing) {
      if (Object.keys(previous).length > 0) nextItems[id] = { ...previous };
      continue;
    }

    const discount = Math.max(0, Math.round(Number(item.discountPercent) || 0));
    const finalCents = Number.isFinite(Number(item.finalCents)) && item.finalCents !== null
      ? Number(item.finalCents)
      : null;

    let notifiedDiscount = previous.notifiedDiscount ?? null;
    let notifiedAt = previous.notifiedAt ?? null;

    if (discount <= 0) {
      notifiedDiscount = null;
      notifiedAt = null;
    } else if (discount >= limit && item.purchasable !== false) {
      const alreadyNotified = notifiedDiscount !== null && discount <= notifiedDiscount;
      if (forceNotify || !alreadyNotified) {
        notifications.push({ ...item, discountPercent: discount });
        notifiedDiscount = discount;
        notifiedAt = now;
      }
    }

    nextItems[id] = {
      name: item.name || previous.name || null,
      lastDiscount: discount,
      lastFinal: finalCents,
      notifiedDiscount,
      notifiedAt
    };
  }

  return { notifications, nextItems };
}

export function revertFailedNotifications(nextItems, previousItems, notifications) {
  const merged = { ...(nextItems || {}) };
  const prev = previousItems && typeof previousItems === "object" ? previousItems : {};

  for (const notification of notifications || []) {
    const id = String(notification.appId);
    if (!merged[id]) continue;
    const previous = prev[id] || {};
    merged[id] = {
      ...merged[id],
      notifiedDiscount: previous.notifiedDiscount ?? null,
      notifiedAt: previous.notifiedAt ?? null
    };
  }

  return merged;
}

function truncate(str, max) {
  const value = String(str ?? "");
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function formatDealValue(item) {
  const discount = Math.max(0, Math.round(Number(item.discountPercent) || 0));
  const parts = [`**-${discount}%**`];
  if (item.finalFormatted) parts.push(item.finalFormatted);
  if (item.initialFormatted && item.discountPercent > 0) {
    parts.push(`antes ~~${item.initialFormatted}~~`);
  }
  return parts.join(" · ");
}

export function buildDealMessages(deals, threshold = 20, { test = false } = {}) {
  const list = Array.isArray(deals) ? deals : [];
  if (list.length === 0) return [];

  const limit = clampThreshold(threshold, 20);
  const embeds = [];

  for (let offset = 0; offset < list.length; offset += MAX_DEAL_FIELDS_PER_EMBED) {
    const chunk = list.slice(offset, offset + MAX_DEAL_FIELDS_PER_EMBED);
    const embed = new EmbedBuilder()
      .setColor(0x1b2838)
      .setTitle(test ? "Prueba de avisos de tu wishlist de Steam" : "Descuentos en tu wishlist de Steam")
      .setDescription(
        offset === 0
          ? `Hay **${list.length}** juego(s) con descuento de al menos **${limit}%**.`
          : `Más juegos en descuento (umbral ≥ ${limit}%).`
      )
      .setFooter({ text: `Wishlist de Steam · umbral ≥ ${limit}%${test ? " · prueba manual" : ""}` })
      .setTimestamp(new Date());

    for (const deal of chunk) {
      embed.addFields({
        name: truncate(deal.name || `Juego ${deal.appId}`, 100),
        value: truncate(`${formatDealValue(deal)}\n[Ver en Steam](${deal.storeUrl})`, 200),
        inline: false
      });
    }

    embeds.push(embed);
  }

  const messages = [];
  for (let offset = 0; offset < embeds.length; offset += MAX_EMBEDS_PER_MESSAGE) {
    const payload = {
      embeds: embeds.slice(offset, offset + MAX_EMBEDS_PER_MESSAGE),
      allowedMentions: { parse: [] }
    };
    if (offset === 0) {
      payload.content = `🎮 **${list.length} juego(s) de tu wishlist con descuento ≥ ${limit}%**`;
    }
    messages.push(payload);
  }

  return messages;
}
