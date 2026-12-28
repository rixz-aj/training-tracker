// Screens and events. All the arithmetic is in engine.js, all the storage in store.js.
import * as E from './engine.js';
import * as store from './store.js';
import { chart, sparkline } from './charts.js';

const DAYS = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday',
  fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};
const PHASES = { return: 'Return', build: 'Build', push: 'Push' };
const TABS = ['calendar', 'program', 'trends', 'weight'];
// Every program the app can run. Program lists them; there is one so far.
const PROGRAMS = [{ name: '12-week block', file: 'program.json' }];
const TAGS = { up: '↑ load', reps: '+ reps', repeat: 'repeat', down: '↓ load', new: 'new' };
const RPES = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];
const RESUME_MS = 12 * 3600e3; // an unfinished session comes straight back for this long
const TIMER_MS = 20 * 60e3;

const $ = (id) => document.getElementById(id);
let program, state;
// Calendar holds { date, month }. With { id } or { day, date } it shows that session instead.
// Program can hold { settings } or { list }.
let ui = { tab: 'calendar' };
let shownDate; // the day the screen was drawn for
let damaged = false;
let unsaved = false;
let waiting = null; // a new service worker, ready to take over

// ---------- Helpers ----------

const calm = matchMedia('(prefers-reduced-motion: reduce)');
function move(el, frames, duration, pseudoElement) {
  if (calm.matches || !el?.animate) return null;
  return el.animate(frames, { duration, easing: 'cubic-bezier(.2, .8, .2, 1)', pseudoElement });
}

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.includes('-') && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}
const button = (text, onclick, className = 'link') => h('button', { type: 'button', className, onclick }, text);

