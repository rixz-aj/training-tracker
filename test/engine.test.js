import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../engine.js';

const program = JSON.parse(readFileSync(new URL('../program.json', import.meta.url)));
const allSlots = program.days.flatMap((d) => d.slots);
const START = '2026-12-28';

const SLOT = { id: 'x', name: 'X', type: 'compound', reps: [6, 10], sets: [2, 3, 3], step: 2.5 };
let nextId = 1;
const entry = (load, reps, rpe = null, o = {}) => {
  const loads = Array.isArray(load) ? load : reps.map(() => load);
  // A single RPE belongs to the last set; a list gives one per set.
  const rpes = Array.isArray(rpe) ? rpe : reps.map((_, i) => (i === reps.length - 1 ? rpe : null));
  const sets = reps.map((r, i) => ({ load: loads[i], reps: r, rpe: rpes[i], done: true }));
  const prescribed = o.prescribed ?? 3;
  while (sets.length < prescribed) sets.push({ load: loads[0], reps: 6, rpe: null, done: false });
  return { prescribed, cap: o.cap ?? 9, sets, pain: !!o.pain };
};
const session = (date, slots, o = {}) => ({
  id: nextId++, date, day: 'mon', week: 3, phase: 'build', easy: false, finished: true, slots, ...o,
});
const next = (entries, slot = SLOT, sets = 3) =>
  E.nextTarget(slot, entries.map((e, i) => session(E.addDays(START, i * 7), { x: e })), sets);
const is = (t, result, load, reps) =>
  assert.deepEqual([t.result, t.load, t.reps], [result, load, reps]);
const state = (o = {}) => ({
  settings: { startDate: START, steps: {} }, sessions: [], weights: {}, decisions: [], ...o,
});

// ---------- Section 6 table ----------

test('1 all sets at the top adds load', () =>
  is(next([entry(100, [10, 10, 10], 8)]), 'up', 102.5, [6, 6, 6]));
test('2 inside the range adds a rep', () =>
  is(next([entry(100, [9, 8, 7], 8)]), 'reps', 100, [10, 9, 8]));
test('3 easy sets add two reps', () =>
  is(next([entry(100, [9, 8, 7], 7)]), 'reps', 100, [10, 10, 9]));
test('4 over the cap repeats', () =>
  is(next([entry(100, [10, 10, 10], 10)]), 'repeat', 100, [10, 10, 10]));
test('5 first miss repeats', () =>
  is(next([entry(100, [8, 6, 5], 9)]), 'repeat', 100, [8, 6, 6]));
test('6 second miss in a row lowers', () =>
  is(next([entry(100, [8, 6, 5], 9), entry(100, [8, 6, 5], 9)]), 'down', 95, [8, 6, 6]));
test('7 two over the cap lowers', () =>
  is(next([entry(50, [14, 12], 10, { cap: 8, prescribed: 2 })], { ...SLOT, reps: [12, 20] }, 2),
    'down', 47.5, [14, 12]));
test('8 unfinished sets repeat', () =>
  is(next([entry(100, [9, 8], 8)]), 'repeat', 100, [9, 8, 8]));
test('9 an extra set gets the lowest rep target', () =>
  is(next([entry(30, [9, 8, 7], 8)], { ...SLOT, step: 2 }, 4), 'reps', 30, [10, 9, 8, 8]));
test('10 bodyweight never drops below 0', () =>
  is(next([entry(0, [7, 7, 7]), entry(0, [7, 7, 7])], { ...SLOT, reps: [8, 12], bodyweight: true }),
    'down', 0, [8, 8, 8]));
test('11 blank RPE counts as the cap', () =>
  is(next([entry(100, [10, 10, 10])]), 'up', 102.5, [6, 6, 6]));
test('12 pain repeats', () =>
  is(next([entry(100, [10, 10], 8, { pain: true })]), 'repeat', 100, [10, 10, 10]));
test('13 estimated max', () => assert.equal(E.e1rm(100, 8, 8).toFixed(1), '133.3'));

test('weekly set totals', () => {
  const total = (phase, gate) => allSlots
    .filter((s) => !gate || s.gate === gate)
    .reduce((n, s) => n + E.setsFor(s, phase, { main: true, chest: true }), 0);
  assert.deepEqual(['return', 'build', 'push'].map((p) => total(p)), [54, 72, 83]);
  assert.deepEqual(['return', 'build', 'push'].map((p) => total(p, 'chest')), [12, 16, 20]);
});

// ---------- Target rules beyond the table ----------

