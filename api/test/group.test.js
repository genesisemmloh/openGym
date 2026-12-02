import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupSettings, memberStats, groupBoard, boardOf, liftBests, commonLifts, todayFrom } from '../group.js';

const T = '2026-11-18'; // a Wednesday
const at = (d, min) => ({ d, start: new Date(d + 'T10:00:00Z').getTime(), end: new Date(d + 'T10:00:00Z').getTime() + min * 60000 });

test('group settings share only when switched on, and trim the names', () => {
  assert.deepEqual(groupSettings({}), { share: false, alias: '', area: '', lifts: false, body: false });
  assert.deepEqual(groupSettings({ group: { share: true, alias: '  Dominic  ', area: 'IT', lifts: true } }), { share: true, alias: 'Dominic', area: 'IT', lifts: true, body: false });
  assert.equal(groupSettings({ group: { share: 'yes' } }).share, false);
});

test('member stats count this week (Monday first), this month and minutes', () => {
  const S = { workouts: [at('2026-11-16', 60), at('2026-11-18', 45), at('2026-11-10', 50), at('2026-10-30', 40), at('2026-11-19', 30)] };
  const s = memberStats(S, T);
  assert.equal(s.week, 2);
  assert.equal(s.month, 3);
  assert.equal(s.minWeek, 105);
  assert.equal(s.minMonth, 155);
  assert.ok(s.streak >= 1);
});

test('the board shows only people who share, and nothing to someone who does not', () => {
  const people = [
    { uid: 'a', name: 'Ana', S: { group: { share: true, area: 'HR' }, workouts: [at('2026-11-17', 30)] } },
    { uid: 'b', name: 'Bo', S: { group: { share: true, alias: 'Dominic', area: 'IT' }, workouts: [at('2026-11-16', 30), at('2026-11-17', 30)] } },
    { uid: 'c', name: 'Cy', S: { workouts: [at('2026-11-16', 30)] } },
  ];
  const outsider = groupBoard(people, 'c', T);
  assert.deepEqual(outsider, { joined: false, count: 2, members: [], totals: null, lifts: [] });
  const board = groupBoard(people, 'a', T);
  assert.equal(board.joined, true);
  assert.deepEqual(board.members.map(m => [m.alias, m.area, m.week, m.me]), [['Dominic', 'IT', 2, false], ['Ana', 'HR', 1, true]]);
  assert.deepEqual(board.totals, { week: 3, month: 3, minMonth: 90, volMonth: 0 });
  assert.equal(JSON.stringify(board).includes('workouts'), false);
});

test('today follows the app within a day of the server', () => {
  const now = new Date('2026-11-18T23:30:00Z').getTime();
  assert.equal(todayFrom('2026-11-19', now), '2026-11-19');
  assert.equal(todayFrom('2026-12-30', now), '2026-11-18');
  assert.equal(todayFrom('bad', now), '2026-11-18');
});

// A workout with one lift: sets of [kg, reps], all done.
const lift = (d, id, sets, extra = {}) => ({ ...at(d, 50), entries: [{ id, sets: sets.map(([w, r]) => ({ w, r, done: true })) }], ...extra });
const BENCH = '0025', SQUAT = '1760';

test('records, volume and how much of the week plan was kept', () => {
  const S = {
    week: { 1: ['r1'], 3: ['r2'] }, // Monday and Wednesday planned
    workouts: [
      lift('2026-11-09', BENCH, [[60, 10]]),
      lift('2026-11-16', BENCH, [[62.5, 10], [62.5, 8]]),            // a record (beats 60 x 10)
      lift('2026-11-18', BENCH, [[50, 10], [40, 5]]), // no record; its second set is a warm-up
    ],
  };
  S.workouts[2].entries[0].sets[1] = { w: 40, r: 5, done: true, warmup: true };
  const s = memberStats(S, T, { lifts: true });
  assert.equal(s.prWeek, 1);
  assert.equal(s.prMonth, 1);
  assert.equal(s.volWeek, 62.5 * 10 + 62.5 * 8 + 50 * 10); // warm-ups are not work
  assert.equal(s.adhWeek, 100);   // Monday and Wednesday both trained
  assert.equal(s.adhMonth, 50);   // planned Nov 2, 4, 9, 11, 16, 18; trained 9, 16, 18
  const noLifts = memberStats(S, T);
  assert.equal('volWeek' in noLifts, false);
  assert.equal('bwPct' in noLifts, false);
});

test('a loop or no plan has no adherence, and body weight only shows as a change in %', () => {
  assert.equal(memberStats({ scheduleMode: 'rotation', week: { 1: ['r'] }, workouts: [] }, T).adhWeek, null);
  assert.equal(memberStats({ workouts: [] }, T).adhWeek, null);
  const S = { unit: 'kg', bodyweight: [{ d: '2026-10-10', w: 92 }, { d: '2026-10-28', w: 90 }, { d: '2026-11-17', w: 88.2 }], workouts: [] };
  assert.equal(memberStats(S, T, { body: true }).bwPct, -2); // from the first weigh-in of the last 30 days
});

test('lifts compare in kg across units, only between people who share them, relative only with body weight', () => {
  assert.deepEqual([...liftBests({ unit: 'lb', workouts: [lift('2026-11-16', BENCH, [[225, 1]])] }, T)].map(([id, kg]) => [id, Math.round(kg)]), [[BENCH, 102]]);
  const people = [
    { S: { workouts: [lift('2026-11-16', BENCH, [[100, 1]]), lift('2026-11-16', SQUAT, [[30, 10]])], bodyweight: [{ d: '2026-11-15', w: 80 }] }, alias: 'Ana', me: true, body: true },
    { S: { workouts: [lift('2026-11-17', BENCH, [[80, 1]])], bodyweight: [{ d: '2026-11-15', w: 60 }] }, alias: 'Bo', me: false, body: false },
  ];
  const l = commonLifts(people, T);
  assert.deepEqual(l.map(x => x.id), [BENCH]); // the squat is only Ana's
  assert.deepEqual(l[0].people, [{ alias: 'Ana', me: true, kg: 100, rel: 1.25 }, { alias: 'Bo', me: false, kg: 80 }]);
});

test('a board shows weights only for people who switched lifts on', () => {
  const b = boardOf([
    { uid: 'a', name: 'Ana', me: true, S: { group: { lifts: true }, workouts: [lift('2026-11-16', BENCH, [[100, 5]])] } },
    { uid: 'b', name: 'Bo', S: { group: {}, workouts: [lift('2026-11-17', BENCH, [[90, 5]])] } },
  ], T);
  const ana = b.members.find(m => m.alias === 'Ana'), bo = b.members.find(m => m.alias === 'Bo');
  assert.equal(ana.volWeek, 500);
  assert.equal('volWeek' in bo, false);
  assert.deepEqual(b.lifts, []); // Bo does not share lifts, so nothing is in common
  assert.equal(b.totals.volMonth, 500);
  assert.equal(JSON.stringify(b).includes('entries'), false);
});