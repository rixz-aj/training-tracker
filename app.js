// Screens and events. All the arithmetic is in engine.js, all the storage in store.js.
import * as E from './engine.js';
import * as store from './store.js';

const DAYS = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday',
  fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};
const PHASES = { return: 'Return', build: 'Build', push: 'Push' };
const TAGS = { up: '↑ load', reps: '+ reps', repeat: 'repeat', down: '↓ load', new: 'new' };
const RESUME_MS = 12 * 3600e3; // an unfinished session comes straight back for this long
const TIMER_MS = 20 * 60e3;

const $ = (id) => document.getElementById(id);
let program, state;
let ui = { tab: 'today' }; // today can also hold { day }, { id }, { edit } or { again }
let shownDate; // the day the screen was drawn for
let damaged = false;
let unsaved = false;
let waiting = null; // a new service worker, ready to take over

// ---------- Helpers ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.includes('-') && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}
const button = (text, onclick, className = 'link') => h('button', { type: 'button', className, onclick }, text);

const today = () => {
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const longDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const kg = (n) => String(Math.round(n * 100) / 100);
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(1);
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const dayOf = (key) => program.days.find((d) => d.day === key);
const weekLabel = (week) => (week < 1 ? 'before week 1' : `Week ${week}`);

function parse(text, min, max) {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) return null;
  const n = Math.round(+t * 100) / 100;
  return n >= min && n <= max ? n : null;
}

// A number field that saves every keystroke that makes sense, and tidies up when left.
function numberInput({ get, set, min, max, whole, props = {} }) {
  const show = () => { const v = get(); return v == null ? '' : kg(v); };
  const input = h('input', {
    type: 'text', inputMode: 'decimal', autocomplete: 'off', value: show(), ...props,
    onfocus: () => setTimeout(() => input.select(), 0),
    oninput: () => {
      const n = parse(input.value, min, max);
      if (n != null && !(whole && n % 1)) set(n);
    },
    onblur: () => { input.value = show(); },
    onkeydown: (e) => { if (e.key === 'Enter') input.blur(); },
  });
  input.refresh = () => { input.value = show(); };
  return input;
}

function save() {
  const failed = !store.save(state);
  if (failed !== unsaved) {
    unsaved = failed;
    drawNotes();
  }
}
const decide = (d) => { state.decisions.push({ ...d, date: today() }); save(); };
const dismissed = (key) => state.decisions.some((d) => d.type === 'dismiss' && d.key === key);
const go = (next) => { ui = next; render(); scrollTo(0, 0); };

// ---------- Notes at the top of a screen ----------

const note = (text, ...actions) => h('div', { className: 'note', role: 'status' }, h('p', {}, text), ...actions);

function notes() {
  const date = today();
  const list = [];
  const dismiss = (key) => button('Dismiss', () => { decide({ type: 'dismiss', key }); drawNotes(); });

  if (unsaved) list.push(note('Could not save. Export now, then free some space on the phone.', button('Export', doExport)));
  if (damaged) list.push(note('The saved data could not be read. A copy was kept. Import your last export in Settings.'));
  if (waiting) list.push(note('Update ready', button('Update', () => waiting.postMessage('update'))));

  for (const [name, count] of Object.entries(E.painCounts(program, state.sessions))) {
    const key = `pain:${name}:${count}`;
    if (count >= 2 && !dismissed(key)) {
      list.push(note(`${name}: This has come back. See a sports physician before pushing on.`, dismiss(key)));
    }
  }
  if (ui.tab !== 'week') return list;

  const week = E.weekNumber(state.settings.startDate, date);
  if (week > E.LAST_WEEK) list.push(note('Block finished', button('Export', doExport)));
  const { stalledWeek } = E.gatesOn(program, state, date);
  if (stalledWeek && !dismissed(`stall:${stalledWeek}`)) {
    list.push(note('Leg lifts have stalled. Chest goes back to 16 sets.', dismiss(`stall:${stalledWeek}`)));
  }
  if (E.offerEasyWeek(program, state, date)) {
    const answer = (value) => () => { decide({ type: 'easy', value }); render(); };
    list.push(note('Several lifts are down. Take an easy week?',
      button('Yes', answer('accept')), button('Not now', answer('decline'))));
  }
  const first = [...state.sessions.map((s) => s.date), ...Object.keys(state.weights)].sort()[0];
  const since = state.lastExport ?? first;
  if (week <= E.LAST_WEEK && since && E.daysBetween(since, date) >= 14) {
    list.push(note('Two weeks without a backup.', button('Export', doExport)));
  }
  return list;
}
const drawNotes = () => $('notes')?.replaceChildren(...notes());

