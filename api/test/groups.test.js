import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGroup, joinGroup, leaveGroup, renameGroup, newGroupCode, removeMember, deleteGroup, myGroups, memberKey, newCode, cleanCode, createChallenge, deleteChallenge } from '../groups.js';
import { rangeStats, cleanRange } from '../group.js';

const T = '2026-11-18';
const at = d => ({ d, start: Date.parse(d + 'T10:00:00Z'), end: Date.parse(d + 'T11:00:00Z') });

test('codes avoid look-alike letters and never repeat', () => {
  const c = newCode(new Set());
  assert.match(c, /^[A-HJKMNP-Z2-9]{8}$/);
  let n = 0;
  const seq = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1];
  assert.equal(newCode(new Set(['AAAAAAAA']), () => seq[n++]), 'BBBBBBBB');
  assert.equal(cleanCode(' gym-4k7p '), 'GYM4K7P');
});

test('create, join with any spelling of the code, and be in several groups', () => {
  const groups = [];
  const a = createGroup(groups, 'ana', 'Oficina IT', { id: 'g1' });
  assert.equal(a.status, 200);
  const b = createGroup(groups, 'bo', 'Amigos', { id: 'g2' });
  assert.equal(joinGroup(groups, 'ana', b.body.code.toLowerCase()).status, 200);
  assert.equal(joinGroup(groups, 'bo', a.body.code).status, 200);
  assert.equal(joinGroup(groups, 'bo', a.body.code).changed, undefined); // twice changes nothing
  assert.equal(joinGroup(groups, 'cy', 'NOPE1234').status, 404);
  assert.equal(createGroup(groups, 'ana', '   ').status, 400);
  const people = new Map([['ana', { name: 'Ana', S: { group: { area: 'HR' }, workouts: [at('2026-11-17')] } }], ['bo', { name: 'Bo', S: { workouts: [at('2026-11-16'), at('2026-11-18')] } }]]);
  const anas = myGroups(groups, 'ana', people, T);
  assert.deepEqual(anas.map(g => [g.name, g.isOwner, g.count]), [['Oficina IT', true, 2], ['Amigos', false, 2]]);
  assert.deepEqual(anas[0].members.map(m => [m.alias, m.week, m.me, !!m.key]), [['Bo', 2, false, true], ['Ana', 1, true, true]]);
  assert.equal(anas[1].members.some(m => m.key), false); // only the owner sees member keys
  assert.deepEqual(anas[0].totals, { week: 3, month: 3, minMonth: 180, volMonth: 0 });
  assert.equal(JSON.stringify(anas).includes('workouts'), false);
});

test('only the owner renames, renews the code, removes and deletes', () => {
  const groups = [];
  const { body } = createGroup(groups, 'ana', 'Team', { id: 'g1' });
  joinGroup(groups, 'bo', body.code);
  assert.equal(renameGroup(groups, 'bo', 'g1', 'X').status, 403);
  assert.equal(renameGroup(groups, 'ana', 'g1', 'Equipo A').body.name, 'Equipo A');
  const old = groups[0].code;
  const fresh = newGroupCode(groups, 'ana', 'g1').body.code;
  assert.notEqual(fresh, old);
  assert.equal(joinGroup(groups, 'cy', old).status, 404);
  assert.equal(removeMember(groups, 'ana', 'g1', memberKey('g1', 'ana')).status, 400);
  assert.equal(removeMember(groups, 'ana', 'g1', memberKey('g1', 'bo')).status, 200);
  assert.equal(groups[0].members.length, 1);
  assert.equal(deleteGroup(groups, 'bo', 'g1').status, 404);
  assert.equal(deleteGroup(groups, 'ana', 'g1').status, 200);
  assert.equal(groups.length, 0);
});

test('the owner leaving hands the group on; the last one out deletes it', () => {
  const groups = [];
  const { body } = createGroup(groups, 'ana', 'Team', { id: 'g1', now: 1 });
  joinGroup(groups, 'bo', body.code, { now: 2 });
  joinGroup(groups, 'cy', body.code, { now: 3 });
  leaveGroup(groups, 'ana', 'g1');
  assert.equal(groups[0].owner, 'bo');
  leaveGroup(groups, 'bo', 'g1');
  leaveGroup(groups, 'cy', 'g1');
  assert.equal(groups.length, 0);
  assert.equal(leaveGroup(groups, 'cy', 'g1').status, 404);
});

