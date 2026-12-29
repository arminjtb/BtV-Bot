// Lógica de negocio del canal de descargas TorBox: crea/actualiza jobs en la DB compartida
// (client.db, colección "btv" — mismo patrón que lib/readathon.js y lib/coImmersion.js), hace
// match entre un job y su torrent/descarga-web en /mylist, y arma la DATA de los embeds (sin
// discord.js: los eventos events/torboxUpload.js y events/torboxPoller.js son quienes construyen
// el EmbedBuilder y los botones finales, igual que hace events/readathon.js con lib/readathon.js).
//
// Un job puede ser de dos tipos (job.type):
//   - "torrent": viene de un magnet o .torrent, usa /api/torrents/...
//   - "web":     viene de un link normal a un hoster, usa /api/webdl/...
//
// Ciclo de vida (job.state):
//   queued → (cola, un job a la vez) → downloading/processing/... → link_pending → done (con URL)
//   y en cualquier paso puede terminar en error (done:true, state:"error", canRetry).
// La semana pasada se colgaba aquí: se daba por "terminado" un webdl que seguía en processing,
// solo se reintentaba ~1 min y se rendía; los links de TorBox duran 3 h para empezar la descarga.
//
// CommonJS a propósito — ver lib/coImmersion.js.

const crypto = require("crypto");
const torbox = require("./torbox.js");

const HOUR_MS = 60 * 60 * 1000;
// Backoff para fallos temporales de TorBox (5xx, timeout, red) al crear la descarga.
const CREATE_TRANSIENT_DELAYS_SEC = [10, 30, 60, 120, 300, 600, 1200, 1800, 3600, 3600, 3600];
// Backoff para reintentar el link de descarga (TorBox a veces tarda en dejarlo listo, o limita).
const LINK_RETRY_DELAYS_SEC = [15, 30, 60, 120, 300, 600, 900];
// Ventana total en la que seguimos intentando generar el link (TorBox guarda el archivo 30 días).
const LINK_RETRY_WINDOW_MS = 24 * HOUR_MS;
// Límite diario por hoster / cooldown: TorBox lo reinicia a las 24 h.
const DAILY_LIMIT_DELAY_MS = 24 * HOUR_MS;

// Buffers de .torrent adjuntos pendientes de crear en TorBox. La cola los consume en cuanto
// puede; no se guardan en Mongo para no cargar varios MB en cada poll. Si el bot reinicia antes
// de crearlos, el job lo detecta y pide volver a subir el archivo.
const pendingFileBuffers = new Map();

const ERROR_HINTS = {
  ACTIVE_LIMIT: "Tu cuenta de TorBox ya tiene ocupadas todas sus descargas activas.",
  RATE_LIMIT_EXCEEDED: "TorBox limitó temporalmente las peticiones.",
  DOWNLOAD_LIMIT_REACHED: "TorBox agotó el límite diario de descargas para este hoster.",
  COOLDOWN_LIMIT: "La cuenta de TorBox está en cooldown de descargas.",
  MONTHLY_LIMIT: "La cuenta de TorBox alcanzó su límite mensual de descargas.",
  DAILY_BANDWIDTH_LIMIT_EXCEEDED: "Se agotó el ancho de banda diario de TorBox.",
  AIRLOCK_LIMIT_REACHED: "El almacenamiento Airlock de TorBox está lleno.",
  DOWNLOAD_TOO_LARGE: "El archivo pesa más de lo que permite el plan de TorBox.",
  UNSUPPORTED_SITE: "TorBox no soporta ese hoster.",
  PLAN_RESTRICTED_FEATURE: "Esa función no está disponible en el plan de TorBox.",
  UPGRADE_REQUIRED: "Esa función requiere un plan superior de TorBox.",
  LINK_TIMEOUT: "TorBox nunca terminó de dejar listo el link de descarga (se reintentó 24 h)."
};

// Errores de creación que no tiene sentido reintentar automáticamente (ni con el botón).
const NO_RETRY_CODES = new Set([
  "DOWNLOAD_TOO_LARGE",
  "UNSUPPORTED_SITE",
  "PLAN_RESTRICTED_FEATURE",
  "UPGRADE_REQUIRED",
  "BOZO_TORRENT",
  "BOZO_FILE",
  "FILE_BUFFER_GONE"
]);