// ---------- Today ----------

// Which session the Today tab is showing.
function currentSession() {
  const date = today();
  if (ui.id) {
    const s = state.sessions.find((x) => x.id === ui.id);
    if (s) return s;
  }
  const recent = E.sorted(state.sessions)
    .filter((s) => !s.finished && Date.now() - s.touched < RESUME_MS).at(-1);
  if (!ui.day && recent) return recent;
  const day = ui.day ?? E.weekday(date);
  if (!dayOf(day)) return null;
  const week = E.weekNumber(state.settings.startDate, date);
  const logged = E.sorted(state.sessions).filter((s) => s.day === day &&
    E.weekNumber(state.settings.startDate, s.date) === week);
  return logged.filter((s) => !s.finished).at(-1) ||
    (!ui.again && logged.at(-1)) ||
    E.newSession(program, state, day, date, Date.now()); // not stored until the first tap
}

function todayView() {
  const s = currentSession();
  const others = state.sessions.filter((x) => !x.finished && x !== s);
  return [
    ...(s ? (s.finished && !ui.edit ? summaryView(s) : sessionView(s))
      : [h('h1', {}, `${DAYS[E.weekday(today())]} · ${weekLabel(E.weekNumber(state.settings.startDate, today()))}`),
        h('p', {}, 'Rest')]),
    ...others.map((x) => button(`Unfinished: ${DAYS[x.day]}, ${longDate(x.date)}`, () => go({ tab: 'today', id: x.id }))),
    h('details', {},
      h('summary', {}, s ? 'Open another session' : 'Open a session'),
      program.days.map((d) => h('div', {},
        button(`${DAYS[d.day]} · ${d.name}`, () => go({ tab: 'today', day: d.day }))))),
  ];
}

function sessionTitle(s) {
  const extra = [dayOf(s.day).name, s.date !== today() && longDate(s.date), s.easy && 'easy week'].filter(Boolean);
  return [h('h1', {}, `${DAYS[s.day]} · ${weekLabel(s.week)}`), h('p', { className: 'muted' }, extra.join(' · '))];
}

function hintFor(t, slot, cap) {
  switch (t.result) {
    case 'new': return `Pick a load you could stop at RPE ${cap}`;
    case 'up': return `Load is up to ${kg(t.load)} kg`;
    case 'reps': return t.add === 2 ? 'Add up to 2 reps per set' : 'Add 1 rep per set';
    case 'down': return `Load is down to ${kg(t.load)} kg`;
    default: return 'Repeat last time';
  }
}

function sessionView(s) {
  const commit = () => {
    if (!state.sessions.includes(s)) state.sessions.push(s);
    if (!s.finished) s.touched = Date.now();
    deleteButton.hidden = false;
    save();
  };
  const earlier = E.sessionsBefore(state.sessions, s);
  const problem = h('p', { role: 'alert' });

  const finish = () => {
    if (!Object.values(s.slots).some((e) => e.pain || e.sets.some((x) => x.done))) {
      problem.textContent = 'Tick at least one set first.';
      return;
    }
    s.finished = true;
    delete s.lastTick;
    commit();
    go({ tab: 'today', id: s.id });
  };
  const remove = () => {
    if (!confirm('Delete this session? This cannot be undone.')) return;
    state.sessions = state.sessions.filter((x) => x !== s);
    save();
    go({ tab: 'today' });
  };
  const deleteButton = button('Delete session', remove);
  deleteButton.hidden = !state.sessions.includes(s);

  return [
    ...sessionTitle(s),
    ...dayOf(s.day).slots.filter((slot) => s.slots[slot.id])
      .map((slot) => exerciseView(s, slot, s.slots[slot.id], earlier, commit)),
    problem,
    button(s.finished ? 'Done' : 'Finish', finish, 'main-button'),
    deleteButton,
  ];
}

