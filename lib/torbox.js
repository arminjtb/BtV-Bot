// Cliente HTTP puro para la API de TorBox (https://api-docs.torbox.app). CommonJS a propósito,
// mismo motivo que el resto de lib/*.js (ver lib/coImmersion.js): así lo puede importar tanto
// código CJS como ESM sin romper nada.
//
// Solo hace llamadas a la API — nada de discord.js, nada de base de datos. La orquestación
// (jobs, DB, texto de los embeds) vive en lib/torboxDownloads.js.
//
// Maneja dos "familias" de descargas de TorBox:
//   - torrents  (/api/torrents/...)  — a partir de un magnet o de un archivo .torrent
//   - webdl     (/api/webdl/...)     — a partir de un link normal a un hoster soportado
// La lista de hosters soportados se consulta a /webdl/hosters (con caché de 24 h) para avisar
// al usuario al instante si su link no se puede descargar.

const crypto = require("crypto");
const axios = require("./http.js");

const API_BASE = String(process.env.TORBOX_API_BASE || "https://api.torbox.app").replace(/\/+$/, "");
const API_VERSION = "v1";
const HOSTERS_PAGE_URL = "https://torbox.app/hosters";
const HOSTERS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ITEMS_PER_MESSAGE = 10;

let hostersCache = { data: null, fetchedAt: 0 };

function apiKey() {
  const key = process.env.TORBOX_API_KEY;
  if (!key) throw new Error("Falta TORBOX_API_KEY en el .env");
  return key;
}

function isConfigured() {
  return Boolean(process.env.TORBOX_API_KEY);
}

function authHeaders() {
  return { Authorization: `Bearer ${apiKey()}` };
}

// TorBox siempre responde { success, error, detail, data }. `detail` es un mensaje pensado para
// mostrarse directo al usuario (así lo dice su documentación), así que lo usamos como mensaje del
// Error.
function apiError(data, fallback) {
  const err = new Error(data?.detail || fallback);
  err.torboxNormalized = true;
  err.torboxCode = data?.error || null;
  err.torboxDetail = data?.detail || null;
  err.httpStatus = 200;
  err.retryAfterSec = null;
  return err;
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = name.toLowerCase();
  if (headers[lower] != null) return headers[lower];
  const found = Object.keys(headers).find(key => key.toLowerCase() === lower);
  return found ? headers[found] : null;
}

function parseRetryAfter(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs);
  const when = Date.parse(raw);
  if (Number.isFinite(when)) return Math.max(0, Math.ceil((when - Date.now()) / 1000));
  return null;
}