const today = () => {
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const fullDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const longDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const kg = (n) => String(Math.round(n * 100) / 100);
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(1);
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const dayOf = (key) => program.days.find((d) => d.day === key);
const field = (label, control) => h('label', { className: 'field' }, h('span', {}, label), control);
// A date up to today. Clearing it means today.
const dateField = (value, onpick) => field('Date', h('input', {
  type: 'date', value, max: today(),
  onchange: (e) => onpick(e.target.value && e.target.value < today() ? e.target.value : today()),
}));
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
const go = (next) => {
  const from = ui;
  const spot = () => {
    const el = document.querySelector('.calendar [aria-pressed=true] span');
    return el && { el, x: el.offsetLeft, y: el.offsetTop };
  };
  const old = spot();
  ui = next;
  render();
  scrollTo(0, 0);
  // The new screen is live at once; only its looks catch up.
  const depth = (u) => (u.id || u.day || u.settings ? 1 : u.list ? -1 : 0);
  const side = Math.sign(TABS.indexOf(ui.tab) - TABS.indexOf(from.tab) || depth(ui) - depth(from)) * 20;
  const now = spot();
  // Between two dates the calendar itself stays still.
  for (const el of old && now ? [$('view')] : $('main').children) {
    move(el, [{ opacity: 0, transform: `translateX(${side}px)` }, { opacity: 1, transform: 'none' }], 220);
  }
  if (old && now && (old.x !== now.x || old.y !== now.y)) {
    move(now.el, [{ transform: `translate(${old.x - now.x}px, ${old.y - now.y}px)` }, { transform: 'none' }], 260, '::before');
  }
};

// ---------- Notes at the top of a screen ----------

const note = (text, ...actions) => h('div', { className: 'note', role: 'status' }, h('p', {}, text), ...actions);

function notes() {
  const date = today();
  const list = [];
  const dismiss = (key) => button('Dismiss', (e) => {
    decide({ type: 'dismiss', key });
    const fade = move(e.target.closest('.note'), [{ opacity: 1 }, { opacity: 0 }], 160);
    if (fade) fade.onfinish = drawNotes;
    else drawNotes();
  });

  if (unsaved) list.push(note('Could not save. Export now, then free some space on the phone.', button('Export', doExport)));
  if (damaged) list.push(note('The saved data could not be read. A copy was kept. Import your last export in Settings.'));
  if (waiting) list.push(note('Update ready', button('Update', () => waiting.postMessage('update'))));

  for (const [name, count] of Object.entries(E.painCounts(program, state.sessions))) {
    const key = `pain:${name}:${count}`;
    if (count >= 2 && !dismissed(key)) {
      list.push(note(`${name}: This has come back. See a sports physician before pushing on.`, dismiss(key)));
    }
  }
  if (ui.tab !== 'program') return list;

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

// ---------- Calendar ----------

const weekOf = (date) => E.weekNumber(state.settings.startDate, date);

// The training day planned for a date, if any.
function plannedOn(date) {
  const week = weekOf(date);
  if (week < 1 || (week > E.LAST_WEEK && weekOf(today()) <= E.LAST_WEEK)) return null;
  return dayOf(E.weekday(date)) ?? null;
}

// Where the Calendar tab starts: back in a session that is under way, or on today.
function calendarStart() {
  const recent = E.sorted(state.sessions)
    .filter((s) => !s.finished && Date.now() - s.touched < RESUME_MS).at(-1);
  return { tab: 'calendar', id: recent?.id };
}

// The session on screen, or null when the calendar itself is.
function currentSession() {
  if (ui.id) return state.sessions.find((s) => s.id === ui.id) ?? null;
  if (!ui.day) return null;
  const date = ui.date ?? today();
  return state.sessions.find((s) => !s.finished && s.day === ui.day && s.date === date) ??
    E.newSession(program, state, ui.day, date, Date.now()); // not stored until the first tap
}

function calendarView() {
  const s = currentSession();
  if (s) {
    return [
      button('‹ Calendar', () => go({ tab: 'calendar', date: s.date })),
      ...(s.finished && !ui.edit ? summaryView(s) : sessionView(s)),
    ];
  }
  return [monthView(), ...dayView(ui.date ?? today())];
}

function monthView() {
  const chosen = ui.date ?? today();
  const root = h('section', { className: 'calendar' });
  const draw = (month, side) => {
    ui.month = month;
    const first = `${month}-01`;
    const turn = (n) => () => draw(E.addDays(first, n).slice(0, 7), n > 0 ? 1 : -1);
    const blanks = E.daysBetween(E.mondayOf(first), first);
    const cells = [];
    for (let date = first; date.startsWith(month); date = E.addDays(date, 1)) {
      const plan = plannedOn(date);
      const done = state.sessions.some((x) => x.finished && x.date === date);
      const isToday = date === today();
      cells.push(h('button', {
        type: 'button', className: `date${isToday ? ' today' : ''}`,
        'aria-pressed': String(date === chosen), 'aria-current': isToday ? 'date' : null,
        'aria-label': [fullDate(date), isToday && 'today', plan && `training, ${plan.name}`, done && 'done'].filter(Boolean).join(', '),
        onclick: () => go({ tab: 'calendar', date, month }),
      }, h('span', {}, h('em', {}, String(+date.slice(8)))), h('i', { className: done ? 'done' : plan ? 'plan' : '' }, done ? '✓' : '')));
    }
    if (blanks) cells[0].classList.add(`skip-${blanks}`);
    const grid = h('div', { className: 'month' },
      ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => h('b', { 'aria-hidden': 'true' }, d)), cells);
    root.replaceChildren(
      h('div', { className: 'row' },
        h('h1', {}, new Date(`${first}T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })),
        h('div', { className: 'turn' },
          (month !== today().slice(0, 7) || chosen !== today()) && button('Today', () => go({ tab: 'calendar' })),
          h('button', { type: 'button', className: 'link', 'aria-label': 'Previous month', onclick: turn(-1) }, '‹'),
          h('button', { type: 'button', className: 'link', 'aria-label': 'Next month', onclick: turn(31) }, '›'))),
      grid,
      h('p', { className: 'key muted small' }, h('i', { className: 'plan' }), 'training', h('i', { className: 'done' }, '✓'), 'done',
        h('i', { className: 'ring' }), 'today'));
    if (side) move(grid, [{ opacity: 0, transform: `translateX(${side * 20}px)` }, { opacity: 1, transform: 'none' }], 220);
  };
  draw(ui.month ?? chosen.slice(0, 7));
  return root;
}

// What is planned for, or was logged on, the chosen date.
function dayView(date) {
  const now = today();
  const week = weekOf(date);
  const logged = E.sorted(state.sessions).filter((s) => s.date === date);
  const plan = plannedOn(date);
  const start = (day, on) => () => go({ tab: 'calendar', day, date: on });
  const view = [h('h2', { className: 'chosen' }, `${date === now ? 'Today, ' : ''}${fullDate(date)}`)];

  for (const s of logged) {
    const moved = s.day !== E.weekday(date) && `${DAYS[s.day]} session`;
    view.push(h('p', { className: 'muted' },
      [weekLabel(s.week), dayOf(s.day).name, moved, s.easy && 'easy week'].filter(Boolean).join(' · ')));
    if (s.finished) view.push(...summaryView(s).slice(sessionTitle(s).length));
    else view.push(button('Continue', () => go({ tab: 'calendar', id: s.id }), 'main-button'));
  }
  if (!logged.length && plan) {
    const doneOn = state.sessions.find((s) => s.finished && s.day === plan.day && weekOf(s.date) === week)?.date;
    const earlier = E.sessionsBefore(state.sessions, { date, id: Infinity });
    view.push(
      h('p', { className: 'muted' }, `${weekLabel(week)} · ${plan.name}${E.isEasy(state.decisions, date) ? ' · easy week' : ''}`),
      doneOn && h('p', {}, `Already done on ${longDate(doneOn)}.`),
      button(date === now ? 'Start session' : 'Do this today', start(plan.day, now), 'main-button'),
      date < now && button(`I did this on ${longDate(date)}`, start(plan.day, date)),
      ...E.dayTargets(program, state, plan.day, date, earlier, now).map((t) => targetRow(t)));
  } else if (!logged.length) {
    view.push(h('p', {}, week < 1 ? `The program starts on ${longDate(E.mondayOf(state.settings.startDate))}.` : 'Rest'));
  }
  view.push(
    ...state.sessions.filter((s) => !s.finished && s.date !== date).map((s) => h('div', {},
      button(`Unfinished: ${DAYS[s.day]}, ${longDate(s.date)}`, () => go({ tab: 'calendar', id: s.id })))),
    h('details', {}, h('summary', {}, 'Log a different session'),
      program.days.map((d) => h('div', {},
        button(`${DAYS[d.day]} · ${d.name}`, start(d.day, date < now ? date : now))))));
  return view;
}

function sessionTitle(s, withDate) {
  const extra = [dayOf(s.day).name, withDate && s.date !== today() && longDate(s.date), s.easy && 'easy week'].filter(Boolean);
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
    go({ tab: 'calendar', id: s.id });
  };
  const remove = () => {
    if (!confirm('Delete this session? This cannot be undone.')) return;
    state.sessions = state.sessions.filter((x) => x !== s);
    save();
    go({ tab: 'calendar', date: s.date });
  };
  const deleteButton = button('Delete session', remove);
  deleteButton.hidden = !state.sessions.includes(s);

  // Before the first tap, another date means a fresh plan. After it, only the date moves.
  const moveTo = (date) => {
    if (!state.sessions.includes(s)) return go({ ...ui, date });
    const { week, phase } = E.contextOn(program, state, date);
    Object.assign(s, { date, week, phase });
    commit();
    go({ tab: 'calendar', id: s.id, edit: ui.edit });
  };

  return [
    ...sessionTitle(s),
    dateField(s.date, moveTo),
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
    rows.forEach(({ load, reps, rpe, tick }, i) => {
      const { done } = entry.sets[i];
      tick.setAttribute('aria-pressed', done);
      for (const el of [load, reps, rpe, tick]) el.disabled = entry.pain && !done;
    });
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
      props: { 'aria-label': `${slot.name}, set ${n}, reps` },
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
    const rpe = h('select', {
      'aria-label': `${slot.name}, set ${n}, RPE`,
      onchange: () => { set.rpe = rpe.value ? +rpe.value : null; commit(); },
    }, h('option', { value: '' }, '–'), [...new Set([...RPES, set.rpe ?? 6])].sort((a, b) => a - b)
      .map((v) => h('option', { value: String(v), selected: set.rpe === v }, String(v))));
    rows.push({ load, reps, rpe, tick });
  });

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
    h('div', { className: 'set heads muted small', 'aria-hidden': 'true' },
      [slot.bodyweight ? '+kg' : 'kg', 'reps', 'RPE', ''].map((t) => h('span', {}, t))),
    rows.map(({ load, reps, rpe, tick }) => h('div', { className: 'set' }, load, reps, rpe, tick)),
    painButton);
}

// What a finished session did to the targets for the same day next week.
function summaryView(s) {
  const upTo = [...E.sessionsBefore(state.sessions, s), s];
  const targets = E.dayTargets(program, state, s.day, E.addDays(s.date, 7), upTo, today());
  return [
    ...sessionTitle(s, true),
    h('p', {}, s.easy ? 'Finished. Easy week, so targets stay the same.' : 'Finished. Next time:'),
    ...targets.map((t) => {
      const e = s.slots[t.slot.id];
      const skipped = !e || !(e.pain || e.sets.some((x) => x.done));
      return targetRow(t, e?.pain ? 'stopped, pain' : skipped ? 'skipped' : s.easy ? 'no change' : null);
    }),
    h('div', {}, button('Correct this session', () => go({ tab: 'calendar', id: s.id, edit: true }))),
    h('div', {}, button('Log it again', () => go({ tab: 'calendar', day: s.day }))),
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

function drawTimer(s = ui.tab === 'calendar' && currentSession()) {
  const el = $('timer');
  const last = s && !s.finished && s.lastTick;
  const gone = last ? Math.max(0, Date.now() - last.at) : Infinity;
  const appears = el.hidden && gone <= TIMER_MS;
  el.hidden = gone > TIMER_MS;
  if (el.hidden) return;
  if (appears) move(el, [{ opacity: 0, transform: 'translateY(100%)' }, { opacity: 1, transform: 'none' }], 260);
  const slot = dayOf(s.day).slots.find((x) => x.id === last.slot);
  el.textContent = `${clock(Math.floor(gone / 1000))} · rest ${clock(slot?.restSec ?? 90)}`;
}

// ---------- Program ----------

const phaseLabel = (week) => (week < 1 ? `Starts ${longDate(E.mondayOf(state.settings.startDate))}`
  : week > E.LAST_WEEK ? `Week ${week}, block finished` : `Week ${week} of ${E.LAST_WEEK} · ${PHASES[E.phaseOf(week)]}`);

function programsView() {
  return [
    h('h1', {}, 'Programs'),
    ...PROGRAMS.map((p) => h('button', { type: 'button', className: 'program', onclick: () => go({ tab: 'program' }) },
      h('span', { className: 'row' }, h('strong', {}, p.name), h('span', { className: 'changed' }, '✓ Current')),
      h('span', { className: 'muted small' }, phaseLabel(weekOf(today()))),
      h('span', { className: 'muted small' }, program.days.map((d) => DAYS[d.day].slice(0, 3)).join(', ')))),
  ];
}

function programView() {
  if (ui.settings) return settingsView();
  if (ui.list) return programsView();
  const date = today();
  const week = weekOf(date);

  return [
    h('div', { className: 'row' }, button('‹ Programs', () => go({ tab: 'program', list: true })),
      h('button', { type: 'button', className: 'gear', 'aria-label': 'Settings', onclick: () => go({ tab: 'program', settings: true }) }, '⚙\uFE0E')),
    h('h1', {}, PROGRAMS[0].name),
    h('p', { className: 'muted' }, phaseLabel(week)),
    E.isEasy(state.decisions, date) && h('p', { className: 'muted' }, 'Easy week: half the sets, same loads.'),
    ...program.days.map((d) => {
      const done = E.sorted(state.sessions).findLast((s) => s.finished && s.day === d.day && weekOf(s.date) === week);
      const targets = E.dayTargets(program, state, d.day, done ? E.addDays(date, 7) : date, state.sessions, date);
      return h('section', { className: 'day' },
        h('button', { type: 'button', onclick: () => go(done ? { tab: 'calendar', id: done.id } : { tab: 'calendar', day: d.day }) },
          h('span', { className: 'row' }, h('strong', {}, `${DAYS[d.day]} · ${d.name}`),
            done && h('span', { className: 'changed' }, '✓ Done'))),
        done && h('p', { className: 'muted small' }, 'Next time:'),
        targets.map((t) => targetRow(t)));
    }),
  ].filter(Boolean);
}

// ---------- Trends ----------

const perWeek = (line) => `${signed(line.slope * 7)} kg a week`;

function numbersTable(heads, rows) {
  return h('details', {}, h('summary', { className: 'small' }, 'Numbers'),
    h('table', { className: 'small num' },
      h('thead', {}, h('tr', {}, heads.map((t) => h('th', {}, t)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((t) => h('td', {}, t)))))));
}

function trendsView() {
  const { startDate } = state.settings;
  const day = (d) => E.daysBetween(startDate, d);
  const dates = [...state.sessions.filter((s) => s.finished).map((s) => s.date), ...Object.keys(state.weights)].sort();
  if (!dates.length) return [h('h1', {}, 'Trends'), h('p', {}, 'Finish a session to start your trends.')];

  // Every dated chart shares one time axis, at least two weeks long.
  const from = dates[0];
  const to = E.addDays(from, Math.max(14, E.daysBetween(from, dates.at(-1))));
  const dated = { domain: [day(from), day(to)], ends: [longDate(from), longDate(to)] };
  const byWeek = (list, y) => list.map((w) => ({ x: w.week, y: y(w), label: weekLabel(w.week) }));
  const weekAxis = (points) => ({
    domain: [points[0].x, points.at(-1).x], ends: [`W${points[0].x}`, points.length > 1 ? `W${points.at(-1).x}` : ''],
  });
  const section = (title, ...children) => h('section', { className: 'trends' }, h('h2', {}, title), ...children);

  const strength = byWeek(E.strengthIndex(program, state.sessions, startDate), (w) => w.value);
  const gained = strength.length > 1 && strength.at(-1).y - 100;
  const percent = (y) => `${signed(y - 100)}%`;

  const lifts = program.days.flatMap((d) => d.slots).filter((s) => s.track).flatMap((slot) => {
    const series = E.e1rmSeries(slot.id, state.sessions);
    if (!series.length) return [];
    const points = series.map((p) => ({
      x: day(p.date), y: p.value, label: longDate(p.date), note: `${kg(p.load)} × ${p.reps} at RPE ${kg(p.rpe)}`,
    }));
    const line = E.fitLine(points);
    const value = (y) => `${y.toFixed(1)} kg`;
    // The full chart is only built when the lift is opened, so the tab itself appears quickly.
    const open = () => {
      if (item.children.length > 1) return;
      item.append(...chart({ title: slot.name, points, line, format: value, minSpan: 5, ...dated }),
        numbersTable(['Date', 'Best set', 'Est. max'], points.map((p) => [p.label, p.note, value(p.y)]).reverse()));
    };
    const item = h('details', { className: 'lift' },
      h('summary', { onclick: open },
        h('span', { className: 'name' }, slot.name,
          h('span', { className: 'muted small num' }, `${value(points.at(-1).y)}${line ? ` · ${perWeek(line)}` : ''}`)),
        sparkline(points, line, dated.domain)));
    return item;
  });

  const load = E.weeklyLoad(state.sessions, startDate);
  const sets = byWeek(load, (w) => w.sets);
  const rpe = byWeek(load.filter((w) => w.rpe != null), (w) => w.rpe);
  const weights = Object.entries(state.weights).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([d, y]) => ({ x: day(d), y, label: longDate(d) }));
  const weightLine = E.fitLine(weights);

  return [
    h('h1', {}, 'Trends'),
    h('p', { className: 'muted small' }, 'Dots are what you logged. The line is the trend, from three dots on.'),
    section('Overall strength',
      strength.length > 1 ? [
        h('p', { className: 'hero' }, `${signed(gained)}%`),
        h('p', { className: 'muted small' }, `Average change in estimated max across your main lifts since ${weekLabel(strength[0].x)}.`),
        chart({ title: 'Overall strength', points: strength, line: E.fitLine(strength), format: percent, minSpan: 4,
          tick: (v) => percent(v).replace('.0', ''), ...weekAxis(strength) }),
      ] : h('p', { className: 'muted' }, 'Needs two weeks of main lifts with an RPE.')),
    section('Estimated max',
      lifts.length ? [h('p', { className: 'muted small' }, 'From your best set each session. An estimate, not a target.'), lifts]
        : h('p', { className: 'muted' }, 'Log an RPE on a main lift to see it here.')),
    sets.length > 0 && section('Sets per week',
      chart({ title: 'Sets per week', points: sets, bars: true, format: (y) => `${y} sets`, minSpan: 10, ...weekAxis(sets) })),
    rpe.length > 0 && section('Average RPE',
      chart({ title: 'Average RPE', points: rpe, line: E.fitLine(rpe), format: (y) => y.toFixed(1), minSpan: 2, ...weekAxis(rpe) })),
    weights.length > 0 && section('Bodyweight',
      weightLine && h('p', { className: 'muted small' }, perWeek(weightLine)),
      chart({ title: 'Bodyweight', points: weights, line: weightLine, format: (y) => `${kg(y)} kg`, minSpan: 2, ...dated })),
    load.length > 0 && numbersTable(['Week', 'Strength', 'Sets', 'RPE'], load.map((w) => {
      const s = strength.find((p) => p.x === w.week);
      return [String(w.week), s ? percent(s.y) : '–', String(w.sets), w.rpe == null ? '–' : w.rpe.toFixed(1)];
    }).reverse()),
  ];
}

// ---------- Weight ----------

function weightView() {
  const date = today();
  const logged = ui.date ?? date; // the day being weighed in for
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
    min: 30, max: 300, get: () => state.weights[logged],
    set: (v) => { state.weights[logged] = v; save(); draw(); },
    props: { className: 'big num', id: 'weight' },
  });
  // Emptying the field removes that weigh-in.
  input.addEventListener('change', () => {
    if (input.value.trim()) return;
    delete state.weights[logged];
    save();
    draw();
  });
  draw();
  return [
    h('h1', {}, 'Weight'),
    dateField(logged, (v) => go({ tab: 'weight', date: v })),
    h('div', { className: 'field' }, h('label', { htmlFor: 'weight' }, logged === date ? 'Today' : longDate(logged)), h('span', {}, input, ' kg')),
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
  go({ tab: 'program' });
}

function settingsView() {
  const date = today();
  const { settings } = state;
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
    button('‹ Program', () => go({ tab: 'program' })),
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
  const view = { calendar: calendarView, program: programView, trends: trendsView, weight: weightView }[ui.tab]();
  // The calendar stays still while the day under it changes.
  const picker = view[0]?.className === 'calendar' ? view.shift() : '';
  $('main').replaceChildren(h('div', { id: 'notes' }), picker, h('div', { id: 'view' }, view));
  drawNotes();
  $('tabs').hidden = false;
  [...$('tabs').children].forEach((b, i) => b.setAttribute('aria-current', TABS[i] === ui.tab ? 'page' : 'false'));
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
  program = await (await fetch(PROGRAMS[0].file)).json();
  ({ state, damaged } = store.load(program.startDate));
  $('tabs').append(...TABS.map((tab) =>
    button(tab[0].toUpperCase() + tab.slice(1), () => {
      // Coming from another tab returns to a session under way; a second tap shows the calendar.
      go(tab === 'calendar' && ui.tab !== tab ? calendarStart() : { tab });
    }, '')));
  ui = calendarStart();
  render();
  document.addEventListener('touchstart', () => {}, { passive: true }); // lets iOS show pressed states
  document.addEventListener('toggle', (e) => {
    if (!e.target.open) return;
    for (const el of [...e.target.children].slice(1)) {
      move(el, [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], 220);
    }
  }, true);
  setInterval(() => { if (!$('timer').hidden) drawTimer(); }, 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (today() !== shownDate) go(ui.tab === 'calendar' ? calendarStart() : { tab: ui.tab });
    else drawTimer();
  });
  watchForUpdates().catch(() => {});
}

start();