function exerciseView(s, slot, entry, earlier, commit) {
  const target = E.nextTarget(slot, earlier, entry.prescribed, E.stepFor(slot, state.settings));
  const hint = h('p', { className: 'muted' });
  const rows = [];

  const drawState = () => {
    hint.textContent = entry.pain ? 'Stopped. Flag recorded.' : hintFor(target, slot, entry.cap);
    painButton.textContent = entry.pain ? 'Undo pain flag' : 'Pain or tingling';
    rows.forEach(({ load, reps, tick }, i) => {
      const { done } = entry.sets[i];
      tick.setAttribute('aria-pressed', done);
      for (const el of [load, reps, tick]) el.disabled = entry.pain && !done;
    });
    rpe.forEach((b, i) => b.setAttribute('aria-pressed', entry.rpe === i + 6));
  };

  entry.sets.forEach((set, i) => {
    const n = i + 1;
    const load = numberInput({
      min: 0, max: 999, get: () => set.load,
      set: (v) => {
        set.load = v;
        entry.sets.slice(n).forEach((later, j) => {
          if (later.done) return;
          later.load = v;
          rows[n + j].load.refresh();
        });
        commit();
      },
      props: { 'aria-label': `${slot.name}, set ${n}, ${slot.bodyweight ? 'added ' : ''}load in kg`, placeholder: slot.bodyweight ? '0' : '' },
    });
    const reps = numberInput({
      min: 0, max: 99, whole: true, get: () => set.reps,
      set: (v) => { set.reps = v; commit(); },
      props: { className: 'reps', 'aria-label': `${slot.name}, set ${n}, reps` },
    });
    const tick = h('button', {
      type: 'button', className: 'tick', 'aria-label': `${slot.name}, set ${n} done`,
      onclick: () => {
        if (!set.done && set.load == null) {
          if (!slot.bodyweight) return load.focus();
          set.load = 0;
          load.refresh();
        }
        set.done = !set.done;
        if (!s.finished) {
          if (set.done) s.lastTick = { at: Date.now(), slot: slot.id, set: i };
          else if (s.lastTick?.slot === slot.id && s.lastTick.set === i) delete s.lastTick;
        }
        commit();
        drawState();
        drawTimer(s);
      },
    });
    rows.push({ load, reps, tick });
  });

  const rpe = [6, 7, 8, 9, 10].map((n) => h('button', {
    type: 'button', 'aria-label': `${slot.name}, last set RPE ${n}`,
    onclick: () => { entry.rpe = entry.rpe === n ? null : n; commit(); drawState(); },
  }, String(n)));
  const painButton = button('', () => {
    entry.pain = !entry.pain;
    commit();
    drawState();
    drawNotes();
  }, 'muted small');
  drawState();

  return h('section', { className: 'exercise' },
    h('div', { className: 'row' }, h('h2', {}, slot.name),
      h('span', { className: 'muted small' }, `${slot.reps.join('–')} · RPE ${entry.cap} max`)),
    E.stoppedLastTime(program, earlier, slot.name) &&
      h('p', {}, h('strong', {}, 'You stopped this last time. Start light and stop if it returns.')),
    hint,
    rows.map(({ load, reps, tick }) => h('div', { className: 'set' },
      h('label', {}, load, slot.bodyweight ? '+kg' : 'kg'), h('label', {}, reps, 'reps'), tick)),
    h('div', { className: 'rpe' }, h('span', { className: 'muted' }, 'Last set RPE'), rpe),
    painButton);
}

// What a finished session did to the targets for the same day next week.
function summaryView(s) {
  const upTo = [...E.sessionsBefore(state.sessions, s), s];
  const targets = E.dayTargets(program, state, s.day, E.addDays(s.date, 7), upTo);
  return [
    ...sessionTitle(s),
    h('p', {}, s.easy ? 'Finished. Easy week, so targets stay the same.' : 'Finished. Next time:'),
    ...targets.map((t) => {
      const e = s.slots[t.slot.id];
      const skipped = !e || !(e.pain || e.sets.some((x) => x.done));
      return targetRow(t, e?.pain ? 'stopped, pain' : skipped ? 'skipped' : s.easy ? 'no change' : null);
    }),
    h('div', {}, button('Correct this session', () => go({ tab: 'today', id: s.id, edit: true }))),
    h('div', {}, button('Log it again', () => go({ tab: 'today', day: s.day, again: true }))),
  ];
}

function targetRow(t, tag) {
  const same = t.reps.every((r) => r === t.reps[0]);
  const load = t.load == null ? 'pick a load' : `${t.slot.bodyweight ? '+' : ''}${kg(t.load)} kg`;
  return h('div', { className: 'target' },
    h('div', { className: 'row' }, h('span', {}, t.slot.name),
      h('span', { className: !tag && ['up', 'reps', 'down'].includes(t.result) ? 'changed' : 'muted' }, tag ?? TAGS[t.result])),
    h('div', { className: 'muted small num' }, `${t.sets} × ${same ? t.reps[0] : t.reps.join(', ')} · ${load}`));
}

function drawTimer(s = ui.tab === 'today' && currentSession()) {
  const el = $('timer');
  const last = s && !s.finished && s.lastTick;
  const gone = last ? Math.max(0, Date.now() - last.at) : Infinity;
  el.hidden = gone > TIMER_MS;
  if (el.hidden) return;
  const slot = dayOf(s.day).slots.find((x) => x.id === last.slot);
  el.textContent = `${clock(Math.floor(gone / 1000))} · rest ${clock(slot?.restSec ?? 90)}`;
}

