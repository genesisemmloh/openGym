// Groups (fork): people on this server who train "together". Anyone signed in can create a group
// and gets a join code; anyone with the code joins; you can be in several; joining a group is the
// consent to show that group how often you train (counts only, api/group.js memberStats); weights
// and body weight only with their own switches (group.js groupSettings `lifts` and `body`). The
// one who created a group runs it (rename, new code, remove someone, delete); if they leave, the
// longest-standing member takes over, and the last one out deletes it.
//
// Stored in db.json as db.groups = [{ id, name, code, owner, members: [{ uid, at }], at, challenges? }]: it is
// shared between accounts, so it cannot live in one profile's state. Pure over the array it is
// given, so the rules are tested (test/groups.test.js); server.js saves db after a change.
import crypto from 'node:crypto';
import { boardOf, groupSettings, rangeStats, cleanRange } from './group.js';

export const NAME_MAX = 40;
export const MAX_GROUPS_PER_USER = 20;
export const MAX_MEMBERS = 200;
// No 0/O, 1/I/L: a code read out loud or typed from a screen should survive it.
const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const cleanName = n => (typeof n === 'string' ? n.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '');
export const cleanCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

export function newCode(taken, rand = n => crypto.randomInt(n)) {
  for (;;) {
    let c = '';
    for (let i = 0; i < 8; i++) c += CODE_ABC[rand(CODE_ABC.length)];
    if (!taken.has(c)) return c;
  }
}

/** A member's id as the owner sees it: stable per group, never the account id itself. */
export const memberKey = (groupId, uid) => crypto.createHash('sha256').update(groupId + ':' + uid).digest('base64url').slice(0, 12);

const err = (status, error) => ({ status, body: { error } });
const ok = body => ({ status: 200, body, changed: true });
const mine = (groups, uid) => groups.filter(g => g.members.some(m => m.uid === uid));

/** Create a group named `name` owned by `uid`. */
export function createGroup(groups, uid, name, { now = Date.now(), id = crypto.randomBytes(9).toString('base64url') } = {}) {
  const n = cleanName(name);
  if (!n) return err(400, 'a name is required');
  if (mine(groups, uid).length >= MAX_GROUPS_PER_USER) return err(409, 'too many groups');
  const g = { id, name: n, code: newCode(new Set(groups.map(x => x.code))), owner: uid, members: [{ uid, at: now }], at: now };
  groups.push(g);
  return ok({ id: g.id, code: g.code });
}

/** Join the group whose code is `code`. Joining twice is fine and changes nothing. */
export function joinGroup(groups, uid, code, { now = Date.now() } = {}) {
  const c = cleanCode(code);
  const g = c && groups.find(x => x.code === c);
  if (!g) return err(404, 'no group has that code');
  if (g.members.some(m => m.uid === uid)) return { status: 200, body: { id: g.id, name: g.name } };
  if (g.members.length >= MAX_MEMBERS) return err(409, 'the group is full');
  if (mine(groups, uid).length >= MAX_GROUPS_PER_USER) return err(409, 'too many groups');
  g.members.push({ uid, at: now });
  return ok({ id: g.id, name: g.name });
}

/** Leave group `id`. The owner leaving hands it to the longest-standing member; the last one out deletes it. */
export function leaveGroup(groups, uid, id) {
  const i = groups.findIndex(x => x.id === id);
  const g = groups[i];
  if (!g || !g.members.some(m => m.uid === uid)) return err(404, 'not in that group');
  g.members = g.members.filter(m => m.uid !== uid);
  if (!g.members.length) { groups.splice(i, 1); return ok({ deleted: true }); }
  if (g.owner === uid) g.owner = [...g.members].sort((a, b) => a.at - b.at)[0].uid;
  return ok({ left: true });
}

const owned = (groups, uid, id) => {
  const g = groups.find(x => x.id === id);
  if (!g || !g.members.some(m => m.uid === uid)) return { e: err(404, 'not in that group') };
  if (g.owner !== uid) return { e: err(403, 'only the one who runs the group can do that') };
  return { g };
};

