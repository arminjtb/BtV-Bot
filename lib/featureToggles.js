const DOC_ID = "feature-toggles";

const FEATURE_DEFS = {
  logs: {
    label: "Espejo de logs del club",
    description: "Publica en el canal los nuevos logs del club (requiere /nt-api activo)."
  },
  personajes: {
    label: "Eventos de personajes",
    description: "Sortea el personaje diario, revisa el progreso del reto y anuncia resultados (requiere /nt-api activo)."
  }
};

const FEATURE_KEYS = Object.keys(FEATURE_DEFS);

const DEFAULT_FEATURE_VALUES = Object.freeze({
  logs: true,
  personajes: false
});

function defaultFeatures() {
  return Object.fromEntries(FEATURE_KEYS.map(key => [key, DEFAULT_FEATURE_VALUES[key] !== false]));
}

function freshState() {
  return {
    loaded: false,
    features: defaultFeatures(),
    disabledAt: {},
    logsSkipBefore: null,
    updatedAt: null,
    updatedBy: null
  };
}

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

let database = null;
let state = freshState();

function getSnapshot() {
  return {
    loaded: state.loaded,
    features: { ...state.features },
    disabledAt: { ...state.disabledAt },
    logsSkipBefore: state.logsSkipBefore,
    updatedAt: state.updatedAt,
    updatedBy: state.updatedBy
  };
}

async function load(db) {
  database = db || null;
  if (!database) {
    state = { ...freshState(), loaded: true };
    return getSnapshot();
  }

  const doc = await database.findOne({ _id: DOC_ID });
  const features = { ...defaultFeatures(), ...(doc?.features || {}) };
  for (const key of FEATURE_KEYS) {
    features[key] = typeof features[key] === "boolean" ? features[key] : DEFAULT_FEATURE_VALUES[key] !== false;
  }

  state = {
    loaded: true,
    features,
    disabledAt: { ...(doc?.disabledAt || {}) },
    logsSkipBefore: toDate(doc?.logsSkipBefore),
    updatedAt: doc?.updatedAt || null,
    updatedBy: doc?.updatedBy || null
  };
  return getSnapshot();
}

function isValidFeature(name) {
  return FEATURE_KEYS.includes(name);
}

function isEnabled(name) {
  if (!isValidFeature(name)) return false;
  return state.features[name] !== false;
}

async function setEnabled(name, enabled, { updatedBy = null } = {}) {
  if (!isValidFeature(name)) throw new Error(`Evento desconocido: ${name}`);

  const value = Boolean(enabled);
  const before = state.features[name] !== false;
  const now = new Date();

  if (before === value) {
    return { changed: false, enabled: value, resumeAfterMs: 0, logsSkipBefore: state.logsSkipBefore, state: getSnapshot() };
  }

  const disabledAt = { ...state.disabledAt };
  let resumeAfterMs = 0;
  let logsSkipBefore = state.logsSkipBefore;

  if (!value) {
    disabledAt[name] = now.toISOString();
  } else {
    const offAt = toDate(disabledAt[name]);
    if (offAt) resumeAfterMs = Math.max(0, now.getTime() - offAt.getTime());
    delete disabledAt[name];
    if (name === "logs") logsSkipBefore = now;
  }

  const features = { ...state.features, [name]: value };
  const next = { features, disabledAt, logsSkipBefore, updatedAt: now, updatedBy };

  if (database) {
    await database.updateOne(
      { _id: DOC_ID },
      {
        $set: {
          kind: "featureToggles",
          features,
          disabledAt,
          logsSkipBefore: logsSkipBefore || null,
          updatedAt: now,
          updatedBy
        },
        $setOnInsert: { createdAt: now }
      },
      { upsert: true }
    );
  }

  state = { ...state, ...next };
  return { changed: true, enabled: value, resumeAfterMs, logsSkipBefore, state: getSnapshot() };
}

function getLogsSkipBefore() {
  return state.logsSkipBefore ? new Date(state.logsSkipBefore) : null;
}

export default {
  DOC_ID,
  FEATURE_DEFS,
  FEATURE_KEYS,
  load,
  isEnabled,
  setEnabled,
  getLogsSkipBefore,
  getSnapshot
};