// ---------- Week ----------

function weekView() {
  const date = today();
  const { startDate } = state.settings;
  const { week, phase, easy } = E.contextOn(program, state, date);
  const title = week < 1 ? `Starts ${longDate(E.mondayOf(startDate))}`
    : week > E.LAST_WEEK ? `Week ${week}` : `Week ${week} of ${E.LAST_WEEK} · ${PHASES[phase]}`;
  const finished = E.sorted(state.sessions).filter((s) => s.finished);

  return [
    h('div', { className: 'row' }, h('h1', {}, title),
      h('button', { type: 'button', className: 'gear', 'aria-label': 'Settings', onclick: () => go({ tab: 'week', settings: true }) }, '⚙\uFE0E')),
    easy && h('p', { className: 'muted' }, 'Easy week: half the sets, same loads.'),
    ...program.days.map((d) => {
      const done = finished.some((s) => s.day === d.day && E.weekNumber(startDate, s.date) === week);
      const targets = E.dayTargets(program, state, d.day, done ? E.addDays(date, 7) : date);
      return h('section', { className: 'day' },
        h('button', { type: 'button', onclick: () => go({ tab: 'today', day: d.day }) },
          h('span', { className: 'row' }, h('strong', {}, `${DAYS[d.day]} · ${d.name}`),
            done && h('span', { className: 'changed' }, '✓ Done'))),
        done && h('p', { className: 'muted small' }, 'Next time:'),
        targets.map((t) => targetRow(t)));
    }),
    finished.length > 0 && h('details', { className: 'day' }, h('summary', {}, 'Past sessions'),
      finished.reverse().map((s) => h('div', {},
        button(`${longDate(s.date)} · ${DAYS[s.day]}`, () => go({ tab: 'today', id: s.id }))))),
  ].filter(Boolean);
}

// ---------- Weight ----------

function weightView() {
  const date = today();
  const monday = E.mondayOf(date);
  const figures = h('div');
  const draw = () => {
    const now = E.weekWeights(state.weights, monday);
    const before = E.weekWeights(state.weights, E.addDays(monday, -7));
    const food = E.calories(program, state, date);
    const changed = food.last?.delta && E.daysBetween(food.last.date, date) < 7;
    const line = (label, value) => h('div', { className: 'field' }, h('span', {}, label), h('span', { className: 'num' }, value));
    figures.replaceChildren(
      line('This week’s average', now.average == null ? `${now.count} of 3 weigh-ins` : `${now.average.toFixed(1)} kg`),
      line('Change from last week', now.average == null || before.average == null ? '–' : `${signed(now.average - before.average)} kg`),
      line('Calories', `${food.value} kcal`),
      line('Protein', `${program.proteinG} g`),
      changed ? h('p', { className: 'muted small' }, food.last.delta > 0
        ? `Up ${food.last.delta} kcal this week: weight is not rising.`
        : `Down ${-food.last.delta} kcal this week: weight is rising fast.`) : '',
      food.missing ? h('p', {}, 'Not enough weigh-ins to adjust calories. Weigh in at least 3 times a week.') : '');
  };
  const input = numberInput({
    min: 30, max: 300, get: () => state.weights[date],
    set: (v) => { state.weights[date] = v; save(); draw(); },
    props: { className: 'big num', id: 'weight' },
  });
  // Emptying the field removes today's weigh-in.
  input.addEventListener('change', () => {
    if (input.value.trim()) return;
    delete state.weights[date];
    save();
    draw();
  });
  draw();
  return [
    h('h1', {}, 'Weight'),
    h('div', { className: 'field' }, h('label', { htmlFor: 'weight' }, 'Today'), h('span', {}, input, ' kg')),
    figures,
  ];
}

// ---------- Settings ----------

async function doExport() {
  const date = today();
  if (await store.exportFile(state, date)) {
    state.lastExport = date;
    save();
    render();
  }
}

async function doImport(e) {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  const { state: next, problem } = await store.readImport(file);
  if (problem) return alert(problem);
  const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
  if (!confirm(`Replace everything in the app with ${count(next.sessions.length, 'session')} and ` +
    `${count(Object.keys(next.weights).length, 'weigh-in')} from this file?`)) return;
  const old = state;
  state = next;
  if (!store.save(state)) {
    state = old;
    return alert('Could not save the import. Nothing was changed.');
  }
  damaged = unsaved = false;
  go({ tab: 'week' });
}

