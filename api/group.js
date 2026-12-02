// The Group (fork): boards of the people who train together, a group's or the whole server's.
// What a profile shows is its own choice (S.group), three switches that are all off at first:
//   joining a group, or `share` for the whole server's board: how often you train (workouts,
//     minutes, streak, how many records you broke, and how much of your week plan you kept);
//   `lifts`: also the weights: the volume you moved and your best estimated max on each lift;
//   `body`: also your body weight, never as a number: only its change in % and your lifts
//     divided by it (so a lighter and a heavier person can be compared fairly).
// Only results leave a profile, never a workout, a set, a routine or anything of Wellbeing.
// Pure, so it is tested (test/group.test.js, test/groups.test.js).
import { streakWalk, weekKeyOf } from './coach/core/streak.js';
import { LIB_BY_ID } from './coach/core/library.js';

export const ALIAS_MAX = 24;
export const AREA_MAX = 24;
export const LIFTS_MAX = 12;      // common lifts on a board
export const LIFT_DAYS = 90;      // a lift's best counts for this long
const MAX_MIN = 300; // a session left running all night counts as five hours at most
const LB = 0.45359237;
const DAY = 86400000;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const clip = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const list = v => (Array.isArray(v) ? v : []);
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v);
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r1 = v => Math.round(v * 10) / 10;
const isoOf = ms => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => isoOf(Date.parse(iso + 'T12:00:00Z') + n * DAY);

/** { share, alias, area, lifts, body } of a profile; each switch on only when it is exactly true. */
export function groupSettings(S) {
  const g = S && typeof S.group === 'object' && S.group ? S.group : {};
  return {
    share: g.share === true, alias: clip(g.alias, ALIAS_MAX), area: clip(g.area, AREA_MAX),
    lifts: g.lifts === true, body: g.body === true,
  };
}

const minutesOf = w => {
  const s = Number(w?.start), e = Number(w?.end);
  return s > 0 && e > s ? Math.min(MAX_MIN, Math.round((e - s) / 60000)) : 0;
};

// Mirror of the frontend's isWarmupRow (as coach/core/context.js): a warm-up set is not work.
const isWarm = s => {
  const ph = typeof s?.phase === 'string' ? s.phase.trim().toLowerCase() : '';
  if (ph) return ph === 'warmup' || ph === 'warm-up' || ph === 'warm_up';
  return s?.warmup === true;
};
const doneWork = s => isMap(s) && !isWarm(s) && (s.done === true || (isMap(s.sides) && (s.sides.L?.done === true || s.sides.R?.done === true)));
// Epley, as the Stats screen: only sets of 1 to 12 reps, where it means something.
const e1rm = (w, r) => (w > 0 && r >= 1 && r <= 12 ? w * (1 + (r === 1 ? 0 : r / 30)) : 0);
const kgOf = (v, S) => (S?.unit === 'lb' ? v * LB : v);

/** The days a profile planned to train, from its week plan; null for a loop (rotation) or no plan. */
function plannedDays(S) {
  if (S?.scheduleMode === 'rotation' || !isMap(S?.week)) return null;
  const days = new Set();
  for (const [d, v] of Object.entries(S.week)) if (/^[0-6]$/.test(d) && [].concat(v ?? []).filter(Boolean).length) days.add(Number(d));
  return days.size ? days : null;
}

/** Share of the planned days from `from` to `today` that had a workout, in %; null when none was planned. */
function adherence(planned, trained, from, today) {
  if (!planned) return null;
  let due = 0, hit = 0;
  for (let d = from; d <= today; d = addDays(d, 1)) {
    if (!planned.has(new Date(d + 'T12:00:00Z').getUTCDay())) continue;
    due++;
    if (trained.has(d)) hit++;
  }
  return due ? Math.round(hit / due * 100) : null;
}

/** Body weight in kg: the last weigh-in on or before `day`, and the first on or after `from`. */
function weighIns(S) {
  return list(S?.bodyweight).filter(b => b && ISO.test(String(b.d || '').slice(0, 10)) && num(b.w) > 0)
    .map(b => ({ d: String(b.d).slice(0, 10), kg: kgOf(num(b.w), S) })).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
}

/**
 * One profile's numbers on `today` (YYYY-MM-DD):
 *   always   week, month, minWeek, minMonth, streak, prWeek, prMonth, adhWeek, adhMonth
 *   `lifts`  volWeek, volMonth (kg moved in work sets)
 *   `body`   bwPct (change of body weight over the last 30 days, in %)
 * A record (pr) is a session whose best estimated max on a lift beat every session before it.
 */
