import { setTimeout as sleep } from "node:timers/promises";
import torbox from "../lib/torbox.js";
import torboxDownloads from "../lib/torboxDownloads.js";
import { toEmbed, componentsForJob, buildFinishedRow } from "../lib/torboxUi.js";

const POLL_MS = 7 * 1000;
// Separación entre creaciones para no ráfaguear a TorBox (su límite de creación es por hora,
// pero varios links seguidos disparaban 429 seguidos). Se puede bajar con env para pruebas.
const CREATE_SPACING_MS = (() => {
  const raw = Number(process.env.TORBOX_CREATE_SPACING_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 2500;
})();
const MAX_CREATES_PER_TICK = 4;
const RENDER_CACHE_LIMIT = 500;

let lastCreateAt = 0;
let queuePausedUntil = 0;
const rendered = new Map(); // "jobId:messageId" → última tarjeta pintada (evita edits repetidos)

function trimRenderCache() {
  while (rendered.size > RENDER_CACHE_LIMIT) {
    const first = rendered.keys().next().value;
    rendered.delete(first);
  }
}

function embedSignature(job, embedData, components) {
  return JSON.stringify([embedData, components.map(row => row.toJSON())]);
}

async function fetchChannel(client, job) {
  return client.channels.fetch(job.channelId).catch(() => null);
}

// Edita la tarjeta del job; si el mensaje ya no existe, la vuelve a publicar.
async function refreshJobMessage(client, job, { force = false } = {}) {
  const channel = await fetchChannel(client, job);
  if (!channel?.isTextBased?.()) return;

  const embedData = torboxDownloads.buildJobEmbedData(job);
  const components = componentsForJob(job);
  const sig = embedSignature(job, embedData, components);
  const cacheKey = `${job._id}:${job.messageId || ""}`;
  if (!force && rendered.get(cacheKey) === sig) return;

  const embed = toEmbed(embedData);
  const message = job.messageId ? await channel.messages.fetch(job.messageId).catch(() => null) : null;

  if (message) {
    await message.edit({ embeds: [embed], components }).catch(() => {});
    rendered.set(cacheKey, sig);
    trimRenderCache();
    return;
  }

  // El mensaje original se borró a mano o algo falló al mandarlo — lo re-creamos.
  const sent = await channel.send({ embeds: [embed], components }).catch(() => null);
  if (sent) {
    await torboxDownloads.setMessageId(client.db, job._id, sent.id);
    rendered.set(`${job._id}:${sent.id}`, sig);
    trimRenderCache();
  }
}

async function deleteJobMessage(client, job) {
  if (!job.messageId) return;
  const channel = await fetchChannel(client, job);
  const message = channel?.messages ? await channel.messages.fetch(job.messageId).catch(() => null) : null;
  if (message) await message.delete().catch(() => {});
  rendered.delete(`${job._id}:${job.messageId}`);
}

// Publica (o reemplaza) la tarjeta de un job con mención al usuario: se usa al terminar con
// éxito y al fallar definitivamente.
async function postJobCard(client, job, embedData, components) {
  const channel = await fetchChannel(client, job);
  if (!channel?.isTextBased?.()) return null;
  const sent = await channel.send({
    content: `<@${job.userId}>`,
    embeds: [toEmbed(embedData)],
    components
  }).catch(() => null);
  return sent;
}

async function announceFinished(client, job, downloadUrl, remote) {
  const db = client.db;
  await deleteJobMessage(client, job);

  const updated = await torboxDownloads.updateJobFromRemote(db, job, remote);
  const embedData = torboxDownloads.buildFinishedEmbedData(updated, downloadUrl);
  const sent = await postJobCard(client, job, embedData, [buildFinishedRow(job._id)]);

  await torboxDownloads.markDone(db, job._id, {
    state: "completed",
    downloadUrl,
    linkGeneratedAt: new Date(),
    finishedMessageId: sent?.id || null,
    ...(sent ? { messageId: sent.id } : {}),
    error: null,
    errorCode: null,
    queueReason: null,
    nextLinkAt: null,
    canRetry: false
  });
}

// Reemplaza la tarjeta de progreso por una de error con mención y (si aplica) botón Reintentar.
async function announceJobError(client, job) {
  await deleteJobMessage(client, job);
  const embedData = torboxDownloads.buildJobEmbedData(job);
  const sent = await postJobCard(client, job, embedData, componentsForJob(job));
  if (sent) {
    await torboxDownloads.updateJob(client.db, job._id, { messageId: sent.id, finishedMessageId: null });
  }
}

function requestLink(job, remote) {
  return torboxDownloads.requestDownloadUrl(job, remote);
}

// Pide una versión fresca del item individual en vez de confiar en el snapshot de /mylist.
async function fetchFreshRemote(job, fallback) {
  try {
    const fresh = job.type === "web"
      ? await torbox.getWebDownloadList({ id: fallback.id, bypassCache: true })
      : await torbox.getTorrentList({ id: fallback.id, bypassCache: true });
    const item = Array.isArray(fresh) ? fresh[0] : fresh;
    return item || fallback;
  } catch {
    return fallback;
  }
}

// La descarga ya terminó en TorBox. Pide el link; si falla, reintenta con backoff (15 s → 15 min)
// durante hasta 24 h, en lugar de rendirse al primer minuto como antes.
export async function tryFinalizeJob(client, job, remote) {
  const db = client.db;
  const now = new Date();
  const wasPending = job.state === "link_pending";
  const pendingJob = wasPending && job.linkDeadlineAt
    ? job
    : await torboxDownloads.markLinkPending(db, job, remote, now);

  if (!wasPending) await refreshJobMessage(client, pendingJob, { force: true });

  const nextAt = pendingJob.nextLinkAt ? new Date(pendingJob.nextLinkAt).getTime() : 0;
  if (nextAt > now.getTime()) return;

  let fresh = remote;
  if (!Array.isArray(remote?.files) || remote.files.length === 0) {
    fresh = await fetchFreshRemote(pendingJob, remote);
  }

  let downloadUrl = null;
  let lastErr = null;
  try {
    downloadUrl = await requestLink(pendingJob, fresh);
  } catch (err) {
    lastErr = err;
    console.error("[torboxPoller] Error pidiendo link de descarga:", err?.message || err);
  }

  if (downloadUrl) {
    await announceFinished(client, pendingJob, downloadUrl, fresh);
    return;
  }

  const attempt = (pendingJob.linkAttempts || 0) + 1;
  const failure = torboxDownloads.classifyLinkFailure(lastErr, attempt, new Date(), pendingJob);
  const updated = await torboxDownloads.recordLinkFailure(db, pendingJob, failure, new Date());
  if (failure.retryable) {
    await refreshJobMessage(client, updated, { force: true });
  } else {
    console.error(`[torboxPoller] Link de descarga agotado para ${pendingJob._id}: ${failure.error}`);
    await announceJobError(client, updated);
  }
}

const STALE_JOB_MS = 7 * 24 * 60 * 60 * 1000;

export async function pollJobs(client) {
  const db = client.db;
  if (!db || !torbox.isConfigured()) return;

  const jobs = await torboxDownloads.getActiveJobs(db);
  if (jobs.length === 0) return;

  const fresh = [];
  for (const job of jobs) {
    const createdMs = new Date(job.createdAt).getTime();
    if (Number.isFinite(createdMs) && Date.now() - createdMs > STALE_JOB_MS) {
      // Jobs viejos que quedaron colgados de versiones anteriores: cerrarlos sin avisar/pingar.
      await torboxDownloads.updateJob(db, job._id, {
        done: true,
        state: "error",
        canRetry: false,
        error: "Cerrado automáticamente: tenía más de 7 días.",
        errorCode: "STALE",
        queueReason: null,
        nextAttemptAt: null,
        nextLinkAt: null,
        completedAt: new Date()
      }).catch(() => {});
      continue;
    }
    if (job.state === "error") continue;
    fresh.push(job);
  }

  const remoteJobs = fresh.filter(j => j.state !== "queued" && j.state !== "starting");
  if (remoteJobs.length === 0) return;

  const torrentJobs = remoteJobs.filter(j => j.type !== "web");
  const webJobs = remoteJobs.filter(j => j.type === "web");

  let torrentList = [];
  let webList = [];
  let torrentListOk = false;
  let webListOk = false;

  if (torrentJobs.length) {
    try {
      const list = await torbox.getTorrentList({ bypassCache: true });
      torrentList = Array.isArray(list) ? list : list ? [list] : [];
      torrentListOk = true;
    } catch (err) {
      console.error("[torboxPoller] Error listando torrents:", err.message);
    }
  }

  if (webJobs.length) {
    try {
      const list = await torbox.getWebDownloadList({ bypassCache: true });
      webList = Array.isArray(list) ? list : list ? [list] : [];
      webListOk = true;
    } catch (err) {
      console.error("[torboxPoller] Error listando descargas web:", err.message);
    }
  }

  for (const job of remoteJobs) {
    const list = job.type === "web" ? webList : torrentList;
    const listOk = job.type === "web" ? webListOk : torrentListOk;
    const remote = torboxDownloads.matchRemote(job, list);

    if (!remote) {
      // Si ya tenía remoteId y la lista cargó bien pero no está, la borraron/expiró en TorBox.
      const createdAgo = Date.now() - new Date(job.createdAt).getTime();
      const gone = listOk && job.remoteId != null && (job.state === "link_pending" || createdAgo > 10 * 60 * 1000);
      if (gone) {
        const now = new Date();
        const updated = {
          ...job,
          state: "error",
          done: true,
          canRetry: false,
          error: "TorBox ya no tiene esta descarga (probablemente expiró o se borró). Vuelve a subirla.",
          errorCode: "ITEM_GONE",
          queueReason: null,
          nextLinkAt: null,
          completedAt: now,
          updatedAt: now
        };
        await torboxDownloads.updateJob(db, job._id, {
          state: updated.state,
          done: true,
          canRetry: false,
          error: updated.error,
          errorCode: updated.errorCode,
          queueReason: null,
          nextLinkAt: null,
          completedAt: now
        });
        await announceJobError(client, updated).catch(err =>
          console.error("[torboxPoller] Error anunciando desaparición:", err?.message || err)
        );
      }
      continue; // todavía no aparece en /mylist (recién creado) — se resuelve solo
    }

    if (torboxDownloads.isRemoteFailed(remote)) {
      const now = new Date();
      const state = torboxDownloads.pickState(remote);
      const error = remote.error ? String(remote.error) : `TorBox marcó la descarga como fallida (${state}).`;
      const updated = {
        ...job,
        ...jobFieldsFromRemote(job, remote),
        state: "error",
        done: true,
        canRetry: false,
        error,
        errorCode: "REMOTE_FAILED",
        queueReason: null,
        nextLinkAt: null,
        completedAt: now,
        updatedAt: now
      };
      await torboxDownloads.updateJob(db, job._id, {
        ...jobFieldsFromRemote(job, remote),
        state: updated.state,
        done: true,
        canRetry: false,
        error,
        errorCode: updated.errorCode,
        queueReason: null,
        nextLinkAt: null,
        completedAt: now
      });
      await announceJobError(client, updated).catch(err =>
        console.error("[torboxPoller] Error anunciando fallo remoto:", err?.message || err)
      );
      continue;
    }

    if (torboxDownloads.isRemoteFinished(remote, job.type)) {
      await tryFinalizeJob(client, job, remote).catch(err =>
        console.error("[torboxPoller] Error finalizando job:", err?.message || err)
      );
      continue;
    }

    const updatedJob = await torboxDownloads.updateJobFromRemote(db, job, remote);
    await refreshJobMessage(client, updatedJob).catch(err =>
      console.error("[torboxPoller] Error actualizando embed:", err?.message || err)
    );
  }
}

function jobFieldsFromRemote(job, remote) {
  const fields = {
    remoteId: remote.id ?? job.remoteId,
    name: remote.name || job.name || null,
    size: remote.size ?? job.size ?? null,
    progress: typeof remote.progress === "number" ? remote.progress : job.progress
  };
  if (job.type === "torrent") fields.hash = (remote.hash || job.hash || "").toLowerCase() || null;
  return fields;
}

// Cola de creación: un job a la vez, con separación corta, respetando los límites de TorBox
// (ACTIVE_LIMIT, RATE_LIMIT_EXCEEDED, DOWNLOAD_LIMIT_REACHED, 5xx con backoff...).
export async function processQueue(client) {
  const db = client.db;
  if (!db || !torbox.isConfigured()) return;
  if (Date.now() < queuePausedUntil) return;

  for (let i = 0; i < MAX_CREATES_PER_TICK; i++) {
    const job = await torboxDownloads.nextQueuedJob(db, new Date());
    if (!job) return;

    const wait = lastCreateAt + CREATE_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    if (Date.now() < queuePausedUntil) return;

    lastCreateAt = Date.now();
    const result = await torboxDownloads.createRemoteJob(db, job);

    if (result.ok) {
      await refreshJobMessage(client, result.job, { force: true }).catch(err =>
        console.error("[torboxPoller] Error actualizando embed:", err?.message || err)
      );
      continue;
    }

    const attempt = (job.createAttempts || 0) + 1;
    const failure = torboxDownloads.classifyCreateFailure(result.error, attempt, new Date());
    const updated = await torboxDownloads.recordCreateFailure(db, job, failure);

    if (!failure.retryable) {
      console.error(`[torboxPoller] No se pudo crear ${job._id}: ${failure.error}`);
      await announceJobError(client, updated).catch(err =>
        console.error("[torboxPoller] Error anunciando fallo:", err?.message || err)
      );
      continue;
    }

    await refreshJobMessage(client, updated, { force: true }).catch(err =>
      console.error("[torboxPoller] Error actualizando embed:", err?.message || err)
    );

    if (failure.queueReason === "active_limit" || failure.queueReason === "rate_limit"
      || failure.queueReason === "host_limit" || failure.queueReason === "cooldown") {
      // Pausar el resto de la cola para no seguir chocando con el mismo límite.
      const until = updated.nextAttemptAt ? new Date(updated.nextAttemptAt).getTime() : Date.now() + 30000;
      queuePausedUntil = Math.min(until, Date.now() + 10 * 60 * 1000);
      return;
    }
  }
}

export function _resetQueueState() {
  lastCreateAt = 0;
  queuePausedUntil = 0;
  rendered.clear();
}

// Un botón Reintentar manual debe saltarse la pausa de la cola (p.ej. tras un límite de hoster).
export function wakeQueue() {
  queuePausedUntil = 0;
  lastCreateAt = 0;
}

export default {
  name: "clientReady",
  once: true,

  execute(client) {
    if (client.torboxPoller) return;

    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        await pollJobs(client);
        await processQueue(client);
      } catch (err) {
        console.error("[torboxPoller] Error:", err?.message || err);
      } finally {
        running = false;
      }
    };

    client.torboxPoller = setInterval(run, POLL_MS);
    setTimeout(run, 5000);
    console.log("[torboxPoller] Started.");
  }
};