test('new slot', () => is(next([]), 'new', null, [6, 6, 6]));
test('fewer sets keep the first ones', () =>
  is(next([entry(100, [9, 8, 7], 8)], SLOT, 2), 'reps', 100, [10, 9]));
test('a lighter set repeats at the main load; ties take the heavier', () => {
  is(next([entry([100, 100, 90], [10, 10, 10], 8)]), 'repeat', 100, [10, 10, 10]);
  is(next([entry([100, 90], [10, 10], 8, { prescribed: 2 })], SLOT, 2), 'repeat', 100, [10, 10]);
});
test('lowering never goes below one step or above the load used', () => {
  is(next([entry(2.5, [8, 8, 8], 11)]), 'down', 2.5, [8, 8, 8]);
  is(next([entry(1, [8, 8, 8], 11)]), 'down', 1, [8, 8, 8]);
});
test('fractional steps stay clean', () =>
  is(next([entry(0.2, [10, 10, 10], 8)], { ...SLOT, step: 0.1 }), 'up', 0.3, [6, 6, 6]));
test('skipped, unfinished and easy sessions do not move the target', () => {
  const s = [
    session('2027-01-04', { x: entry(100, [9, 8, 7], 8) }),
    session('2027-01-11', { x: entry(100, [], null) }),
    session('2027-01-18', { x: entry(80, [10, 10, 10], 6) }, { easy: true }),
    session('2027-01-25', { x: entry(120, [10], 6) }, { finished: false }),
  ];
  is(E.nextTarget(SLOT, s, 3), 'reps', 100, [10, 9, 8]);
});
test('order comes from the date, then the id, not from the array', () => {
  const a = session('2027-01-04', { x: entry(100, [10, 10, 10], 8) });
  const b = session('2027-01-04', { x: entry(110, [9, 9, 9], 9) });
  is(E.nextTarget(SLOT, [b, a], 3), 'reps', 110, [10, 10, 10]);
});

// ---------- Weeks ----------

test('week numbers across the new year', () => {
  const week = (d) => E.weekNumber(START, d);
  assert.deepEqual(['2026-12-27', '2026-12-28', '2026-12-31', '2027-01-01', '2027-01-03', '2027-01-04',
    '2027-03-21', '2027-03-22'].map(week), [0, 1, 1, 1, 1, 2, 12, 13]);
  assert.equal(E.weekStart(START, 2), '2027-01-04');
  assert.equal(E.mondayOf('2027-01-03'), '2026-12-28');
  assert.equal(E.weekday('2027-01-01'), 'fri');
});
test('a start date in midweek still counts from its Monday', () =>
  assert.equal(E.weekNumber('2026-12-31', '2027-01-04'), 2));
test('phases and caps', () => {
  assert.deepEqual([1, 2, 3, 6, 7, 12, 13].map(E.phaseOf),
    ['return', 'return', 'build', 'build', 'push', 'push', 'push']);
  const [squat, , ext] = program.days[0].slots;
  assert.deepEqual([E.capFor(squat, 'return'), E.capFor(ext, 'return'), E.capFor(squat, 'push'),
    E.capFor(ext, 'build')], [7, 8, 9, 10]);
});

// ---------- Trend and gates ----------

const LEGS = ['mon-high-bar', 'thu-rdl', 'sat-hack-squat'];
const CHEST = ['tue-incline-db', 'tue-machine-press', 'fri-flat-press'];
const monday = (w) => E.weekStart(START, w);
// One session a week from week 3, with the load for week w given by load(w).
const lift = (ids, load, to = 11, from = 3) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i).map((w) =>
    session(monday(w), Object.fromEntries(ids.map((id) => [id, entry(load(w), [8, 8, 8], 8)]))));
const weigh = (byWeek) => Object.fromEntries(Object.entries(byWeek).flatMap(([w, kg]) =>
  [0, 2, 4].map((d) => [E.addDays(monday(+w), d), kg])));
const rising = (w) => 100 + w;
const level = () => 100;
const heavier = weigh({ 4: 70, 5: 70.2, 6: 70.4, 7: 70.6, 8: 70.8, 9: 71 });
const gates = (o, week) => {
  const { main, chest, stalledWeek } = E.gatesOn(program, state(o), monday(week));
  return [main, chest, stalledWeek];
};

