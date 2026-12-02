// Groups (fork module "group"): people on this server who train together. Anyone can create a group
// and share its join code (or a link carrying it); you can be in several; joining a group is the
// consent to show it how often you train. The server keeps the groups (api/groups.js); the profile
// keeps only how you appear on the boards and whether you show on the whole server's board:
// S.group = { share, alias, area, main }, a plain setting that syncs like any other.

export const ALIAS_MAX = 24
export const AREA_MAX = 24
export const NAME_MAX = 40

const clip = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').slice(0, n) : '')

/**
 * { share, alias, area, main, lifts, body } of this profile. `main` is the group the Home card shows;
 * `lifts` shows your weights on the boards (volume, best lifts), `body` your body weight change in %.
 */
export function groupOf(S) {
  const g = S && typeof S.group === 'object' && S.group ? S.group : {}
  return {
    share: g.share === true, alias: clip(g.alias, ALIAS_MAX), area: clip(g.area, AREA_MAX), main: typeof g.main === 'string' ? g.main : '',
    lifts: g.lifts === true, body: g.body === true,
  }
}

/**
 * The metrics a board can rank by. `get(m, period)` is a member's value, null when they do not
 * show it; `low` ranks the lowest first.
 */
// `custom` reads the numbers the server worked out over a range of your own (member.range).
const pick = (m, p, week, month, range) => (p === 'custom' ? m.range?.[range] : p === 'week' ? m[week] : m[month])
export const METRICS = {
  workouts: { get: (m, p) => pick(m, p, 'week', 'month', 'workouts') ?? 0 },
  minutes: { get: (m, p) => pick(m, p, 'minWeek', 'minMonth', 'minutes') ?? 0 },
  volume: { get: (m, p) => pick(m, p, 'volWeek', 'volMonth', 'volume') ?? null },
  records: { get: (m, p) => pick(m, p, 'prWeek', 'prMonth', 'prs') ?? 0 },
  consistency: { get: (m, p) => pick(m, p, 'adhWeek', 'adhMonth', 'adh') ?? null },
  body: { get: m => m.bwPct ?? null, low: true },
}

/** Members ranked by `metric` over `period`: who shows it first (best first), the others after. */
export function rankBy(members, metric, period) {
  const { get, low } = METRICS[metric] || METRICS.workouts
  const has = (members || []).filter(m => get(m, period) != null)
  const not = (members || []).filter(m => get(m, period) == null)
  has.sort((a, b) => (low ? get(a, period) - get(b, period) : get(b, period) - get(a, period)) || b.streak - a.streak || a.alias.localeCompare(b.alias))
  return { ranked: has, hidden: not.sort((a, b) => a.alias.localeCompare(b.alias)) }
}

const get = async (url, fetchFn) => {
  const res = await fetchFn(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
  if (!res.ok) throw new Error('group ' + res.status)
  return res.json()
}

/** The whole server's board (only for profiles that share): { joined, count, members, totals }. */
export const fetchGroup = (today, fetchFn = globalThis.fetch, range = null) => get(`/api/group?today=${encodeURIComponent(today)}${rangeQuery(range)}`, fetchFn)

/** Your groups with their boards: [{ id, name, code, isOwner, count, members, totals }]. */
export async function fetchGroups(today, fetchFn = globalThis.fetch, range = null) {
  return (await get(`/api/groups?today=${encodeURIComponent(today)}${rangeQuery(range)}`, fetchFn)).groups || []
}

/** `&from=…&to=…` for a range of your own, or nothing. */
export const rangeQuery = r => (r && r.from && r.to ? `&from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}` : '')

/** Start a challenge, or delete one, in group `id`. Resolves like groupAction. */
export const startChallenge = (id, c, fetchFn) => groupAction('challenge', { id, ...c }, fetchFn)
export const deleteChallenge = (id, challenge, fetchFn) => groupAction('challenge-delete', { id, challenge }, fetchFn)

/**
 * Ready-made challenges, from the app's own ones: { key, metric, target, team, from, to, title }
 * around `today`. Titles are English source strings, translated where shown.
 */
export function challengePresets(today) {
  const [y, m] = today.split('-').map(Number)
  const pad = n => String(n).padStart(2, '0')
  const monthEnd = `${y}-${pad(m)}-${pad(new Date(y, m, 0).getDate())}`
  const monthStart = `${y}-${pad(m)}-01`
  const out = [
    { key: 'workouts', metric: 'workouts', target: 12, team: false, from: monthStart, to: monthEnd, title: '12 workouts this month' },
    { key: 'weeks', metric: 'weeks', target: 4, team: false, from: monthStart, to: monthEnd, title: 'Train every week this month' },
    { key: 'team', metric: 'minutes', target: 3000, team: true, from: monthStart, to: monthEnd, title: '3,000 minutes together this month' },
    { key: 'monthly', metric: 'monthly', target: 3, team: false, from: monthStart, to: monthEnd, title: 'All three monthly challenges' },
    { key: 'records', metric: 'records', target: 3, team: false, from: monthStart, to: monthEnd, title: '3 new records this month' },
  ]
  if (m >= 10) {
    out.unshift(
      { key: 'advent-days', metric: 'days', target: 24, team: false, from: `${y}-12-01`, to: `${y}-12-24`, title: 'Advent: train on 24 days' },
      { key: 'advent', metric: 'advent', target: 24, team: false, from: `${y}-12-01`, to: `${y}-12-24`, title: 'Advent calendar: all 24 doors' },
    )
  }
  return out
}

/** One change to a group: 'create' | 'join' | 'leave' | 'rename' | 'code' | 'remove' | 'delete'. Resolves { ok, status, body }. */
export async function groupAction(action, body, fetchFn = globalThis.fetch) {
  const res = await fetchFn(`/api/groups/${action}`, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body || {}),
  })
  let data = {}
  try { data = await res.json() } catch { /* an empty answer */ }
  return { ok: res.ok, status: res.status, body: data }
}

/** The link that opens the app on "join this group". */
export const joinLink = (code, origin = globalThis.location?.origin || '') => `${origin}/#/group?join=${encodeURIComponent(code)}`

/** A code shown in two halves so it reads out loud: ABCD-EFGH. */
export const showCode = c => (String(c || '').length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : String(c || ''))

/** Position on a board, 1-based, sharing a place on equal counts. */
export function placeOf(members, i, count = m => m.week) {
  if (!members?.[i]) return 0
  let p = i
  while (p > 0 && count(members[p - 1]) === count(members[i])) p--
  return p + 1
}
