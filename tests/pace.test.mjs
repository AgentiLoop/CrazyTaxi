import test from 'node:test';
import assert from 'node:assert/strict';
import { Pace } from '../src/pace.js';

/** Runs a screen of 60 Hz for some seconds on a computer that needs `cost(share)` ms a picture; when pictures were drawn. */
function run(pace, seconds, cost, from = 0) {
  const drawn = [];
  let free = from;
  for (let turn = 0; turn < seconds * 60; turn++) {
    const now = from + turn * 1000 / 60;
    if (now < free) continue;
    if (pace.isDue(now)) { drawn.push(now); free = now + cost(pace.share); }
  }
  return drawn;
}
const shelf = () => { const kept = new Map(); return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) }; };
const made = (store) => { const said = []; const pace = new Pace(() => said.push('slow'), () => said.push('size'), store); pace.begin('1440x766x2'); return { said, pace }; };
const gaps = (list) => list.slice(1).map((t, i) => Math.round((t - list[i]) * 60 / 1000));
const heavy = (share) => 5 + 28 * share;

test('a computer that keeps up draws every picture', () => {
  const { pace, said } = made(shelf());
  assert.equal(run(pace, 10, () => 12).length, 600);
  assert.deepEqual(said, []);
  assert.equal(pace.share, 1);
});

test('one that cannot gets 31 a second, of fewer pixels, chosen once', () => {
  const { pace, said } = made(shelf());
  run(pace, 10, heavy);
  const drawn = run(pace, 20, heavy, 10000);
  assert.deepEqual(said, ['slow', 'size']);
  assert.ok(pace.share < 1 && pace.share > 0.6, `${pace.share}`);
  assert.ok(gaps(drawn).every((turns) => turns <= 2));
  assert.ok(drawn.length >= 600 && drawn.length <= 622, `${drawn.length}`);     // one that needs more than a turn cannot make up for one
});

test('light pictures are not drawn more often then', () => {
  const { pace } = made();
  run(pace, 10, heavy);
  assert.ok(Math.abs(run(pace, 10, () => 5, 10000).length - 310) < 3);
});

test('the next time it begins with that size, and nothing changes', () => {
  const store = shelf(), first = made(store);
  run(first.pace, 10, heavy);
  const next = made(store);
  assert.equal(next.pace.share, first.pace.share);
  run(next.pace, 10, heavy);
  assert.deepEqual(next.said, ['slow']);
  const other = made(store);
  other.pace.begin('1000x600x1');
  assert.equal(other.pace.share, 1);
});

test('one that was slow only that time has all its pixels again', () => {
  const store = shelf();
  run(made(store).pace, 10, heavy);
  const { pace, said } = made(store);
  assert.ok(pace.share < 1);
  run(pace, 5, () => 6);
  assert.equal(pace.share, 1);
  assert.deepEqual(said, ['size']);
  assert.equal(made(store).pace.share, 1);
});

test('one that is late even then gets fewer still, but never less than half', () => {
  const { pace } = made();
  run(pace, 10, heavy);
  const before = pace.share;
  run(pace, 10, (share) => 45 * share + 5, 10000);
  assert.ok(pace.share < before);
  run(pace, 100, () => 60, 20000);
  assert.equal(pace.share, 0.5);
});

test('a page nobody sees, and one that stands still, say nothing about the computer', () => {
  const { pace, said } = made();
  run(pace, 10, () => 100);
  for (let i = 0; i < 20; i++) pace.isDue(20000 + i * 900);
  assert.deepEqual(said, []);
});