export function memberStats(S, today, { lifts = false, body = false } = {}) {
  const wk = weekKeyOf(today, 1);
  const ym = today.slice(0, 7);
  const out = { week: 0, month: 0, minWeek: 0, minMonth: 0, streak: 0, prWeek: 0, prMonth: 0, adhWeek: null, adhMonth: null };
  let volWeek = 0, volMonth = 0;
  const trained = new Set();
  const best = new Map();
  const ws = list(S?.workouts).filter(w => w && ISO.test(w.d || '') && w.d <= today).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  for (const w of ws) {
    const inMonth = w.d.startsWith(ym), inWeek = weekKeyOf(w.d, 1) === wk;
    trained.add(w.d);
    const m = minutesOf(w);
    if (inMonth) { out.month++; out.minMonth += m; }
    if (inWeek) { out.week++; out.minWeek += m; }
    for (const en of list(w.entries)) {
      if (!en || typeof en.id !== 'string') continue;
      let top = 0, vol = 0;
      for (const s of list(en.sets)) {
        if (!doneWork(s)) continue;
        const kg = kgOf(num(s.w), S), reps = num(s.r ?? s.reps);
        top = Math.max(top, e1rm(kg, reps));
        if (kg > 0 && reps > 0) vol += kg * reps;
      }
      if (inMonth) volMonth += vol;
      if (inWeek) volWeek += vol;
      if (!(top > 0)) continue;
      const before = best.get(en.id) || 0;
      if (before > 0 && top > before + 0.01) { if (inMonth) out.prMonth++; if (inWeek) out.prWeek++; }
      if (top > before) best.set(en.id, top);
    }
  }
  try { out.streak = streakWalk(S, today).current || 0; } catch { out.streak = 0; }
  const planned = plannedDays(S);
  const weekStart = addDays(today, -((new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7));
  out.adhWeek = adherence(planned, trained, weekStart, today);
  out.adhMonth = adherence(planned, trained, ym + '-01', today);
  if (lifts) { out.volWeek = Math.round(volWeek); out.volMonth = Math.round(volMonth); }
  if (body) {
    const bw = weighIns(S).filter(b => b.d <= today);
    const from = addDays(today, -30);
    const first = bw.find(b => b.d >= from), last = bw[bw.length - 1];
    out.bwPct = first && last && last.d > first.d ? r1((last.kg / first.kg - 1) * 100) : null;
  }
  return out;
}

/** A { from, to } range of ISO days, from <= to, at most a year and a day long; else null. */
export function cleanRange(from, to) {
  if (!ISO.test(String(from || '')) || !ISO.test(String(to || '')) || from > to) return null;
  return Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z') <= 366 * DAY ? { from, to } : null;
}

/**
 * One profile's numbers from `from` to `to` (ISO days, inclusive): { workouts, minutes, prs, adh,
 * days } and, with `lifts`, volume (kg). `days` is the sorted list of days trained. A record (pr)
 * beats every session before it, from before the range too.
 */
export function rangeStats(S, from, to, { lifts = false } = {}) {
  const out = { workouts: 0, minutes: 0, prs: 0, adh: null, days: [] };
  let volume = 0;
  const days = new Set();
  const best = new Map();
  const ws = list(S?.workouts).filter(w => w && ISO.test(w.d || '') && w.d <= to).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  for (const w of ws) {
    const inside = w.d >= from;
    if (inside) { out.workouts++; out.minutes += minutesOf(w); days.add(w.d); }
    for (const en of list(w.entries)) {
      if (!en || typeof en.id !== 'string') continue;
      let top = 0;
      for (const s of list(en.sets)) {
        if (!doneWork(s)) continue;
        const kg = kgOf(num(s.w), S), reps = num(s.r ?? s.reps);
        top = Math.max(top, e1rm(kg, reps));
        if (inside && kg > 0 && reps > 0) volume += kg * reps;
      }
      if (!(top > 0)) continue;
      const before = best.get(en.id) || 0;
      if (inside && before > 0 && top > before + 0.01) out.prs++;
      if (top > before) best.set(en.id, top);
    }
  }
  out.days = [...days].sort();
  out.adh = adherence(plannedDays(S), days, from, to);
  if (lifts) out.volume = Math.round(volume);
  return out;
}

/**
 * The best estimated max of each catalogue lift over the last LIFT_DAYS days, in kg:
 * Map id → kg. Exercises of a person's own are left out: another person cannot have the same one.
 */
export function liftBests(S, today) {
  const from = addDays(today, -LIFT_DAYS);
  const out = new Map();
  for (const w of list(S?.workouts)) {
    if (!w || !ISO.test(w.d || '') || w.d < from || w.d > today) continue;
    for (const en of list(w.entries)) {
      if (!en || typeof en.id !== 'string' || !LIB_BY_ID.has(en.id)) continue;
      let top = 0;
      for (const s of list(en.sets)) if (doneWork(s)) top = Math.max(top, e1rm(kgOf(num(s.w), S), num(s.r ?? s.reps)));
      if (top > (out.get(en.id) || 0)) out.set(en.id, top);
    }
  }
  return out;
}

/** The last body weight in kg on or before `today`, or null. */
export const bodyKg = (S, today) => weighIns(S).filter(b => b.d <= today).pop()?.kg || null;

/**
 * The lifts at least two people on a board share, most shared first: [{ id, name, people: [{ alias,
 * me, kg, rel }] }], strongest first. `rel` (kg per kg of body weight) only for someone who shares it.
 */
export function commonLifts(people, today) {
  const by = new Map();
  for (const p of people) {
    const bests = liftBests(p.S, today);
    const bw = p.body ? bodyKg(p.S, today) : null;
    for (const [id, kg] of bests) {
      const row = { alias: p.alias, me: p.me, kg: r1(kg), ...(bw ? { rel: Math.round(kg / bw * 100) / 100 } : {}) };
      by.set(id, [...(by.get(id) || []), row]);
    }
  }
  return [...by.entries()]
    .filter(([, rows]) => rows.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || (LIB_BY_ID.get(a[0])?.n || '').localeCompare(LIB_BY_ID.get(b[0])?.n || ''))
    .slice(0, LIFTS_MAX)
    .map(([id, rows]) => ({ id, name: LIB_BY_ID.get(id)?.n || null, people: rows.sort((a, b) => b.kg - a.kg) }));
}

const order = (a, b) => b.week - a.week || b.month - a.month || b.streak - a.streak || a.alias.localeCompare(b.alias);

/**
 * A board from `people` ([{ uid, name, S, me, ...extra }]): members with their numbers (each one only
 * what that person chose to show), the totals, and the lifts they share.
 */
export function boardOf(people, today, range = null) {
  const rows = people.map(p => {
    const g = groupSettings(p.S);
    return { p, g, alias: g.alias || clip(p.name, ALIAS_MAX) || '?' };
  });
  // With a range of your own, each member also carries its numbers over that range (no day list:
  // a board shows totals, and which days someone trained is a challenge's business).
  const r = range && cleanRange(range.from, range.to < today ? range.to : today);
  const members = rows.map(({ p, g, alias }) => {
    const inRange = r ? rangeStats(p.S, r.from, r.to, { lifts: g.lifts }) : null;
    if (inRange) delete inRange.days;
    return {
      alias, area: g.area, me: !!p.me, lifts: g.lifts, body: g.body, ...(p.extra || {}),
      ...memberStats(p.S, today, { lifts: g.lifts, body: g.body }), ...(inRange ? { range: inRange } : {}),
    };
  }).sort(order);
  const totals = members.reduce((t, m) => ({ week: t.week + m.week, month: t.month + m.month, minMonth: t.minMonth + m.minMonth, volMonth: t.volMonth + (m.volMonth || 0) }),
    { week: 0, month: 0, minMonth: 0, volMonth: 0 });
  const lifts = commonLifts(rows.filter(r => r.g.lifts).map(r => ({ S: r.p.S, alias: r.alias, me: !!r.p.me, body: r.g.body })), today);
  return { members, totals, lifts };
}

/**
 * The whole server's board for `meUid` from `people` ([{ uid, name, S }], disabled accounts already
 * left out): everyone who switched `share` on. { joined, count, members, totals, lifts }.
 * Someone who does not share gets only how many people do, never the list.
 */
export function groupBoard(people, meUid, today, range = null) {
  const sharing = people.filter(p => groupSettings(p.S).share);
  const me = people.find(p => p.uid === meUid);
  const joined = !!me && groupSettings(me.S).share;
  if (!joined) return { joined: false, count: sharing.length, members: [], totals: null, lifts: [] };
  const b = boardOf(sharing.map(p => ({ ...p, me: p.uid === meUid })), today, range);
  return { joined: true, count: b.members.length, ...b };
}

/** `today` as the app sent it when it is a date within a day of the server's, else the server's. */
export function todayFrom(param, now = Date.now()) {
  const server = new Date(now).toISOString().slice(0, 10);
  if (!ISO.test(String(param || ''))) return server;
  const diff = Math.abs(new Date(param + 'T12:00:00Z').getTime() - new Date(server + 'T12:00:00Z').getTime());
  return diff <= 86400000 ? param : server;
}