test('a range of your own: totals between two dates, and only sane ranges', () => {
  assert.equal(cleanRange('2026-11-10', '2026-11-01'), null);
  assert.equal(cleanRange('2025-01-01', '2026-11-01'), null); // more than a year
  assert.deepEqual(cleanRange('2026-10-01', '2026-11-18'), { from: '2026-10-01', to: '2026-11-18' });
  const S = { week: { 1: ['r'] }, workouts: [at('2026-10-05'), at('2026-10-12'), at('2026-11-02'), at('2026-11-17'), at('2026-09-01')] };
  const r = rangeStats(S, '2026-10-01', '2026-11-18');
  assert.equal(r.workouts, 4);
  assert.equal(r.minutes, 240);
  assert.deepEqual(r.days, ['2026-10-05', '2026-10-12', '2026-11-02', '2026-11-17']);
  assert.equal(r.adh, 43); // 3 of the 7 Mondays from Oct 5 to Nov 16
  const groups = [];
  const { body } = createGroup(groups, 'ana', 'Team', { id: 'g1' });
  joinGroup(groups, 'bo', body.code);
  const people = new Map([['ana', { name: 'Ana', S }], ['bo', { name: 'Bo', S: { workouts: [at('2026-10-20')] } }]]);
  const g = myGroups(groups, 'ana', people, T, { from: '2026-10-01', to: '2026-11-18' })[0];
  assert.deepEqual(g.members.map(m => [m.alias, m.range.workouts]), [['Ana', 4], ['Bo', 1]]);
  assert.equal('days' in g.members[0].range, false); // a board shows totals, not which days
});

test('challenges: anyone starts one, each or as a team, with progress from the training', () => {
  const groups = [];
  const { body } = createGroup(groups, 'ana', 'Team', { id: 'g1' });
  joinGroup(groups, 'bo', body.code);
  assert.equal(createChallenge(groups, 'cy', 'g1', { title: 'x', metric: 'workouts', target: 3, from: '2026-11-01', to: '2026-11-30' }).status, 404);
  assert.equal(createChallenge(groups, 'bo', 'g1', { title: '', metric: 'workouts', target: 3, from: '2026-11-01', to: '2026-11-30' }).status, 400);
  assert.equal(createChallenge(groups, 'bo', 'g1', { title: 'x', metric: 'push', target: 3, from: '2026-11-01', to: '2026-11-30' }).status, 400);
  assert.equal(createChallenge(groups, 'bo', 'g1', { title: '12 in November', metric: 'workouts', target: 2, from: '2026-11-01', to: '2026-11-30' }, { cid: 'c1' }).status, 200);
  createChallenge(groups, 'ana', 'g1', { title: 'Team minutes', metric: 'minutes', target: 300, team: true, from: '2026-11-01', to: '2026-11-30' }, { cid: 'c2' });
  createChallenge(groups, 'ana', 'g1', { title: 'Advent', metric: 'days', target: 24, from: '2026-12-01', to: '2026-12-24' }, { cid: 'c3' });
  createChallenge(groups, 'ana', 'g1', { title: 'Doors', metric: 'advent', target: 24, from: '2026-12-01', to: '2026-12-24' }, { cid: 'c4' });
  createChallenge(groups, 'ana', 'g1', { title: 'Kg', metric: 'volume', target: 1000, from: '2026-11-01', to: '2026-11-30' }, { cid: 'c5' });
  const people = new Map([
    ['ana', { name: 'Ana', S: { group: { lifts: true }, workouts: [at('2026-11-02'), at('2026-11-17')], advent: { year: 2026, done: [1, 2, 2, 30] }, challenges: { '2026-11': { done: ['workouts', 'prs'] } } } }],
    ['bo', { name: 'Bo', S: { workouts: [at('2026-11-10'), at('2026-10-30')] } }],
  ]);
  const g = myGroups(groups, 'bo', people, T)[0];
  const byId = Object.fromEntries(g.challenges.map(c => [c.id, c]));
  assert.deepEqual(byId.c1.members.map(m => [m.alias, m.value, m.done]), [['Ana', 2, true], ['Bo', 1, false]]);
  assert.equal(byId.c1.done, 1);
  assert.equal(byId.c1.mine, true);
  assert.equal(byId.c1.status, 'active');
  assert.equal(byId.c2.total, 180);
  assert.equal(byId.c2.done, false);
  assert.equal(byId.c3.status, 'upcoming');
  assert.deepEqual(byId.c3.members.map(m => m.days), [[], []]); // a month or less shows a day grid
  assert.deepEqual(byId.c4.members.map(m => [m.alias, m.value]), [['Ana', 0], ['Bo', 0]]); // upcoming: nothing counts yet
  assert.deepEqual(byId.c5.members.map(m => m.alias), ['Ana']); // Bo does not share weights
  assert.equal(JSON.stringify(g.challenges).includes('"by"'), false);
  // Ana's advent doors and monthly challenges, once their dates have come
  const dec = myGroups(groups, 'ana', people, '2026-12-05')[0].challenges.find(c => c.id === 'c4');
  assert.equal(dec.members.find(m => m.alias === 'Ana').value, 2);
  // Only the starter or the one who runs the group deletes
  assert.equal(deleteChallenge(groups, 'bo', 'g1', 'c2').status, 403);
  assert.equal(deleteChallenge(groups, 'ana', 'g1', 'c1').status, 200); // runs the group
  assert.equal(deleteChallenge(groups, 'bo', 'g1', 'nope').status, 404);
});
