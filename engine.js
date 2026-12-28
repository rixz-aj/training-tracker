// Pure functions only: no DOM, no storage, no clock. Dates are 'YYYY-MM-DD' strings passed in.

const DAY_MS = 86400000;
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const EPS = 1e-6;
const round = (n) => Math.round(n * 1000) / 1000;

// ---------- Dates ----------

const ms = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export const addDays = (d, n) => new Date(ms(d) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((ms(to) - ms(from)) / DAY_MS);
export const weekday = (d) => WEEKDAYS[new Date(ms(d)).getUTCDay()];
export const mondayOf = (d) => addDays(d, -((new Date(ms(d)).getUTCDay() + 6) % 7));
export const weekNumber = (startDate, d) => Math.floor(daysBetween(mondayOf(startDate), d) / 7) + 1;
export const weekStart = (startDate, week) => addDays(mondayOf(startDate), (week - 1) * 7);

// ---------- Phases, caps and set counts ----------

export const LAST_WEEK = 12;
export const phaseOf = (week) => (week <= 2 ? 'return' : week <= 6 ? 'build' : 'push');
export const capFor = (slot, phase) => (phase === 'return' ? 7 : 9) + (slot.type === 'isolation' ? 1 : 0);

export function setsFor(slot, phase, gates) {
  if (phase === 'return') return slot.sets[0];
  return slot.sets[phase === 'push' && gates[slot.gate] ? 2 : 1];
}

// ---------- Logs ----------

const byTime = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);
export const sorted = (sessions) => [...sessions].sort(byTime);
export const sessionsBefore = (sessions, s) => sessions.filter((x) => byTime(x, s) < 0);
const ticked = (entry) => entry.sets.filter((s) => s.done);

// Entries that count towards targets and trends: finished, not easy, not skipped. Oldest first.
function history(slotId, sessions) {
  return sorted(sessions)
    .filter((s) => s.finished && !s.easy && s.slots[slotId] && ticked(s.slots[slotId]).length)
    .map((s) => ({ date: s.date, ...s.slots[slotId] }));
}

// The RPE that steers the target: the hardest one logged. A blank last set counts as the cap.
function entryRpe(entry) {
  const sets = ticked(entry);
  return Math.max(sets.at(-1).rpe ?? entry.cap, ...sets.map((s) => s.rpe ?? 0));
}

// ---------- 5.1 Next target ----------