test('trend: up, flat and unknown', () => {
  const end = E.addDays(monday(7), -1);
  const id = LEGS[0];
  assert.equal(E.trend(id, lift([id], rising), end), 'up');
  assert.equal(E.trend(id, lift([id], level), end), 'flat');
  assert.equal(E.trend(id, lift([id], (w) => 100 - w), end), 'flat');
  assert.equal(E.trend(id, lift([id], rising, 6, 5), end), 'unknown');
  assert.equal(E.trend(id, lift([id], rising, 4), end), 'unknown');
});
test('trend skips blank RPE, pain and easy weeks', () => {
  const end = E.addDays(monday(7), -1);
  const id = LEGS[0];
  const early = lift([id], level, 4);
  const late = (e, o) => [...early, session(monday(6), { [id]: e }, o)];
  assert.equal(E.trend(id, late(entry(200, [8, 8, 8])), end), 'unknown');
  assert.equal(E.trend(id, late(entry(200, [8, 8, 8], 8, { pain: true })), end), 'unknown');
  assert.equal(E.trend(id, late(entry(200, [8, 8, 8], 8), { easy: true }), end), 'unknown');
});
test('main gate needs two rising legs and rising bodyweight, at the end of week 6', () => {
  const sessions = lift(LEGS.slice(0, 2), rising);
  assert.deepEqual(gates({ sessions, weights: heavier }, 6), [false, false, null]);
  assert.deepEqual(gates({ sessions, weights: heavier }, 7), [true, false, null]);
  assert.deepEqual(gates({ sessions, weights: weigh({ 4: 70, 6: 70 }) }, 7), [false, false, null]);
  assert.deepEqual(gates({ sessions }, 7), [false, false, null]);
  assert.deepEqual(gates({ sessions: lift(LEGS.slice(0, 1), rising), weights: heavier }, 7),
    [false, false, null]);
});
test('main gate can open late and then stays open', () => {
  const sessions = lift(LEGS, (w) => (w <= 7 ? 100 : 110));
  assert.deepEqual([7, 8, 9, 12].map((w) => gates({ sessions, weights: heavier }, w)[0]),
    [false, false, true, true]);
});
test('chest gate opens on two rising chest lifts', () => {
  assert.deepEqual(gates({ sessions: lift(CHEST.slice(1), rising) }, 7), [false, true, null]);
  assert.deepEqual(gates({ sessions: lift(CHEST.slice(2), rising) }, 7), [false, false, null]);
});
test('stalled legs close the chest gate from week 8, and only a hand reopens it', () => {
  const sessions = [...lift(CHEST, rising), ...lift(LEGS.slice(0, 2), level, 8), ...lift(LEGS, rising, 12, 9)];
  assert.deepEqual(gates({ sessions }, 8), [false, true, null]);
  assert.deepEqual(gates({ sessions }, 9), [false, false, 8]);
  assert.deepEqual(gates({ sessions }, 12), [false, false, 8]);
  const decisions = [{ type: 'gate', gate: 'chest', value: 'on', date: monday(9) }];
  assert.deepEqual(gates({ sessions, decisions }, 9), [false, true, null]);
});
test('switches override the logs, and the last one wins', () => {
  const off = { type: 'gate', gate: 'main', value: 'off', date: monday(7) };
  const o = { sessions: lift(LEGS, rising), weights: heavier };
  assert.equal(gates({ ...o, decisions: [off] }, 8)[0], false);
  assert.equal(gates({ ...o, decisions: [off, { ...off, value: 'auto' }] }, 8)[0], true);
});
test('gates decide the push sets; week 12 is kept after the block', () => {
  const o = state({ sessions: lift(CHEST, rising, 14) });
  const sets = (w, day = 'tue') => E.dayTargets(program, o, day, monday(w)).map((t) => t.sets);
  assert.deepEqual(sets(6), [3, 3, 3, 3, 2, 3]);
  assert.deepEqual(sets(7), [4, 3, 3, 3, 3, 3]);
  assert.deepEqual(sets(15), sets(12));
});

// ---------- Easy week ----------

const TRACK = ['mon-high-bar', 'mon-leg-press', 'tue-row'];
const falling = (loads, ids = TRACK) => loads.map((kg, i) =>
  session(monday(3 + i), Object.fromEntries(ids.map((id) => [id, entry(kg, [8, 8, 8], 8)]))));
const offers = (o, date = monday(6)) => E.offerEasyWeek(program, state(o), date);