export function renameGroup(groups, uid, id, name) {
  const { g, e } = owned(groups, uid, id); if (e) return e;
  const n = cleanName(name); if (!n) return err(400, 'a name is required');
  g.name = n;
  return ok({ name: n });
}

/** A new join code: the old one stops working, members stay. */
export function newGroupCode(groups, uid, id) {
  const { g, e } = owned(groups, uid, id); if (e) return e;
  g.code = newCode(new Set(groups.map(x => x.code)));
  return ok({ code: g.code });
}

export function removeMember(groups, uid, id, key) {
  const { g, e } = owned(groups, uid, id); if (e) return e;
  const m = g.members.find(x => memberKey(g.id, x.uid) === key);
  if (!m) return err(404, 'no such member');
  if (m.uid === uid) return err(400, 'leave the group instead');
  g.members = g.members.filter(x => x !== m);
  return ok({ removed: true });
}

export function deleteGroup(groups, uid, id) {
  const { e } = owned(groups, uid, id); if (e) return e;
  groups.splice(groups.findIndex(x => x.id === id), 1);
  return ok({ deleted: true });
}

/* ---------------- challenges ---------------- */

// A challenge is a goal with dates that everyone in the group sees and works toward:
//   g.challenges = [{ id, title, metric, target, team, from, to, by, at }]
// `metric` is what counts: workouts, minutes, days trained, kg moved (volume, only for people who
// share their weights) or records broken. Each person reaches `target` on their own, or with
// `team` everyone adds up toward it. Anyone in the group can start one; whoever started it, or
// whoever runs the group, can delete it.
//   and three of the app's own challenges, shared: weeks with a workout (the monthly "every week"
//   one), monthly challenges completed (S.challenges[month].done), advent doors done (S.advent).
export const CHALLENGE_METRICS = ['workouts', 'minutes', 'days', 'weeks', 'volume', 'records', 'monthly', 'advent'];
export const CHALLENGES_MAX = 20;
export const TITLE_MAX = 60;
const TARGET_MAX = 10000000;
const DAYS_GRID_MAX = 31; // a day-by-day grid only for a month or less

/** Start a challenge in group `id`. `body` = { title, metric, target, team, from, to }. */
export function createChallenge(groups, uid, id, body, { now = Date.now(), cid = crypto.randomBytes(6).toString('base64url') } = {}) {
  const g = groups.find(x => x.id === id);
  if (!g || !g.members.some(m => m.uid === uid)) return err(404, 'not in that group');
  const title = cleanName(body?.title).slice(0, TITLE_MAX);
  const metric = CHALLENGE_METRICS.includes(body?.metric) ? body.metric : null;
  const target = Number.isInteger(+body?.target) && +body.target >= 1 && +body.target <= TARGET_MAX ? +body.target : null;
  const r = cleanRange(body?.from, body?.to);
  if (!title || !metric || !target || !r) return err(400, 'a title, a metric, a target and two dates are required');
  const list = Array.isArray(g.challenges) ? g.challenges : [];
  if (list.length >= CHALLENGES_MAX) return err(409, 'too many challenges');
  g.challenges = [...list, { id: cid, title, metric, target, team: body.team === true, from: r.from, to: r.to, by: uid, at: now }];
  return ok({ id: cid });
}

/** Delete challenge `cid` of group `id`: whoever started it, or whoever runs the group. */
export function deleteChallenge(groups, uid, id, cid) {
  const g = groups.find(x => x.id === id);
  if (!g || !g.members.some(m => m.uid === uid)) return err(404, 'not in that group');
  const c = (g.challenges || []).find(x => x.id === cid);
  if (!c) return err(404, 'no such challenge');
  if (c.by !== uid && g.owner !== uid) return err(403, 'only who started it or runs the group can do that');
  g.challenges = g.challenges.filter(x => x !== c);
  return ok({ deleted: true });
}

/** Monday of the week of an ISO day: the week key the app's "every week" challenge uses. */
const mondayOf = iso => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

