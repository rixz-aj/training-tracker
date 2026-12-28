// Load, save, export and import. Everything lives in one versioned object.

const KEY = 'training-tracker';
const VERSION = 2;

const blank = (startDate) => ({
  app: KEY,
  version: VERSION,
  settings: { startDate, steps: {} },
  sessions: [], // each holds its own prescribed sets, caps and pain flags
  weights: {}, // date -> kg
  decisions: [], // dated: gate switches, easy weeks, calorie edits, dismissed notes
  lastExport: null,
});

// Version 1 kept one RPE per exercise, for its last set.
function upgrade(x) {
  if (x?.version !== 1) return x;
  for (const s of x.sessions) {
    for (const e of Object.values(s.slots)) {
      const last = e.sets.filter((set) => set.done).at(-1) ?? e.sets.at(-1);
      for (const set of e.sets) set.rpe = set === last ? e.rpe : null;
      delete e.rpe;
    }
  }
  x.version = 2;
  return x;
}

export function load(startDate) {
  const raw = localStorage.getItem(KEY);
  if (!raw) return { state: blank(startDate), damaged: false };
  try {
    const saved = JSON.parse(raw);
    if (saved?.version === 1) localStorage.setItem(KEY + '-v1', raw); // kept in case the upgrade is wrong
    const state = upgrade(saved);
    if (!problemWith(state)) return { state, damaged: false };
  } catch { /* fall through */ }
  localStorage.setItem(KEY + '-damaged', raw); // never throw the only copy away
  return { state: blank(startDate), damaged: true };
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

// ---------- Validation ----------

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isNumber = (x, min, max) => typeof x === 'number' && x >= min && x <= max;
const isDate = (x) => {
  if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(x)) return false;
  const d = new Date(x + 'T00:00:00Z');
  return !Number.isNaN(+d) && d.toISOString().startsWith(x);
};
const isSet = (s) => isObject(s) && typeof s.done === 'boolean' && isNumber(s.reps, 0, 999) &&
  (s.rpe === null || isNumber(s.rpe, 1, 10)) &&
  (isNumber(s.load, 0, 9999) || (s.load === null && !s.done));
const isEntry = (e) => isObject(e) && isNumber(e.prescribed, 1, 20) && isNumber(e.cap, 1, 10) &&
  typeof e.pain === 'boolean' &&
  Array.isArray(e.sets) && e.sets.every(isSet);
const isSession = (s) => isObject(s) && isNumber(s.id, 0, Infinity) && isDate(s.date) &&
  ['mon', 'tue', 'thu', 'fri', 'sat'].includes(s.day) && Number.isInteger(s.week) &&
  ['return', 'build', 'push'].includes(s.phase) && typeof s.easy === 'boolean' &&
  typeof s.finished === 'boolean' && isObject(s.slots) && Object.values(s.slots).every(isEntry);
const isDecision = (d) => isObject(d) && isDate(d.date) && (
  (d.type === 'gate' && ['main', 'chest'].includes(d.gate) && ['auto', 'on', 'off'].includes(d.value)) ||
  (d.type === 'easy' && ['accept', 'decline'].includes(d.value)) ||
  (d.type === 'calories' && isNumber(d.value, 500, 9999)) ||
  (d.type === 'dismiss' && typeof d.key === 'string'));

// Returns a sentence describing the problem, or null if the data is sound.
export function problemWith(x) {
  if (!isObject(x) || x.app !== KEY) return 'This is not a training tracker export.';
  if (x.version !== VERSION) return 'This export comes from a different version of the app.';
  if (!isObject(x.settings) || !isDate(x.settings.startDate) || !isObject(x.settings.steps) ||
    !Object.values(x.settings.steps).every((n) => isNumber(n, 0.05, 100))) return 'The settings in this file are damaged.';
  if (!Array.isArray(x.sessions) || !x.sessions.every(isSession) ||
    new Set(x.sessions.map((s) => s.id)).size !== x.sessions.length) return 'A session in this file is damaged.';
  if (!isObject(x.weights) || !Object.entries(x.weights).every(([d, kg]) => isDate(d) && isNumber(kg, 20, 400))) {
    return 'A weigh-in in this file is damaged.';
  }
  if (!Array.isArray(x.decisions) || !x.decisions.every(isDecision)) return 'The history in this file is damaged.';
  if (x.lastExport !== null && !isDate(x.lastExport)) return 'The export date in this file is damaged.';
  return null;
}

// ---------- Files ----------

// Resolves to true once the file has been handed over, false if the user cancelled.
export async function exportFile(state, today) {
  const text = JSON.stringify({ ...state, lastExport: today }, null, 1);
  const file = new File([text], `training-${today}.json`, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

export async function readImport(file) {
  let state;
  try {
    state = upgrade(JSON.parse(await file.text()));
  } catch {
    return { problem: 'This file could not be read.' };
  }
  const problem = problemWith(state);
  return problem ? { problem } : { state };
}