// axios lanza en 4xx/5xx sin leer el cuerpo. TorBox manda ahí {success, error, detail} (el
// `error` distingue ACTIVE_LIMIT, DOWNLOAD_LIMIT_REACHED, COOLDOWN_LIMIT, etc.) y en los 429 los
// headers Retry-After / X-RateLimit-*. Los rescatamos para poder mostrar el motivo real y decidir
// si conviene reintentar más tarde.
function wrapRequestError(err, fallback) {
  if (err?.torboxNormalized) return err;
  const response = err?.response || null;
  const data = response?.data && typeof response.data === "object" ? response.data : null;
  const status = response?.status ?? null;
  const code = data?.error ? String(data.error) : null;
  const detail = data?.detail ? String(data.detail) : "";
  let retryAfterSec = parseRetryAfter(headerValue(response?.headers, "retry-after"));
  if (retryAfterSec == null) {
    const reset = Number(headerValue(response?.headers, "x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0) {
      retryAfterSec = Math.max(1, Math.ceil(reset - Date.now() / 1000));
    }
  }
  const message = detail || (status ? `TorBox respondió ${status}${code ? ` (${code})` : ""}` : (err?.message || fallback));
  const wrapped = new Error(message);
  wrapped.torboxNormalized = true;
  wrapped.torboxCode = code;
  wrapped.torboxDetail = detail || null;
  wrapped.httpStatus = status;
  wrapped.retryAfterSec = retryAfterSec;
  wrapped.cause = err;
  return wrapped;
}

// Ejecuta la petición y normaliza ambos estilos de error de TorBox: HTTP 200 con success:false
// y HTTP 4xx/5xx (donde axios lanza). Devuelve data.data.
async function request(promise, fallback) {
  let data;
  try {
    ({ data } = await promise);
  } catch (err) {
    throw wrapRequestError(err, fallback);
  }
  if (!data?.success) throw apiError(data, fallback);
  return data.data;
}

// Extrae el hash BTIH de un magnet link (en minúsculas). Sirve para encontrar el torrent en
// /mylist sin depender de que TorBox nos haya devuelto un torrent_id (p.ej. si el magnet ya
// existía en la cuenta y createtorrent devolvió DUPLICATE_ITEM).
function extractHash(magnet) {
  const match = /btih:([a-z0-9]+)/i.exec(magnet || "");
  return match ? match[1].toLowerCase() : null;
}

// Saca hasta `limit` magnet links de un texto libre, deduplicados por hash.
function extractMagnets(text, limit = MAX_ITEMS_PER_MESSAGE) {
  const matches = String(text || "").match(/magnet:\?xt=urn:btih:[a-zA-Z0-9]+[^\s]*/gi) || [];
  const seen = new Set();
  const out = [];

  for (const m of matches) {
    const key = extractHash(m) || m;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
    if (out.length >= limit) break;
  }

  return out;
}

// Saca tanto magnets como links normales de un texto libre (el contenido de un mensaje de
// Discord). Cada entrada trae { type: "torrent" | "web", value }. La validación del host vive
// en findHosterForUrl/checkHoster.
function extractLinks(text, limit = MAX_ITEMS_PER_MESSAGE) {
  const str = String(text || "");
  const magnets = extractMagnets(str, limit);
  const seen = new Set(magnets.map(m => extractHash(m) || m));
  const out = magnets.map(value => ({ type: "torrent", value }));

  if (out.length < limit) {
    const urlMatches = str.match(/https?:\/\/[^\s<>]+/gi) || [];
    for (const raw of urlMatches) {
      // Quita puntuación final que suele colgarse en Discord: "https://x.com/a.zip)." etc.
      const url = raw.replace(/[)\].,;:!?'"]+$/, "");
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({ type: "web", value: url });
      if (out.length >= limit) break;
    }
  }

  return out;
}

// Un adjunto de Discord es un .torrent si termina en .torrent o su content-type lo delata.
function isTorrentAttachment(attachment) {
  const name = String(attachment?.name || attachment?.filename || "");
  const type = String(attachment?.contentType || "");
  return /\.torrent$/i.test(name) || /bittorrent/i.test(type);
}

// ─── Info-hash de un archivo .torrent (bencode) ────────────────────────────

// Devuelve la posición final del valor bencode que empieza en `pos`.
function skipBencode(buf, pos) {
  if (pos >= buf.length) throw new Error("bencode truncado");
  const byte = buf[pos];
  if (byte === 0x69) { // 'i' entero
    const end = buf.indexOf(0x65, pos + 1); // 'e'
    if (end < 0) throw new Error("entero inválido");
    return end + 1;
  }
  if (byte === 0x6c || byte === 0x64) { // 'l' lista, 'd' diccionario
    let p = pos + 1;
    while (p < buf.length && buf[p] !== 0x65) p = skipBencode(buf, p);
    if (p >= buf.length) throw new Error("colección sin cerrar");
    return p + 1;
  }
  if (byte >= 0x30 && byte <= 0x39) { // cadena: <largo>:<bytes>
    const colon = buf.indexOf(0x3a, pos);
    if (colon < 0) throw new Error("cadena inválida");
    const len = Number(buf.subarray(pos, colon).toString("ascii"));
    if (!Number.isInteger(len) || len < 0) throw new Error("largo inválido");
    const end = colon + 1 + len;
    if (end > buf.length) throw new Error("cadena fuera de rango");
    return end;
  }
  throw new Error("bencode inválido");
}

// SHA-1 del diccionario `info` del .torrent = info-hash del torrent (mismo hash que un magnet).
function extractTorrentInfoHash(input) {
  try {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    if (buf.length < 2 || buf[0] !== 0x64) return null;
    let p = 1;
    while (p < buf.length && buf[p] !== 0x65) {
      const keyStart = p;
      if (buf[keyStart] < 0x30 || buf[keyStart] > 0x39) return null;
      const colon = buf.indexOf(0x3a, keyStart);
      if (colon < 0) return null;
      const keyEnd = skipBencode(buf, p);
      const key = buf.subarray(colon + 1, keyEnd).toString("utf8");
      const valueStart = keyEnd;
      const valueEnd = skipBencode(buf, valueStart);
      if (key === "info") {
        if (buf[valueStart] !== 0x64) return null;
        return crypto.createHash("sha1").update(buf.subarray(valueStart, valueEnd)).digest("hex");
      }
      p = valueEnd;
    }
  } catch {
    return null;
  }
  return null;
}

// ─── Hosters soportados ────────────────────────────────────────────────────

async function getHosters({ force = false } = {}) {
  const now = Date.now();
  if (!force && hostersCache.data && now - hostersCache.fetchedAt < HOSTERS_TTL_MS) {
    return hostersCache.data;
  }
  try {
    const { data } = await axios.get(`${API_BASE}/${API_VERSION}/api/webdl/hosters`);
    if (data?.success === false || !Array.isArray(data?.data)) throw new Error(data?.detail || "respuesta inválida");
    hostersCache = { data: data.data, fetchedAt: now };
    return hostersCache.data;
  } catch (err) {
    console.warn("[torbox] No pude obtener la lista de hosters:", err?.message || err);
    return hostersCache.data || null;
  }
}

// Busca si un link pertenece a un hoster listado por TorBox. `status: true` = disponible.
function findHosterForUrl(url, hosters = []) {
  let hostname;
  try {
    hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return { supported: false, invalid: true, host: null, hoster: null, hosterName: null, status: false };
  }
  const hoster = (Array.isArray(hosters) ? hosters : []).find(item =>
    Array.isArray(item?.domains) && item.domains.some(domain => {
      const d = String(domain || "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
      return d && (hostname === d || hostname.endsWith(`.${d}`));
    })
  ) || null;
  return {
    supported: Boolean(hoster && hoster.status === true),
    invalid: false,
    host: hostname,
    hoster,
    hosterName: hoster?.name || null,
    status: Boolean(hoster && hoster.status === true),
    note: hoster?.note || null
  };
}

// Resultado de checkHoster: null si no hay lista disponible (no se puede validar; se deja pasar).
async function checkHoster(url) {
  const hosters = await getHosters();
  if (!hosters) return null;
  return findHosterForUrl(url, hosters);
}

// ─── Torrents ──────────────────────────────────────────────────────────────

async function createTorrent(magnet) {
  const form = new FormData();
  form.append("magnet", magnet);

  return request(
    axios.post(
      `${API_BASE}/${API_VERSION}/api/torrents/createtorrent`,
      form,
      { headers: authHeaders() }
    ),
    "TorBox rechazó el magnet."
  );
}

async function createTorrentFromFile(buffer, filename = "archivo.torrent") {
  const form = new FormData();
  form.append(
    "file",
    new Blob([buffer], { type: "application/x-bittorrent" }),
    filename || "archivo.torrent"
  );

  return request(
    axios.post(
      `${API_BASE}/${API_VERSION}/api/torrents/createtorrent`,
      form,
      { headers: authHeaders() }
    ),
    "TorBox rechazó el archivo .torrent."
  );
}

// Sin `id`: lista completa de la cuenta. Con `id`: solo ese torrent (como objeto, no array).
// Siempre pedimos bypassCache para tener datos frescos de progreso/velocidad.
async function getTorrentList({ id, bypassCache = true } = {}) {
  const params = { bypass_cache: bypassCache ? "true" : "false" };
  if (id != null) params.id = id;

  return request(
    axios.get(
      `${API_BASE}/${API_VERSION}/api/torrents/mylist`,
      { headers: authHeaders(), params }
    ),
    "No se pudo obtener la lista de torrents de TorBox."
  );
}

// Pide el link de descarga (CDN) para un torrent ya terminado. Si el torrent tiene más de un
// archivo, pasa `zip: true` para pedir un solo link con todo comprimido en vez de tener que elegir
// un file_id.
async function requestDownloadLink({ torrentId, fileId, zip }) {
  const params = { token: apiKey(), torrent_id: torrentId };
  if (zip) params.zip_link = "true";
  else if (fileId != null) params.file_id = fileId;

  return request(
    axios.get(
      `${API_BASE}/${API_VERSION}/api/torrents/requestdl`,
      { params }
    ),
    "No se pudo generar el link de descarga."
  );
}

// operation: "delete" (también soporta "pause"/"resume"/"reannounce" según la doc de TorBox,
// pero acá solo usamos delete para cancelar).
async function controlTorrent(torrentId, operation = "delete") {
  return request(
    axios.post(
      `${API_BASE}/${API_VERSION}/api/torrents/controltorrent`,
      { torrent_id: torrentId, operation },
      { headers: authHeaders() }
    ),
    "No se pudo cancelar el torrent."
  );
}

// ─── Web downloads (hosters normales, no torrents) ─────────────────────────

async function createWebDownload(link) {
  const form = new FormData();
  form.append("link", link);

  return request(
    axios.post(
      `${API_BASE}/${API_VERSION}/api/webdl/createwebdownload`,
      form,
      { headers: authHeaders() }
    ),
    "TorBox rechazó el link."
  );
}

async function getWebDownloadList({ id, bypassCache = true } = {}) {
  const params = { bypass_cache: bypassCache ? "true" : "false" };
  if (id != null) params.id = id;

  return request(
    axios.get(
      `${API_BASE}/${API_VERSION}/api/webdl/mylist`,
      { headers: authHeaders(), params }
    ),
    "No se pudo obtener la lista de descargas web de TorBox."
  );
}

async function requestWebDownloadLink({ webId, fileId, zip }) {
  const params = { token: apiKey(), web_id: webId };
  if (zip) params.zip_link = "true";
  else if (fileId != null) params.file_id = fileId;

  return request(
    axios.get(
      `${API_BASE}/${API_VERSION}/api/webdl/requestdl`,
      { params }
    ),
    "No se pudo generar el link de descarga."
  );
}

// NOTA: a diferencia de controltorrent (bien documentado, ver arriba), el nombre exacto del
// parámetro de id para este endpoint no está claro — la doc pública de TorBox lo muestra como
// query param `id`, mientras que SDKs no oficiales usan `webdownload_id`/`webdl_id` en el body.
// Si cancelar una descarga web (no-torrent) falla, esto es lo primero a revisar contra la doc
// vigente de TorBox.
async function controlWebDownload(webId, operation = "delete") {
  return request(
    axios.post(
      `${API_BASE}/${API_VERSION}/api/webdl/controlwebdownload`,
      { operation },
      { headers: authHeaders(), params: { id: webId } }
    ),
    "No se pudo cancelar la descarga web."
  );
}

module.exports = {
  HOSTERS_PAGE_URL,
  MAX_ITEMS_PER_MESSAGE,
  isConfigured,
  extractHash,
  extractMagnets,
  extractLinks,
  isTorrentAttachment,
  extractTorrentInfoHash,
  getHosters,
  findHosterForUrl,
  checkHoster,
  createTorrent,
  createTorrentFromFile,
  getTorrentList,
  requestDownloadLink,
  controlTorrent,
  createWebDownload,
  getWebDownloadList,
  requestWebDownloadLink,
  controlWebDownload,
  _resetHostersCache() { hostersCache = { data: null, fetchedAt: 0 }; }
};
