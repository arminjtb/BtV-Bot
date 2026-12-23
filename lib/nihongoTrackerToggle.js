// Interruptor global para todo lo que hable con la API de nihongotracker.app.
// Por defecto está APAGADO en una instalación nueva, pero el estado se guarda en Mongo
// y se recuerda entre reinicios.
// Es CommonJS a propósito para poder importarlo tanto con require() como con import.

const DOC_ID = "nt-api-toggle";
let enabled = false;
let database = null;
let state = { loaded: false, updatedAt: null, updatedBy: null };

// Slash commands que usan la API de NihongoTracker (directa o indirectamente).
const API_COMMANDS = new Set([
  "log",
  "borrar-log",
  "media",
  "ranking",
  "voting",
  "sync-inmersion",
  "link",
  "readathon",
  "reto-prueba",
  "obras-disponibles"
]);

// Botones / menús que pertenecen a esos comandos.
const API_BUTTON_IDS = ["log_delete:", "voting_refresh"];
const API_SELECT_PREFIXES = ["ranking_period:", "ranking_page:", "obrasdisponibles_page"];

const DISABLED_MESSAGE =
  "🔌 La conexión con NihongoTracker está **desactivada** en este momento. " +
  "Un administrador puede activarla con `/nt-api`.";

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getSnapshot() {
  return {
    loaded: state.loaded,
    enabled,
    updatedAt: state.updatedAt,
    updatedBy: state.updatedBy
  };
}

async function load(db) {
  database = db || null;
  if (!database) {
    enabled = false;
    state = { loaded: true, updatedAt: null, updatedBy: null };
    return getSnapshot();
  }
  const doc = await database.findOne({ _id: DOC_ID });
  enabled = doc?.enabled === true;
  state = {
    loaded: true,
    updatedAt: toDate(doc?.updatedAt),
    updatedBy: doc?.updatedBy || null
  };
  return getSnapshot();
}

async function save({ updatedBy = null } = {}) {
  const now = new Date();
  state = { loaded: true, updatedAt: now, updatedBy };
  if (!database || typeof database.updateOne !== "function") return getSnapshot();
  await database.updateOne(
    { _id: DOC_ID },
    {
      $set: { kind: "ntApiToggle", enabled, updatedAt: now, updatedBy },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
  return getSnapshot();
}

async function setEnabledPersisted(value, options = {}) {
  const before = enabled;
  enabled = Boolean(value);
  await save(options);
  return { changed: before !== enabled, before, enabled, state: getSnapshot() };
}

function setEnabled(value) {
  enabled = Boolean(value);
  return enabled;
}

function toggle() {
  enabled = !enabled;
  return enabled;
}

module.exports = {
  DOC_ID,
  load,
  getSnapshot,
  setEnabled,
  setEnabledPersisted,
  toggle,
  save,
  isEnabled: () => enabled,
  // Red de seguridad para las funciones de lib que hacen requests: lanza si está apagado.
  assertEnabled: () => {
    if (!enabled) throw new Error("NihongoTracker desactivado (/nt-api)");
  },

  isApiCommand: (name) => API_COMMANDS.has(name),
  isApiButton: (customId) =>
    API_BUTTON_IDS.some(id => customId === id || customId.startsWith(id)),
  isApiSelect: (customId) =>
    API_SELECT_PREFIXES.some(prefix => customId.startsWith(prefix)),

  DISABLED_MESSAGE,
  API_COMMANDS
};
