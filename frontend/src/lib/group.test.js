import { describe, it, expect, vi } from 'vitest'
import { groupOf, fetchGroup, fetchGroups, groupAction, joinLink, showCode, placeOf, rankBy } from './group.js'

describe('group', () => {
  it('reads the switch, the name, the area and the Home group', () => {
    expect(groupOf({})).toEqual({ share: false, alias: '', area: '', main: '', lifts: false, body: false })
    expect(groupOf({ group: { share: true, alias: 'Dominic', area: 'IT', main: 'g1', lifts: true, body: 'yes' } })).toEqual({ share: true, alias: 'Dominic', area: 'IT', main: 'g1', lifts: true, body: false })
  })
  it('shares a place on equal counts', () => {
    const m = [{ week: 4, month: 9 }, { week: 4, month: 5 }, { week: 2, month: 5 }]
    expect([0, 1, 2].map(i => placeOf(m, i))).toEqual([1, 1, 3])
    expect([0, 1, 2].map(i => placeOf(m, i, x => x.month))).toEqual([1, 2, 2])
  })
  it('builds a join link and shows a code in two halves', () => {
    expect(joinLink('ABCDEFGH', 'https://gym.example')).toBe('https://gym.example/#/group?join=ABCDEFGH')
    expect(showCode('ABCDEFGH')).toBe('ABCD-EFGH')
  })
  it('asks the server and posts changes as JSON', async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ groups: [{ id: 'g1' }] }) }))
    expect(await fetchGroups('2026-11-18', f)).toEqual([{ id: 'g1' }])
    expect(f.mock.calls[0][0]).toBe('/api/groups?today=2026-11-18')
    const p = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'no group has that code' }) }))
    expect(await groupAction('join', { code: 'X' }, p)).toEqual({ ok: false, status: 404, body: { error: 'no group has that code' } })
    expect(p.mock.calls[0][0]).toBe('/api/groups/join')
    expect(JSON.parse(p.mock.calls[0][1].body)).toEqual({ code: 'X' })
    await expect(fetchGroup('2026-11-18', async () => ({ ok: false, status: 401 }))).rejects.toThrow()
  })
})

describe('ranking by metric', () => {
  const m = [
    { alias: 'Ana', week: 3, month: 9, streak: 2, volWeek: 4000, adhWeek: 100, prWeek: 1, bwPct: -1.5 },
    { alias: 'Bo', week: 4, month: 6, streak: 1, adhWeek: 50, prWeek: 2, bwPct: null },
    { alias: 'Cy', week: 1, month: 2, streak: 0, volWeek: 9000, adhWeek: null, prWeek: 0, bwPct: 0.8 },
  ]
  it('ranks those who show a metric, best first, and lists the others apart', () => {
    expect(rankBy(m, 'workouts', 'week').ranked.map(x => x.alias)).toEqual(['Bo', 'Ana', 'Cy'])
    const vol = rankBy(m, 'volume', 'week')
    expect(vol.ranked.map(x => x.alias)).toEqual(['Cy', 'Ana'])
    expect(vol.hidden.map(x => x.alias)).toEqual(['Bo'])
    expect(rankBy(m, 'consistency', 'week').hidden.map(x => x.alias)).toEqual(['Cy'])
    expect(rankBy(m, 'records', 'week').ranked.map(x => x.alias)).toEqual(['Bo', 'Ana', 'Cy'])
  })
  it('ranks body weight change lowest first', () => {
    expect(rankBy(m, 'body', 'week').ranked.map(x => x.alias)).toEqual(['Ana', 'Cy'])
  })
})