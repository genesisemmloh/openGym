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
export const METRICS = {
  workouts: { get: (m, p) => (p === 'week' ? m.week : m.month) },
  minutes: { get: (m, p) => (p === 'week' ? m.minWeek : m.minMonth) },
  volume: { get: (m, p) => (p === 'week' ? m.volWeek : m.volMonth) ?? null },
  records: { get: (m, p) => (p === 'week' ? m.prWeek : m.prMonth) ?? 0 },
  consistency: { get: (m, p) => (p === 'week' ? m.adhWeek : m.adhMonth) ?? null },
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
export const fetchGroup = (today, fetchFn = globalThis.fetch) => get(`/api/group?today=${encodeURIComponent(today)}`, fetchFn)

/** Your groups with their boards: [{ id, name, code, isOwner, count, members, totals }]. */
export async function fetchGroups(today, fetchFn = globalThis.fetch) {
  return (await get(`/api/groups?today=${encodeURIComponent(today)}`, fetchFn)).groups || []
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