test('easy week is offered when three lifts fall twice and by 3%', () => {
  assert.equal(offers({ sessions: falling([100, 98, 97]) }), true);
  assert.equal(offers({ sessions: falling([100, 98, 97.5]) }), false);
  assert.equal(offers({ sessions: falling([100, 101, 96]) }), false);
  assert.equal(offers({ sessions: falling([100, 95, 95]) }), false);
  assert.equal(offers({ sessions: falling([100, 90]) }), false);
  assert.equal(offers({ sessions: falling([100, 98, 97], TRACK.slice(1)) }), false);
  assert.equal(offers({ sessions: falling([100, 98, 97], ['mon-leg-ext', 'mon-calf', ...TRACK.slice(1)]) }), false);
});
test('declining waits 7 days', () => {
  const o = { sessions: falling([100, 98, 97]), decisions: [{ type: 'easy', value: 'decline', date: monday(6) }] };
  assert.equal(offers(o, E.addDays(monday(6), 6)), false);
  assert.equal(offers(o, monday(7)), true);
});
test('accepting halves sets for 7 days, keeps loads and does not ask again for the same drop', () => {
  const decisions = [{ type: 'easy', value: 'accept', date: monday(6) }];
  const o = { sessions: falling([100, 98, 97]), decisions };
  assert.equal(E.isEasy(decisions, E.addDays(monday(6), 6)), true);
  assert.equal(E.isEasy(decisions, monday(7)), false);
  assert.equal(offers(o, monday(7)), false);
  const [squat, , ext] = E.dayTargets(program, state(o), 'mon', monday(6));
  assert.deepEqual([squat.load, squat.reps, squat.result], [97, [9, 9], 'reps']);
  assert.equal(ext.sets, 1);
  const s = E.newSession(program, state(o), 'mon', monday(6), 1);
  assert.deepEqual([s.easy, s.slots['mon-high-bar'].prescribed], [true, 2]);
  s.finished = true;
  s.slots['mon-high-bar'].sets.forEach((x) => Object.assign(x, { done: true, load: 50 }));
  const after = state({ ...o, sessions: [...o.sessions, s] });
  assert.equal(E.dayTargets(program, after, 'mon', monday(7))[0].load, 97);
});

// ---------- Pain ----------

test('pain flags count per exercise and warn until a clean session', () => {
  const pain = entry(50, [10], 8, { pain: true });
  const clean = entry(50, [10, 10, 10], 8);
  const s = [session('2027-01-04', { 'mon-leg-curl': pain }), session('2027-01-07', { 'thu-leg-curl': clean })];
  assert.equal(E.stoppedLastTime(program, s.slice(0, 1), 'Seated leg curl'), true);
  assert.equal(E.stoppedLastTime(program, s, 'Seated leg curl'), false);
  s.push(session('2027-01-09', { 'sat-leg-curl': entry(50, [], null, { pain: true }) }));
  assert.equal(E.stoppedLastTime(program, s, 'Seated leg curl'), true);
  assert.deepEqual(E.painCounts(program, s), { 'Seated leg curl': 2 });
});

// ---------- Calories ----------

const kcal = (weights, week, decisions = []) => {
  const { value, missing } = E.calories(program, state({ weights, decisions }), monday(week));
  return [value, missing];
};
test('weekly average needs three weigh-ins', () => {
  const w = { '2026-12-28': 70, '2026-12-30': 71 };
  assert.deepEqual(E.weekWeights(w, START), { count: 2, average: null });
  assert.deepEqual(E.weekWeights({ ...w, '2027-01-03': 72, '2027-01-04': 90 }, START), { count: 3, average: 71 });
});
test('too little gain adds 200, from the end of week 3', () => {
  const w = weigh({ 1: 70, 2: 70, 3: 70 });
  assert.deepEqual(kcal(w, 3), [2600, false]);
  assert.deepEqual(kcal(w, 4), [2800, false]);
});
test('exactly 0.1 and 0.8 kg change nothing', () => {
  assert.deepEqual(kcal(weigh({ 1: 70, 3: 70.1 }), 4), [2600, false]);
  assert.deepEqual(kcal(weigh({ 2: 70, 4: 70.8 }), 5), [2600, false]);
});
test('too much gain cuts 150, but not at the end of week 3', () => {
  assert.deepEqual(kcal(weigh({ 1: 70, 3: 71 }), 4), [2600, false]);
  assert.deepEqual(kcal(weigh({ 2: 70, 4: 71 }), 5), [2450, false]);
});
test('two weeks between changes', () => {
  const flat = weigh({ 1: 70, 2: 70, 3: 70, 4: 70, 5: 70, 6: 70 });
  assert.deepEqual([4, 5, 6, 7].map((w) => kcal(flat, w)[0]), [2800, 2800, 3000, 3000]);
});
test('a missing average changes nothing and asks', () => {
  assert.deepEqual(kcal(weigh({ 1: 70 }), 4), [2600, true]);
  assert.deepEqual(kcal({}, 3), [2600, false]);
});
test('a target set by hand replaces the value and restarts the wait', () => {
  const flat = weigh({ 1: 70, 2: 70, 3: 70, 4: 70, 5: 70, 6: 70 });
  const hand = [{ type: 'calories', value: 2500, date: E.addDays(monday(4), 2) }];
  assert.deepEqual([4, 5, 6, 7].map((w) => kcal(flat, w, hand)[0]), [2800, 2500, 2500, 2700]);
});