function newJobId() {
  return `torbox:job:${crypto.randomUUID()}`;
}

function truncate(str, n) {
  const s = String(str ?? "");
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

// ─── DB ──────────────────────────────────────────────────────────────────────

async function findActiveJobByHash(db, hash) {
  if (!hash) return null;
  return db.findOne({ kind: "torboxJob", type: "torrent", hash, done: { $ne: true } });
}

// Los links normales no tienen hash — deduplicamos por el link exacto que se subió.
async function findActiveJobByValue(db, value) {
  if (!value) return null;
  return db.findOne({ kind: "torboxJob", type: "web", magnet: value, done: { $ne: true } });
}

async function findActiveJobByFileKey(db, fileKey) {
  if (!fileKey) return null;
  return db.findOne({ kind: "torboxJob", type: "torrent", fileKey, done: { $ne: true } });
}

async function getActiveJobs(db) {
  return db.find({ kind: "torboxJob", done: { $ne: true } }).toArray();
}

// Siguiente job en cola listo para intentar crearse en TorBox (nextAttemptAt ya cumplido).
async function nextQueuedJob(db, now = new Date()) {
  const jobs = await db.find({
    kind: "torboxJob",
    done: { $ne: true },
    state: "queued",
    $or: [
      { nextAttemptAt: null },
      { nextAttemptAt: { $exists: false } },
      { nextAttemptAt: { $lte: now } }
    ]
  }).sort({ createdAt: 1 }).limit(1).toArray();
  return jobs[0] || null;
}

// Crea el job en DB en estado "queued" (la cola del poller lo envía a TorBox después, de uno
// en uno, para no chocar con los límites de TorBox). Si ya se está trackeando (mismo hash para
// torrents, mismo link para webdl, job activo), devuelve ese job existente en vez de duplicar
// embeds. Para un .torrent adjunto se pasa `fileBuffer` + `fileName` (y opcionalmente `hash`).
async function startJob(db, { guildId, channelId, userId, username, magnet = null, type = "torrent", fileBuffer = null, fileName = null, hash: providedHash = null }) {
  const isFile = type === "torrent" && Boolean(fileBuffer);
  const hash = type === "torrent"
    ? (providedHash ? String(providedHash).toLowerCase() : (magnet ? torbox.extractHash(magnet) : null))
    : null;
  const fileKey = isFile ? `${fileName || "archivo.torrent"}:${fileBuffer.length}` : null;

  let existing = null;
  if (type === "torrent") {
    existing = hash ? await findActiveJobByHash(db, hash) : null;
    if (!existing && fileKey) existing = await findActiveJobByFileKey(db, fileKey);
  } else {
    existing = await findActiveJobByValue(db, magnet);
  }
  if (existing) return { job: existing, duplicate: true };

  const now = new Date();
  const job = {
    _id: newJobId(),
    kind: "torboxJob",
    type, // "torrent" | "web"
    guildId,
    channelId,
    messageId: null,
    finishedMessageId: null,
    userId,
    username,
    magnet: isFile ? null : magnet, // el magnet o link original, tal cual lo mandó el usuario
    fileName: isFile ? (fileName || "archivo.torrent") : null,
    fileKey,
    hash,
    remoteId: null, // torrent_id o webdownload_id según `type`
    name: isFile ? (fileName || "archivo.torrent").replace(/\.torrent$/i, "") : null,
    size: null,
    progress: 0,
    downloadSpeed: 0,
    seeders: null,
    eta: null,
    state: "queued",
    queueReason: null, // active_limit | rate_limit | host_limit | cooldown | transient
    nextAttemptAt: now,
    createAttempts: 0,
    linkAttempts: 0, // veces que intentamos generar el link de descarga tras terminar
    nextLinkAt: null,
    linkDeadlineAt: null,
    downloadUrl: null,
    linkGeneratedAt: null,
    error: null,
    errorCode: null,
    canRetry: false,
    done: false,
    cancelled: false,
    createdAt: now,
    updatedAt: now,
    completedAt: null
  };

  await db.insertOne(job);
  if (isFile) pendingFileBuffers.set(job._id, { buffer: fileBuffer, fileName: job.fileName });
  return { job, duplicate: false };
}

async function setMessageId(db, jobId, messageId) {
  await db.updateOne({ _id: jobId }, { $set: { messageId, updatedAt: new Date() } });
}

async function updateJob(db, jobId, $set) {
  await db.updateOne({ _id: jobId }, { $set: { ...$set, updatedAt: new Date() } });
}

async function setDownloadUrl(db, jobId, downloadUrl) {
  await db.updateOne(
    { _id: jobId },
    { $set: { downloadUrl, linkGeneratedAt: new Date(), updatedAt: new Date() } }
  );
}

async function updateJobFromRemote(db, job, remote) {
  const $set = {
    remoteId: remote.id ?? job.remoteId,
    name: remote.name || job.name || null,
    size: remote.size ?? job.size ?? null,
    progress: typeof remote.progress === "number" ? remote.progress : job.progress,
    downloadSpeed: remote.download_speed ?? 0,
    seeders: typeof remote.seeders === "number" ? remote.seeders : job.seeders,
    eta: remote.eta ?? null,
    state: pickState(remote),
    updatedAt: new Date()
  };
  if (job.type === "torrent") {
    $set.hash = (remote.hash || job.hash || "").toLowerCase() || null;
  }

  await db.updateOne({ _id: job._id }, { $set });
  return { ...job, ...$set };
}

// Crea la descarga en TorBox para un job "queued". Devuelve { ok:true, job } o { ok:false, error }.
async function createRemoteJob(db, job) {
  const now = new Date();
  let created;
  try {
    if (job.type === "torrent") {
      if (job.fileName) {
        const pending = pendingFileBuffers.get(job._id);
        if (!pending) {
          const err = new Error("El archivo .torrent se perdió al reiniciar el bot; vuelve a subirlo.");
          err.torboxCode = "FILE_BUFFER_GONE";
          throw err;
        }
        created = await torbox.createTorrentFromFile(pending.buffer, pending.fileName);
      } else {
        created = await torbox.createTorrent(job.magnet);
      }
    } else {
      created = await torbox.createWebDownload(job.magnet);
    }
  } catch (err) {
    if (job.type === "torrent" && err?.torboxCode === "DUPLICATE_ITEM" && job.hash) {
      // No es un error real: el torrent ya existía en la cuenta de TorBox. Lo adoptamos —
      // el siguiente poll lo va a encontrar por hash y va a rellenar remoteId/estado solo.
      pendingFileBuffers.delete(job._id);
      const $set = {
        state: "downloading",
        queueReason: null,
        nextAttemptAt: null,
        error: null,
        errorCode: null,
        createAttempts: (job.createAttempts || 0) + 1,
        updatedAt: now
      };
      await db.updateOne({ _id: job._id }, { $set });
      return { ok: true, job: { ...job, ...$set } };
    }
    return { ok: false, error: err };
  }

  pendingFileBuffers.delete(job._id);
  const $set = {
    remoteId: created?.torrent_id ?? created?.webdownload_id ?? created?.id ?? null,
    state: "downloading", // optimista: el próximo poll lo corrige si el estado real es otro
    queueReason: null,
    nextAttemptAt: null,
    error: null,
    errorCode: null,
    createAttempts: (job.createAttempts || 0) + 1,
    updatedAt: now
  };
  if (created?.hash) $set.hash = String(created.hash).toLowerCase();
  await db.updateOne({ _id: job._id }, { $set });
  return { ok: true, job: { ...job, ...$set } };
}

function errorInfo(err) {
  const retryAfterRaw = err?.retryAfterSec;
  const retryAfterSec = retryAfterRaw != null && Number.isFinite(Number(retryAfterRaw))
    ? Math.max(0, Number(retryAfterRaw))
    : null;
  return {
    error: err?.torboxDetail || err?.message || "Error desconocido",
    errorCode: err?.torboxCode || null,
    httpStatus: err?.httpStatus != null && Number.isFinite(Number(err.httpStatus)) ? Number(err.httpStatus) : null,
    retryAfterSec
  };
}

function makeFailure(retryable, queueReason, info, errorCode, nextAttemptAt = null) {
  return {
    retryable,
    queueReason,
    error: info.error,
    errorCode: errorCode ?? info.errorCode ?? null,
    nextAttemptAt
  };
}

// Decide qué hacer cuando falla la creación de una descarga en TorBox.
function classifyCreateFailure(err, attempt = 1, now = new Date()) {
  const info = errorInfo(err);
  const code = info.errorCode || "";
  const status = info.httpStatus;
  const retryAfterMs = info.retryAfterSec != null && info.retryAfterSec > 0 ? info.retryAfterSec * 1000 : null;
  const retry = (queueReason, delayMs) => makeFailure(true, queueReason, info, info.errorCode, new Date(now.getTime() + delayMs));

  if (code === "ACTIVE_LIMIT") return retry("active_limit", Math.max(retryAfterMs ?? 60 * 1000, 15 * 1000));
  if (code === "RATE_LIMIT_EXCEEDED") return retry("rate_limit", Math.max(retryAfterMs ?? 60 * 1000, 5 * 1000));
  if (code === "DOWNLOAD_LIMIT_REACHED") return retry("host_limit", retryAfterMs ?? DAILY_LIMIT_DELAY_MS);
  if (code === "COOLDOWN_LIMIT") return retry("cooldown", retryAfterMs ?? DAILY_LIMIT_DELAY_MS);
  if (code === "NEW_ACCOUNT") return makeFailure(false, null, info, info.errorCode);
  if (code === "MONTHLY_LIMIT" || code === "DAILY_BANDWIDTH_LIMIT_EXCEEDED" || code === "AIRLOCK_LIMIT_REACHED") {
    return makeFailure(false, null, info, info.errorCode);
  }
  if (code === "DUPLICATE_ITEM" || code === "FILE_BUFFER_GONE") {
    return makeFailure(false, null, info, info.errorCode);
  }
  if (status === 429) return retry("rate_limit", Math.max(retryAfterMs ?? 60 * 1000, 5 * 1000));
  if (status != null && status >= 400 && status < 500 && status !== 408) {
    return makeFailure(false, null, info, info.errorCode);
  }
  // 5xx, timeout, red o 408 → reintentos con backoff y tope.
  if (attempt >= CREATE_TRANSIENT_DELAYS_SEC.length) {
    return makeFailure(false, null, info, info.errorCode);
  }
  const delaySec = CREATE_TRANSIENT_DELAYS_SEC[Math.min(Math.max(attempt - 1, 0), CREATE_TRANSIENT_DELAYS_SEC.length - 1)];
  return retry("transient", delaySec * 1000);
}

// Decide qué hacer cuando falla requestdl con la descarga ya terminada en TorBox.
function classifyLinkFailure(err, attempt = 1, now = new Date(), job = {}) {
  const info = errorInfo(err);
  const status = info.httpStatus;
  const retryAfterMs = info.retryAfterSec != null && info.retryAfterSec > 0 ? info.retryAfterSec * 1000 : null;
  const hardStatus = status === 400 || status === 401 || status === 403 || status === 409 || status === 410 || status === 422;
  if (hardStatus) return makeFailure(false, null, info, info.errorCode);

  const deadline = job.linkDeadlineAt ? new Date(job.linkDeadlineAt).getTime() : null;
  if (deadline != null && Number.isFinite(deadline) && now.getTime() >= deadline) {
    return makeFailure(false, null, info, info.errorCode || "LINK_TIMEOUT");
  }

  const delaySec = LINK_RETRY_DELAYS_SEC[Math.min(Math.max(attempt - 1, 0), LINK_RETRY_DELAYS_SEC.length - 1)];
  const delayMs = Math.max(delaySec * 1000, retryAfterMs ?? 0);
  return makeFailure(true, "link", info, info.errorCode, new Date(now.getTime() + delayMs));
}

async function recordCreateFailure(db, job, failure, now = new Date()) {
  const attempt = (job.createAttempts || 0) + 1;
  const $set = {
    createAttempts: attempt,
    error: failure.error,
    errorCode: failure.errorCode || null,
    updatedAt: now
  };
  if (failure.retryable) {
    $set.state = "queued";
    $set.queueReason = failure.queueReason;
    $set.nextAttemptAt = failure.nextAttemptAt || now;
  } else {
    $set.state = "error";
    $set.queueReason = null;
    $set.nextAttemptAt = null;
    $set.done = true;
    $set.canRetry = !NO_RETRY_CODES.has(failure.errorCode);
    $set.completedAt = now;
  }
  pendingFileBuffers.delete(job._id);
  await db.updateOne({ _id: job._id }, { $set });
  return { ...job, ...$set };
}

// La descarga ya terminó en TorBox: pasa el job a "link_pending" (una sola vez) y fija la
// ventana de 24 h para conseguir el link.
async function markLinkPending(db, job, remote, now = new Date()) {
  const $set = {
    state: "link_pending",
    queueReason: "link",
    remoteId: remote?.id ?? job.remoteId,
    name: remote?.name || job.name || null,
    size: remote?.size ?? job.size ?? null,
    progress: 1,
    downloadSpeed: 0,
    eta: null,
    linkDeadlineAt: job.linkDeadlineAt ? new Date(job.linkDeadlineAt) : new Date(now.getTime() + LINK_RETRY_WINDOW_MS),
    updatedAt: now
  };
  if (job.type === "torrent" && remote?.hash) $set.hash = String(remote.hash).toLowerCase();
  await db.updateOne({ _id: job._id }, { $set });
  return { ...job, ...$set };
}

async function recordLinkFailure(db, job, failure, now = new Date()) {
  const attempt = (job.linkAttempts || 0) + 1;
  const $set = {
    linkAttempts: attempt,
    linkDeadlineAt: job.linkDeadlineAt ? new Date(job.linkDeadlineAt) : new Date(now.getTime() + LINK_RETRY_WINDOW_MS),
    error: failure.error,
    errorCode: failure.errorCode || null,
    updatedAt: now
  };
  if (failure.retryable) {
    $set.state = "link_pending";
    $set.queueReason = "link";
    $set.nextLinkAt = failure.nextAttemptAt || now;
  } else {
    $set.state = "error";
    $set.queueReason = null;
    $set.nextLinkAt = null;
    $set.done = true;
    $set.canRetry = true;
    $set.completedAt = now;
  }
  await db.updateOne({ _id: job._id }, { $set });
  return { ...job, ...$set };
}

async function markDone(db, jobId, extra = {}) {
  await db.updateOne(
    { _id: jobId },
    { $set: { done: true, completedAt: new Date(), updatedAt: new Date(), ...extra } }
  );
}

// Botón 🔁 Reintentar: rearma un job en error para que la cola/poller lo vuelva a intentar, o
// adelanta un job en cola que estaba esperando un límite largo (hoster/cooldown).
async function retryJob(db, job, now = new Date()) {
  if (!job) return null;
  const isError = job.state === "error" && job.canRetry === true;
  const isWaiting = !job.done && job.state === "queued" && Boolean(job.queueReason);
  if (!isError && !isWaiting) return null;
  const $set = {
    done: false,
    cancelled: false,
    completedAt: null,
    error: null,
    errorCode: null,
    canRetry: false,
    queueReason: null,
    updatedAt: now
  };
  if (job.remoteId != null) {
    $set.state = "link_pending";
    $set.linkAttempts = 0;
    $set.nextLinkAt = now;
    $set.linkDeadlineAt = new Date(now.getTime() + LINK_RETRY_WINDOW_MS);
  } else {
    $set.state = "queued";
    $set.createAttempts = 0;
    $set.nextAttemptAt = now;
  }
  await db.updateOne({ _id: job._id }, { $set });
  return { ...job, ...$set };
}

// Cancela un job: intenta borrarlo del lado de TorBox y, si funciona, lo marca como terminado
// (cancelado) en la DB. Si falla, no tocamos la DB — el poller lo sigue viendo activo y el
// usuario puede reintentar el botón. Si el job todavía no tiene remoteId (está en cola o falló
// muy al inicio), simplemente lo marcamos como cancelado, no hay nada que borrar en TorBox.
async function cancelJob(db, job) {
  if (job.remoteId != null && job.state !== "cancelled") {
    if (job.type === "web") await torbox.controlWebDownload(job.remoteId, "delete");
    else await torbox.controlTorrent(job.remoteId, "delete");
  }
  pendingFileBuffers.delete(job._id);
  await markDone(db, job._id, {
    cancelled: true,
    state: "cancelled",
    queueReason: null,
    nextAttemptAt: null,
    nextLinkAt: null
  });
}

// ─── Matching job <-> torrent/descarga-web ────────────────────────────────────

function pickState(remote) {
  return remote.download_state || remote.status || remote.state || "downloading";
}

function remoteState(remote) {
  return String(remote?.download_state || remote?.status || remote?.state || "").trim().toLowerCase();
}

function isRemoteFailed(remote) {
  if (!remote) return false;
  const state = remoteState(remote);
  return state === "missing" || state === "expired" || state === "reported missing" || state === "error" || state.startsWith("failed");
}

// OJO: para webdl, "processing"/"download_present" no significa terminado (nos pasó: se pedía el
// link mientras TorBox seguía procesando y daba 404 hasta rendirse). Solo completed/cached.
function isRemoteFinished(remote, type = "torrent") {
  if (!remote) return false;
  if (isRemoteFailed(remote)) return false;
  if (remote.download_present === false) return false;
  const state = remoteState(remote);
  if (type === "web") {
    return state === "completed" || state === "cached";
  }
  if (state === "completed" || state === "cached" || state === "seeding" || state.startsWith("uploading")) return true;
  if (remote.download_finished === true) return true;
  return !state && typeof remote.progress === "number" && remote.progress >= 1;
}

// Busca, dentro de la lista completa de /mylist (torrents o webdl según job.type), el item que
// corresponde a este job — primero por remoteId (si ya lo tenemos), si no por hash (torrents,
// cubre el caso DUPLICATE_ITEM, donde nunca nos dieron un id directamente) o por URL original
// (webdl, por si el id no se guardó).
function matchRemote(job, list) {
  if (!Array.isArray(list)) return null;

  if (job.remoteId != null) {
    const byId = list.find(t => String(t.id) === String(job.remoteId));
    if (byId) return byId;
  }

  if (job.type === "torrent" && job.hash) {
    const byHash = list.find(t => (t.hash || "").toLowerCase() === job.hash);
    if (byHash) return byHash;
  }

  if (job.type === "web" && job.magnet) {
    const byUrl = list.find(t => t.original_url && String(t.original_url) === String(job.magnet));
    if (byUrl) return byUrl;
  }

  return null;
}

// Pide el link a TorBox. Si hay un solo archivo usa file_id; si hay varios (o ninguno todavía)
// pide un zip (`zip_link` es obligatorio cuando no mandas file_id).
async function requestDownloadUrl(job, remote) {
  const files = Array.isArray(remote?.files) ? remote.files : [];
  const single = files.length === 1 && files[0]?.id != null;
  if (job.type === "web") {
    return single
      ? torbox.requestWebDownloadLink({ webId: remote.id, fileId: files[0].id })
      : torbox.requestWebDownloadLink({ webId: remote.id, zip: true });
  }
  return single
    ? torbox.requestDownloadLink({ torrentId: remote.id, fileId: files[0].id })
    : torbox.requestDownloadLink({ torrentId: remote.id, zip: true });
}

// ─── Formato ──────────────────────────────────────────────────────────────────

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

function formatSpeed(bytesPerSec) {
  const n = Number(bytesPerSec);
  if (!n || n <= 0) return "—";
  return `${formatBytes(n)}/s`;
}

function formatETA(seconds) {
  const n = Number(seconds);
  if (!n || n <= 0 || !Number.isFinite(n)) return "—";
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = Math.floor(n % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

// Mismo estilo que lib/readathon.js / voting.js: bloques llenos + vacíos.
function progressBar(fraction, width = 20) {
  const pct = Math.max(0, Math.min(1, Number(fraction) || 0));
  const filled = Math.round(pct * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

function discordTime(dateLike, style = "R") {
  if (!dateLike) return null;
  const ms = new Date(dateLike).getTime();
  if (!Number.isFinite(ms)) return null;
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

const STATE_LABELS = {
  starting: "🟡 Iniciando...",
  queued: "⏳ En cola",
  downloading: "⬇️ Descargando",
  processing: "⚙️ Procesando en TorBox",
  metadl: "🔍 Obteniendo metadata",
  checkingresumedata: "🔄 Verificando datos",
  unpacking: "📦 Desempaquetando",
  decrypting: "🔓 Descifrando",
  validating: "🔄 Validando",
  transcoding: "🎞️ Transcodificando",
  "stalled (no seeds)": "⚠️ Sin semillas",
  paused: "⏸️ Pausado",
  uploading: "📤 Sembrando (completo)",
  completed: "✅ Completo",
  cached: "⚡ En caché (completo)",
  expired: "⌛ Expirado en TorBox",
  missing: "⚠️ Ya no está en TorBox"
};

const STATE_COLORS = {
  starting: 0xF59E0B,
  queued: 0xF59E0B,
  downloading: 0x3B82F6,
  processing: 0x3B82F6,
  metadl: 0xF59E0B,
  checkingresumedata: 0xF59E0B,
  unpacking: 0xF59E0B,
  decrypting: 0xF59E0B,
  validating: 0xF59E0B,
  transcoding: 0xF59E0B,
  "stalled (no seeds)": 0xEF4444,
  paused: 0x6B7280,
  expired: 0xEF4444,
  missing: 0xEF4444,
  error: 0xED4245
};

const QUEUE_REASON_TEXT = {
  active_limit: "Esperando un lugar libre en TorBox (el plan tiene un límite de descargas activas).",
  rate_limit: "TorBox limitó las peticiones temporalmente.",
  host_limit: "TorBox agotó el límite diario de descargas para este hoster (se reinicia en 24 h).",
  cooldown: "La cuenta de TorBox está en cooldown de descargas.",
  transient: "TorBox falló temporalmente al crear la descarga."
};

function stateLabel(state) {
  const key = String(state || "").toLowerCase();
  return STATE_LABELS[key] || `⬇️ ${state}`;
}

function stateColor(state) {
  const key = String(state || "").toLowerCase();
  return STATE_COLORS[key] ?? 0x3B82F6;
}

function describeErrorCode(code) {
  return code ? (ERROR_HINTS[code] || null) : null;
}

// ─── Embeds (data plana, sin discord.js) ───────────────────────────────────────

function buildJobEmbedData(job) {
  const title = truncate(job.name || "Link en proceso...", 256);
  const state = job.state || "starting";
  const sourceLabel = job.type === "web" ? "🌐 Link" : job.fileName ? "📄 .torrent" : "🧲 Torrent";
  const baseFields = [
    { name: "Tipo", value: sourceLabel, inline: true },
    { name: "Subido por", value: job.username, inline: true }
  ];

  if (state === "error") {
    const hint = describeErrorCode(job.errorCode);
    const detail = job.error ? truncate(job.error, 300) : null;
    const lines = [hint || "No se pudo completar la descarga."];
    if (detail && detail !== hint) lines.push(`\`${detail}\``);
    if (job.canRetry) lines.push("Puedes reintentar con el botón **🔁 Reintentar**.");
    return {
      color: STATE_COLORS.error,
      title: `❌ ${title}`,
      description: lines.join("\n"),
      fields: baseFields,
      footer: "TorBox"
    };
  }

  if (state === "queued" || state === "starting") {
    const reason = job.queueReason || null;
    const lines = [reason ? QUEUE_REASON_TEXT[reason] || QUEUE_REASON_TEXT.transient : "En cola para enviarse a TorBox..."];
    const when = discordTime(job.nextAttemptAt);
    if (reason && when) lines.push(`Reintento automático ${when}.`);
    if (reason && job.error) lines.push(`\`${truncate(job.error, 200)}\``);
    return {
      color: STATE_COLORS.queued,
      title: `${reason ? "⏳" : "🟡"} ${title}`,
      description: lines.join("\n"),
      fields: baseFields,
      footer: "TorBox"
    };
  }

  if (state === "link_pending") {
    const lines = ["TorBox ya terminó la descarga — generando el link de descarga..."];
    const when = discordTime(job.nextLinkAt);
    if (job.linkAttempts > 0) {
      lines.push(`Intento ${job.linkAttempts + 1}${when ? ` · reintento ${when}` : ""}.`);
    }
    if (job.error) lines.push(`Último error: \`${truncate(job.error, 160)}\``);
    return {
      color: STATE_COLORS.starting,
      title: `⏳ ${title}`,
      description: lines.join("\n"),
      fields: baseFields,
      footer: "TorBox"
    };
  }

  const pct = Math.round((job.progress || 0) * 100);
  const fields = [
    { name: "Tipo", value: sourceLabel, inline: true },
    { name: "Estado", value: stateLabel(state), inline: true },
    { name: "Progreso", value: `${pct}%`, inline: true },
    { name: "Velocidad", value: formatSpeed(job.downloadSpeed), inline: true }
  ];
  if (job.size) fields.push({ name: "Tamaño", value: formatBytes(job.size), inline: true });
  if (job.eta) fields.push({ name: "ETA", value: formatETA(job.eta), inline: true });
  if (typeof job.seeders === "number") fields.push({ name: "Seeders", value: String(job.seeders), inline: true });
  fields.push({ name: "Subido por", value: job.username, inline: true });

  return {
    color: stateColor(state),
    title,
    description: `\`${progressBar(job.progress || 0)}\` ${pct}%`,
    fields,
    footer: "TorBox"
  };
}

function buildLinkPendingEmbedData(job, attempt, maxAttempts) {
  // Compatibilidad: antes el poller mandaba (job, attempt, maxAttempts) y se rendía tras N.
  // Ahora buildJobEmbedData ya arma el estado link_pending; esto queda como alias simple.
  return buildJobEmbedData({ ...job, state: "link_pending", linkAttempts: attempt ?? job.linkAttempts ?? 0 });
}

function buildFinishedEmbedData(job, downloadUrl) {
  const title = truncate(job.name || "Descarga completa", 256);

  if (!downloadUrl) {
    return {
      color: 0xED4245,
      title: `⚠️ ${title}`,
      description:
        "La descarga terminó en TorBox pero no se pudo generar el link. Pulsa **🔁 Reintentar** o revisa el dashboard de TorBox.",
      fields: [],
      footer: "TorBox"
    };
  }

  const fields = [
    { name: "📥 Descargar", value: `[${truncate(job.name || "Link de descarga", 200)}](${downloadUrl})`, inline: false }
  ];
  if (job.size) fields.push({ name: "Tamaño", value: formatBytes(job.size), inline: true });

  return {
    color: 0x57F287,
    title: `✅ ${title}`,
    url: downloadUrl,
    description: "La descarga terminó y ya está lista.",
    fields,
    footer: "TorBox · el link abre la descarga por 3 h; pulsa 🔗 Nuevo link si caduca"
  };
}

module.exports = {
  LINK_RETRY_WINDOW_MS,
  CREATE_TRANSIENT_DELAYS_SEC,
  LINK_RETRY_DELAYS_SEC,
  startJob,
  findActiveJobByHash,
  findActiveJobByValue,
  findActiveJobByFileKey,
  getActiveJobs,
  nextQueuedJob,
  setMessageId,
  updateJob,
  setDownloadUrl,
  updateJobFromRemote,
  createRemoteJob,
  classifyCreateFailure,
  classifyLinkFailure,
  recordCreateFailure,
  markLinkPending,
  recordLinkFailure,
  markDone,
  retryJob,
  cancelJob,
  isRemoteFailed,
  isRemoteFinished,
  matchRemote,
  requestDownloadUrl,
  describeErrorCode,
  buildJobEmbedData,
  buildLinkPendingEmbedData,
  buildFinishedEmbedData,
  _pendingFileBuffers: pendingFileBuffers
};