function settingsView() {
  const date = today();
  const { settings } = state;
  const field = (label, control) => h('label', { className: 'field' }, h('span', {}, label), control);
  const auto = E.autoGates(program, state, date);

  const gate = (key, label) => field(label, h('select', {
    onchange: (e) => decide({ type: 'gate', gate: key, value: e.target.value }),
  }, [['auto', `Auto (${auto[key] ? 'on' : 'off'} now)`], ['on', 'On'], ['off', 'Off']].map(([value, text]) =>
    h('option', { value, selected: E.gateMode(state.decisions, key) === value }, text))));

  const slots = new Map(program.days.flatMap((d) => d.slots.map((s) => [s.name, s])));
  const calorieInput = h('input', {
    type: 'text', inputMode: 'decimal', autocomplete: 'off', value: String(E.calories(program, state, date).value),
    onchange: () => {
      const now = E.calories(program, state, date).value;
      const n = parse(calorieInput.value, 500, 9999);
      if (n != null && Math.round(n) !== now) decide({ type: 'calories', value: Math.round(n) });
      calorieInput.value = String(E.calories(program, state, date).value);
    },
  });
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: doImport });

  return [
    button('‹ Week', () => go({ tab: 'week' })),
    h('h1', {}, 'Settings'),
    field('Start date', h('input', {
      type: 'date', value: settings.startDate, required: true,
      onchange: (e) => {
        if (e.target.value) { settings.startDate = e.target.value; save(); }
        else e.target.value = settings.startDate;
      },
    })),
    field('Calorie target', calorieInput),
    h('section', {}, h('h2', {}, 'Extra sets, weeks 7–12'),
      gate('main', 'All but chest'), gate('chest', 'Chest')),
    h('details', {}, h('summary', {}, 'Smallest load step, kg'),
      h('p', { className: 'muted small' }, 'Dumbbell loads are per hand.'),
      [...slots].map(([name, slot]) => field(name, numberInput({
        min: 0.05, max: 100, get: () => E.stepFor(slot, settings),
        set: (v) => { settings.steps[name] = v; save(); },
      })))),
    h('section', {}, h('h2', {}, 'Backup'),
      h('p', {}, 'Deleting the app’s icon deletes all your data. Export first.'),
      h('p', { className: 'muted small' }, `Last export: ${state.lastExport ? longDate(state.lastExport) : 'never'}`),
      h('div', {}, button('Export', doExport)),
      h('div', {}, button('Import', () => file.click())), file),
  ];
}

// ---------- Shell ----------

function installView() {
  return [
    h('h1', {}, 'Add this to your Home Screen'),
    h('ol', {},
      h('li', {}, 'Open this page in Safari on your iPhone.'),
      h('li', {}, 'Tap Share. If you don’t see it, tap ••• first.'),
      h('li', {}, 'Tap Add to Home Screen. If Open as Web App is shown, leave it on.'),
      h('li', {}, 'Tap Add, then open Training from its icon.')),
    h('p', { className: 'muted' }, 'Logging only works from the icon, because Safari tabs keep separate data that iOS can clear.'),
  ];
}

function render() {
  shownDate = today();
  const view = ui.tab === 'weight' ? weightView() : ui.tab === 'today' ? todayView()
    : ui.settings ? settingsView() : weekView();
  $('main').replaceChildren(h('div', { id: 'notes' }), ...view.filter(Boolean));
  drawNotes();
  $('tabs').hidden = false;
  $('tabs').replaceChildren(...['today', 'week', 'weight'].map((tab) => h('button', {
    type: 'button', 'aria-current': ui.tab === tab ? 'page' : null, onclick: () => go({ tab }),
  }, tab[0].toUpperCase() + tab.slice(1))));
  drawTimer();
}

async function watchForUpdates() {
  if (!('serviceWorker' in navigator)) return;
  let hadOne = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadOne) location.reload(); // only after the user tapped Update
    hadOne = true;
  });
  const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  const check = () => {
    if (reg.waiting && navigator.serviceWorker.controller) {
      waiting = reg.waiting;
      drawNotes();
    }
  };
  check();
  reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', check));
}

async function start() {
  if (!navigator.standalone && !matchMedia('(display-mode: standalone)').matches) {
    $('main').replaceChildren(...installView());
    return;
  }
  navigator.storage?.persist?.().catch(() => {});
  program = await (await fetch('program.json')).json();
  ({ state, damaged } = store.load(program.startDate));
  render();
  setInterval(() => { if (!$('timer').hidden) drawTimer(); }, 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (today() !== shownDate) go({ tab: ui.tab }); // an unfinished session still comes back
    else drawTimer();
  });
  watchForUpdates().catch(() => {});
}

start();