// ---------- RPE per set ----------

test('the hardest set steers the target', () => {
  is(next([entry(100, [10, 10, 10], [10, 8, 8])]), 'repeat', 100, [10, 10, 10]);
  is(next([entry(100, [9, 8, 7], [9.5, null, 8])]), 'repeat', 100, [9, 8, 7]);
  is(next([entry(100, [9, 8, 7], [6, 6.5, 7])]), 'reps', 100, [10, 10, 9]);
  is(next([entry(100, [9, 8, 7], [6, 7, 8])]), 'reps', 100, [10, 9, 8]);
});
test('a blank last set counts as the cap even if earlier sets were easy', () =>
  is(next([entry(100, [9, 8, 7], [6, 6, null])]), 'reps', 100, [10, 9, 8]));
test('estimated max takes the best set that has an RPE', () => {
  const [p, ...rest] = E.e1rmSeries('x', [session(START, { x: entry([100, 110, 120], [8, 6, 5], [8, 8, null]) })]);
  assert.deepEqual([p.load, p.reps, p.rpe, p.value.toFixed(1)], [110, 6, 8, '139.3']);
  assert.equal(rest.length, 0);
});

// ---------- Logging for another date ----------

test('a session for a past date only looks at what came before it', () => {
  const s = [session('2027-01-11', { 'mon-high-bar': entry(100, [8, 8, 8], 8) }),
    session('2027-01-18', { 'mon-high-bar': entry(120, [8, 8, 8], 8) })];
  const made = E.newSession(program, state({ sessions: s }), 'mon', '2027-01-13', 999999);
  assert.deepEqual([made.week, made.slots['mon-high-bar'].sets[0]],
    [3, { load: 100, reps: 9, rpe: null, done: false }]);
});

// ---------- Trends ----------

test('trend line', () => {
  const line = E.fitLine([{ x: 0, y: 1 }, { x: 1, y: 3 }, { x: 2, y: 5 }]);
  assert.deepEqual([line.slope, line.at(3)], [2, 7]);
  assert.equal(E.fitLine([{ x: 0, y: 1 }, { x: 1, y: 3 }]), null);
  assert.equal(E.fitLine([1, 2, 3].map((y) => ({ x: 5, y }))), null);
});
test('overall strength averages changes; new and skipped lifts do not shift it', () => {
  const at = (w, slots) => session(monday(w), Object.fromEntries(
    Object.entries(slots).map(([id, kg]) => [id, entry(kg, [8, 8, 8], 8)])));
  const index = E.strengthIndex(program, [
    at(1, { 'mon-high-bar': 100 }),
    at(2, { 'mon-high-bar': 110, 'thu-rdl': 50 }),
    at(3, { 'thu-rdl': 50, 'mon-high-bar': 110 }),
    at(5, { 'thu-rdl': 55 }),
  ], START);
  assert.deepEqual(index.map((p) => [p.week, p.value.toFixed(1)]),
    [[1, '100.0'], [2, '110.0'], [3, '110.0'], [5, '121.0']]);
});
test('weekly sets and average RPE', () => {
  const s = [session(START, { a: entry(50, [8, 8], [7, 8]), b: entry(50, [8], null) }),
    session(monday(2), { a: entry(50, [8], null) }),
    session(monday(2), { a: entry(50, [8, 8], 8) }, { finished: false })];
  assert.deepEqual(E.weeklyLoad(s, START), [{ week: 1, sets: 3, rpe: 7.5 }, { week: 2, sets: 1, rpe: null }]);
});

test('planning ahead does not judge a week that is still running', () => {
  const o = state({ sessions: [...lift(CHEST, rising), ...lift(LEGS.slice(0, 2), level, 9)] });
  const ahead = (now) => E.dayTargets(program, o, 'tue', monday(9), o.sessions, now)[0].sets;
  assert.equal(ahead(monday(8)), 4);
  assert.equal(ahead(monday(9)), 3);
});
