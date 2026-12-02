import assert from 'node:assert/strict';
import test from 'node:test';
import { limbMap } from '../src/model.ts';
import { AttemptRecord, ROUTE_HISTORY_KEY, ROUTE_HISTORY_LIMIT, RouteHistory } from '../src/route-results.ts';
import type { RouteOutcome } from '../src/route-results.ts';

const timestamp = '2026-12-02T02:03:04.000Z';
const energy = () => limbMap((limb) => limb === 'leftHand' ? 34 : 62);
const storage = () => {
  const records = new Map<string, string>();
  return { getItem: (key: string) => records.get(key) ?? null, setItem: (key: string, value: string) => { records.set(key, value); } };
};

function finish(run: AttemptRecord, result: RouteOutcome, elapsed = 12) {
  return run.finish({ result, elapsed, remainingEnergy: energy(), energyConsumed: 156, completedAt: timestamp,
    failureReason: result === 'Failed' ? '失去全部支撑' : undefined });
}

test('progress is the highest matching valid contact rank and reserves 100% for a controlled top', () => {
  const run = new AttemptRecord('folded', 1, [
    { holdIds: ['J02', 'T01'], limbs: ['leftHand', 'rightHand'] },
    { holdIds: ['J03'] },
    { holdIds: ['TOP'], limbs: ['leftHand', 'rightHand'] },
  ]);
  run.observe([{ holdId: 'T01', limb: 'rightFoot' }, { holdId: 'optional', limb: 'leftHand' }]);
  assert.equal(run.highestProgress, 0);
  run.observe([{ holdId: 'T01', limb: 'rightHand' }]);
  assert.equal(run.highestProgress, .25);
  run.observe([{ holdId: 'TOP', limb: 'leftHand' }]);
  assert.equal(run.highestProgress, .75);
  run.observe([]);
  assert.equal(run.highestProgress, .75);
  run.dyno();
  run.dyno();
  run.fall();
  const loss = finish(run, 'Failed');
  assert.equal(loss.highestProgress, .75);
  assert.equal(loss.completionTime, null);
  assert.equal(loss.elapsedTime, 12);
  assert.equal(loss.dynoCount, 2);
  assert.equal(loss.fallCount, 1);
  assert.equal(loss.failureReason, '失去全部支撑');
  assert.equal(loss.completedAt, timestamp);
  assert.equal(loss.energyConsumed, 156);
  assert.deepEqual(loss.remainingEnergy, energy());
  const win = finish(new AttemptRecord('folded', 2, []), 'Completed', 18.5);
  assert.equal(win.highestProgress, 1);
  assert.equal(win.completionTime, 18.5);
  assert.equal(win.failureReason, null);
  assert.equal(finish(run, 'Completed'), loss);
});

test('route history preserves numbers on refresh and separates the fastest successful run from failed runs', () => {
  const store = storage();
  let journal = new RouteHistory(store);
  const abandoned = journal.begin('folded');
  assert.equal(abandoned, 1);
  journal = new RouteHistory(store);
  const submit = (routeId: string, outcome: RouteOutcome, elapsed: number) => {
    const entry = finish(new AttemptRecord(routeId, journal.begin(routeId), []), outcome, elapsed);
    assert.equal(journal.record(entry), true);
    assert.equal(journal.record(entry), false);
    return entry;
  };
  assert.equal(submit('folded', 'Failed', 3).attemptNumber, 2);
  submit('folded', 'Completed', 10);
  const fastest = submit('folded', 'Completed', 8);
  submit('folded', 'Completed', 8);
  assert.equal(submit('other', 'Completed', 4).attemptNumber, 1);
  journal = new RouteHistory(store);
  assert.deepEqual(journal.history('folded').map((run) => run.attemptNumber), [5, 4, 3, 2]);
  assert.deepEqual(journal.best('folded'), fastest);
  assert.equal(journal.best('other')?.completionTime, 4);
  assert.equal(journal.attempts('folded'), 5);
  assert.equal(journal.begin('folded'), 6);
});

test('bounded history retains an older best and treats malformed records and denied storage safely', () => {
  const store = storage();
  let journal = new RouteHistory(store);
  const first = finish(new AttemptRecord('folded', journal.begin('folded'), []), 'Completed', 6);
  journal.record(first);
  for (let index = 0; index < ROUTE_HISTORY_LIMIT + 1; index++) {
    journal.record(finish(new AttemptRecord('folded', journal.begin('folded'), []), 'Failed', index));
  }
  const saved = JSON.parse(store.getItem(ROUTE_HISTORY_KEY)!);
  saved.routes[0].records.unshift({ ...first, routeId: 'unrelated' }, { attemptNumber: 500 });
  store.setItem(ROUTE_HISTORY_KEY, JSON.stringify(saved));
  journal = new RouteHistory(store);
  assert.equal(journal.history('folded').length, ROUTE_HISTORY_LIMIT);
  assert.equal(journal.history('folded').some((entry) => entry.attemptNumber === 1), false);
  assert.deepEqual(journal.best('folded'), first);
  assert.equal(journal.history('unrelated').length, 0);
  assert.equal(journal.begin('folded'), ROUTE_HISTORY_LIMIT + 3);
  store.setItem(ROUTE_HISTORY_KEY, 'broken json');
  assert.equal(new RouteHistory(store).attempts('folded'), 0);
  const denied = new RouteHistory({ getItem() { throw Error('unavailable'); }, setItem() { throw Error('unavailable'); } });
  assert.equal(denied.begin('folded'), 1);
  assert.ok(denied.record(first));
  assert.deepEqual(denied.history('folded'), [first]);
});