/** Monthly challenges completed in the months the range touches, three a month at most. */
function monthlyDone(S, from, to) {
  const ch = S && typeof S.challenges === 'object' && S.challenges ? S.challenges : {};
  let n = 0;
  for (const [ym, m] of Object.entries(ch)) {
    if (!/^\d{4}-\d{2}$/.test(ym) || ym < from.slice(0, 7) || ym > to.slice(0, 7)) continue;
    n += Math.min(3, new Set(Array.isArray(m?.done) ? m.done.filter(x => typeof x === 'string') : []).size);
  }
  return n;
}

/** Advent doors done in the year the range starts in (lib/advent.js keeps S.advent = { year, done }). */
function adventDone(S, from) {
  const a = S?.advent;
  if (!a || Number(a.year) !== Number(from.slice(0, 4)) || !Array.isArray(a.done)) return 0;
  return new Set(a.done.filter(d => Number.isInteger(d) && d >= 1 && d <= 24)).size;
}

const valueOf = (st, metric, S, c) => {
  switch (metric) {
    case 'days': return st.days.length;
    case 'weeks': return new Set(st.days.map(mondayOf)).size;
    case 'records': return st.prs;
    case 'volume': return st.volume ?? null;
    case 'minutes': return st.minutes;
    case 'monthly': return monthlyDone(S, c.from, c.to);
    case 'advent': return adventDone(S, c.from);
    default: return st.workouts;
  }
};

/**
 * A challenge with everyone's progress up to `today`: { ...challenge, status, total, done, members:
 * [{ alias, me, value, done, days? }] }. A volume challenge leaves out who does not share weights.
 */
export function challengeView(c, rows, uid, today, isOwner) {
  const status = today < c.from ? 'upcoming' : today > c.to ? 'ended' : 'active';
  const end = today < c.to ? today : c.to;
  const grid = (Date.parse(c.to + 'T12:00:00Z') - Date.parse(c.from + 'T12:00:00Z')) / 86400000 < DAYS_GRID_MAX && c.metric === 'days';
  const members = rows.map(({ S, alias, me, lifts }) => {
    const st = status === 'upcoming' ? { workouts: 0, minutes: 0, prs: 0, days: [], volume: 0 } : rangeStats(S, c.from, end, { lifts });
    const value = c.metric === 'volume' && !lifts ? null : status === 'upcoming' ? 0 : valueOf(st, c.metric, S, c);
    if (value == null) return null;
    return { alias, me, value, done: !c.team && value >= c.target, ...(grid ? { days: st.days } : {}) };
  }).filter(Boolean).sort((a, b) => b.value - a.value || a.alias.localeCompare(b.alias));
  const total = members.reduce((t, m) => t + m.value, 0);
  const { by, ...rest } = c;
  return {
    ...rest, status, total, members, mine: by === uid, canDelete: by === uid || isOwner,
    done: c.team ? total >= c.target : members.filter(m => m.done).length,
  };
}

/**
 * The groups of `uid` with their boards and challenges. `people` maps uid → { name, S } for accounts
 * that are not disabled; members of a disabled account are left off the board, not out of the group.
 * `range` ({ from, to }) adds each member's numbers over a range of your own.
 */
export function myGroups(groups, uid, people, today, range = null) {
  return mine(groups, uid).map(g => {
    const isOwner = g.owner === uid;
    const present = g.members.filter(m => people.has(m.uid));
    const b = boardOf(present.map(m => ({
      ...people.get(m.uid), me: m.uid === uid,
      extra: { owner: m.uid === g.owner, ...(isOwner ? { key: memberKey(g.id, m.uid) } : {}) },
    })), today, range);
    const rows = present.map(m => {
      const p = people.get(m.uid);
      const s = groupSettings(p.S);
      return { S: p.S, alias: s.alias || cleanName(p.name).slice(0, 24) || '?', me: m.uid === uid, lifts: s.lifts };
    });
    const challenges = (Array.isArray(g.challenges) ? g.challenges : [])
      .map(c => challengeView(c, rows, uid, today, isOwner))
      .sort((a, b) => ['active', 'upcoming', 'ended'].indexOf(a.status) - ['active', 'upcoming', 'ended'].indexOf(b.status) || (a.to < b.to ? -1 : 1));
    return { id: g.id, name: g.name, code: g.code, isOwner, count: b.members.length, ...b, challenges };
  });
}