function mainLoad(sets) {
  const count = new Map();
  for (const s of sets) count.set(s.load, (count.get(s.load) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
}

function lowerLoad(load, step, bodyweight) {
  if (bodyweight) return Math.max(0, round(load - step));
  const lower = Math.min(load - step, Math.floor((load * 0.95) / step + EPS) * step);
  // Never below one step, and never heavier than what was just used.
  return round(Math.min(load, Math.max(step, lower)));
}

export function nextTarget(slot, sessions, sets, step = slot.step) {
  const [lo, hi] = slot.reps;
  const past = history(slot.id, sessions);
  const last = past.at(-1);
  if (!last) return { result: 'new', load: null, reps: Array(sets).fill(lo) };

  const done = ticked(last);
  const L = mainLoad(done);
  const rpe = entryRpe(last);
  const keep = (r) => Math.min(hi, Math.max(lo, r));
  const missed = (entry) => ticked(entry).some((s) => s.reps < lo);
  const target = (result, load, next) => {
    const reps = done.map((s) => next(s.reps));
    const least = Math.min(...reps);
    return { result, load, reps: Array.from({ length: sets }, (_, i) => reps[i] ?? least) };
  };
  const repeat = () => target('repeat', L, keep);
  const down = () => target('down', lowerLoad(L, step, slot.bodyweight), keep);

  if (last.pain) return repeat();
  if (rpe >= last.cap + 2) return down();
  if (missed(last)) return past.length > 1 && missed(past.at(-2)) ? down() : repeat();
  if (rpe > last.cap) return repeat();
  if (done.length < last.prescribed || done.some((s) => s.load < L)) return repeat();
  if (done.every((s) => s.reps >= hi)) return target('up', round(L + step), () => lo);
  const add = rpe <= last.cap - 2 ? 2 : 1;
  return { ...target('reps', L, (r) => keep(r + add)), add };
}

// ---------- 5.2 and 5.3 Estimated max and trend ----------

export const e1rm = (load, reps, rpe) => load * (1 + (reps + 10 - rpe) / 30);

// The best set of each session that has an RPE. Pain and easy weeks are left out.
export function e1rmSeries(slotId, sessions) {
  return history(slotId, sessions)
    .filter((e) => !e.pain)
    .flatMap((e) => ticked(e)
      .filter((s) => s.rpe != null)
      .map((s) => ({ date: e.date, value: e1rm(s.load, s.reps, s.rpe), load: s.load, reps: s.reps, rpe: s.rpe }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 1));
}

// `end` is the Sunday that closes the week being judged.
export function trend(slotId, sessions, end) {
  const series = e1rmSeries(slotId, sessions);
  const best = (from, to) =>
    Math.max(...series.filter((e) => e.date >= from && e.date <= to).map((e) => e.value));
  const recent = best(addDays(end, -13), end);
  const before = best(addDays(end, -27), addDays(end, -14));
  if (recent === -Infinity || before === -Infinity) return 'unknown';
  return recent > before + EPS ? 'up' : 'flat';
}

// ---------- Bodyweight ----------

export function weekWeights(weights, monday) {
  const all = [];
  for (let i = 0; i < 7; i++) {
    const kg = weights[addDays(monday, i)];
    if (kg != null) all.push(kg);
  }
  const average = all.length >= 3 ? all.reduce((a, b) => a + b, 0) / all.length : null;
  return { count: all.length, average };
}

// This week's average minus the average two weeks earlier, or null if either is missing.
function gainOver(weights, startDate, week) {
  const now = weekWeights(weights, weekStart(startDate, week)).average;
  const then = weekWeights(weights, weekStart(startDate, week - 2)).average;
  return now == null || then == null ? null : now - then;
}

// ---------- 5.4 Gates ----------

// Replays every completed week, so a corrected log corrects the gates too.
export function autoGates(program, state, date) {
  const { startDate } = state.settings;
  const slots = program.days.flatMap((d) => d.slots);
  const week = Math.min(weekNumber(startDate, date), LAST_WEEK);
  const gates = { main: false, chest: false, stalledWeek: null };

  for (let w = 6; w < week; w++) {
    const end = addDays(weekStart(startDate, w + 1), -1);
    const count = (lift, wanted) =>
      slots.filter((s) => s.lift === lift && trend(s.id, state.sessions, end) === wanted).length;

    if (count('leg', 'up') >= 2 && gainOver(state.weights, startDate, w) > EPS) gates.main = true;

    const stalled = w >= 8 && count('leg', 'flat') >= 2;
    if (stalled && gates.chest) {
      gates.chest = false;
      gates.stalledWeek = w;
    } else if (!stalled && gates.stalledWeek == null && count('chest', 'up') >= 2) {
      gates.chest = true;
    }
  }
  return gates;
}

const latest = (decisions, test) => decisions.filter(test).at(-1);
export const gateMode = (decisions, gate) =>
  latest(decisions, (d) => d.type === 'gate' && d.gate === gate)?.value ?? 'auto';

export function gatesOn(program, state, date) {
  const auto = autoGates(program, state, date);
  const pick = (gate) => {
    const mode = gateMode(state.decisions, gate);
    return mode === 'auto' ? auto[gate] : mode === 'on';
  };
  return {
    main: pick('main'),
    chest: pick('chest'),
    stalledWeek: gateMode(state.decisions, 'chest') === 'auto' ? auto.stalledWeek : null,
  };
}

// ---------- 5.5 Easy week ----------

const easyAccepts = (decisions) => decisions.filter((d) => d.type === 'easy' && d.value === 'accept');

export const isEasy = (decisions, date) =>
  easyAccepts(decisions).some((d) => date >= d.date && date < addDays(d.date, 7));

export function offerEasyWeek(program, state, date) {
  if (isEasy(state.decisions, date)) return false;
  const declined = latest(state.decisions, (d) => d.type === 'easy' && d.value === 'decline');
  if (declined && daysBetween(declined.date, date) < 7) return false;

  // Both falls must come after the last easy week, or the same drop would ask again.
  const since = easyAccepts(state.decisions).at(-1)?.date ?? '';
  const down = program.days
    .flatMap((d) => d.slots)
    .filter((slot) => {
      if (!slot.track) return false;
      const [a, b, c] = e1rmSeries(slot.id, state.sessions).slice(-3);
      return c && b.date >= since && b.value < a.value - EPS && c.value < b.value - EPS &&
        c.value <= a.value * 0.97 + EPS;
    });
  return down.length >= 3;
}

// ---------- 5.6 Pain flags, counted per exercise across the days it appears on ----------

const slotNames = (program) =>
  new Map(program.days.flatMap((d) => d.slots.map((s) => [s.id, s.name])));

export function painCounts(program, sessions) {
  const names = slotNames(program);
  const counts = {};
  for (const s of sessions) {
    for (const [id, e] of Object.entries(s.slots)) {
      if (e.pain && names.has(id)) counts[names.get(id)] = (counts[names.get(id)] || 0) + 1;
    }
  }
  return counts;
}

export function stoppedLastTime(program, sessions, name) {
  const names = slotNames(program);
  const entries = sorted(sessions).flatMap((s) =>
    Object.entries(s.slots)
      .filter(([id, e]) => names.get(id) === name && (e.pain || ticked(e).length))
      .map(([, e]) => e));
  return !!entries.at(-1)?.pain;
}

// ---------- 5.7 Calories ----------

export function calories(program, state, date) {
  const { startDate } = state.settings;
  const week = weekNumber(startDate, date);
  const manual = state.decisions.filter((d) => d.type === 'calories' && d.date <= date);
  let value = program.startCalories;
  let last = null; // { date, delta } where delta is null for a change made by hand
  let missing = false;

  const applyManual = (before) => {
    while (manual.length && manual[0].date < before) {
      const d = manual.shift();
      value = d.value;
      last = { date: d.date, delta: null };
    }
  };

  for (let w = 3; w < week; w++) {
    const from = weekStart(startDate, w + 1); // a change takes effect the next Monday
    applyManual(from);
    const raw = gainOver(state.weights, startDate, w);
    missing = raw == null;
    if (missing || (last && daysBetween(last.date, from) < 14)) continue;
    const gain = round(raw);
    const delta = gain < 0.1 ? 200 : gain > 0.8 && w >= 4 ? -150 : 0;
    if (delta) {
      value += delta;
      last = { date: from, delta };
    }
  }
  applyManual(addDays(date, 1));
  return { value, last, missing };
}

// ---------- Trends ----------

// Least-squares line through { x, y } points, or null with fewer than three.
export function fitLine(points) {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((t, p) => t + p.x, 0) / n;
  const my = points.reduce((t, p) => t + p.y, 0) / n;
  const spread = points.reduce((t, p) => t + (p.x - mx) ** 2, 0);
  if (!spread) return null;
  const slope = points.reduce((t, p) => t + (p.x - mx) * (p.y - my), 0) / spread;
  return { slope, at: (x) => my + slope * (x - mx) };
}

// Overall strength, 100 at the start. Each week moves by the average change of the tracked lifts
// trained that week, each against its own last best, so a new or skipped lift does not shift it.
export function strengthIndex(program, sessions, startDate) {
  const best = new Map(); // week -> Map(slot -> best estimated max)
  for (const slot of program.days.flatMap((d) => d.slots).filter((s) => s.track)) {
    for (const { date, value } of e1rmSeries(slot.id, sessions)) {
      if (!value) continue;
      const week = weekNumber(startDate, date);
      if (!best.has(week)) best.set(week, new Map());
      const lifts = best.get(week);
      lifts.set(slot.id, Math.max(value, lifts.get(slot.id) ?? 0));
    }
  }
  const last = new Map();
  let value = 100;
  return [...best.keys()].sort((a, b) => a - b).map((week) => {
    const changes = [];
    for (const [id, now] of best.get(week)) {
      if (last.has(id)) changes.push(Math.log(now / last.get(id)));
      last.set(id, now);
    }
    if (changes.length) value *= Math.exp(changes.reduce((a, b) => a + b, 0) / changes.length);
    return { week, value };
  });
}

// Sets done and average RPE for each week with a finished session.
export function weeklyLoad(sessions, startDate) {
  const weeks = new Map();
  for (const s of sorted(sessions).filter((x) => x.finished)) {
    const week = weekNumber(startDate, s.date);
    if (!weeks.has(week)) weeks.set(week, { sets: 0, rpes: [] });
    const total = weeks.get(week);
    for (const set of Object.values(s.slots).flatMap(ticked)) {
      total.sets += 1;
      if (set.rpe != null) total.rpes.push(set.rpe);
    }
  }
  return [...weeks].map(([week, { sets, rpes }]) => ({
    week, sets, rpe: rpes.length ? rpes.reduce((a, b) => a + b, 0) / rpes.length : null,
  }));
}

// ---------- Putting it together ----------

// `now` matters when planning ahead: gates only judge weeks that are really over.
export function contextOn(program, state, date, now = date) {
  const week = weekNumber(state.settings.startDate, date);
  return {
    week,
    phase: phaseOf(week),
    easy: isEasy(state.decisions, date),
    gates: gatesOn(program, state, now < date ? now : date),
  };
}

export const stepFor = (slot, settings) => settings.steps[slot.name] ?? slot.step;

// Targets for one training day as they stand on `date`, from the sessions given.
export function dayTargets(program, state, day, date, sessions = state.sessions, now = date) {
  const ctx = contextOn(program, state, date, now);
  return program.days.find((d) => d.day === day).slots.map((slot) => {
    const full = setsFor(slot, ctx.phase, ctx.gates);
    const sets = ctx.easy ? Math.ceil(full / 2) : full;
    const target = nextTarget(slot, sessions, sets, stepFor(slot, state.settings));
    return { slot, sets, cap: capFor(slot, ctx.phase), ...target };
  });
}

// A fresh log, pre-filled with the targets from earlier sessions. It stores what was asked, so later
// changes never rewrite it.
export function newSession(program, state, day, date, id) {
  const { week, phase, easy } = contextOn(program, state, date);
  const slots = {};
  const earlier = sessionsBefore(state.sessions, { date, id });
  for (const t of dayTargets(program, state, day, date, earlier)) {
    slots[t.slot.id] = {
      prescribed: t.sets,
      cap: t.cap,
      sets: t.reps.map((reps) => ({ load: t.load, reps, rpe: null, done: false })),
      pain: false,
    };
  }
  return { id, date, day, week, phase, easy, finished: false, slots };
}
