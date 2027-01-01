// Where agents stand in the desert, and how labels stay apart. node --test test/board/ground.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Walkers, lifts, shapeFor, toScreen } from '../../priv/static/board/ground.js';

const agent = (id, state, more) => ({ id, state, online: true, beat: 0, ...more });
const walk = (crowd, seconds, w = 1440, h = 836, options) => { let list; for (let t = 0; t < seconds; t += 1 / 30) list = crowd.step(1 / 30, w, h, options); return list; };
const at = (crowd, id) => { const { x, z } = crowd.all.get(id); return [x, z]; };
const moved = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test('only a working agent walks; paused and offline ones stand still where they are', () => {
  const crowd = new Walkers(), names = ['w', 'p', 'o'];
  crowd.set(names.map((id) => agent(id, 'working')));
  walk(crowd, 5);
  crowd.set([agent('w', 'working'), agent('p', 'paused'), agent('o', 'working', { online: false })]);
  const before = names.map((id) => at(crowd, id));
  walk(crowd, 5);
  const [w, p, o] = names.map((id, i) => moved(before[i], at(crowd, id)));
  assert.ok(w > 2, `walked ${w}`); assert.equal(p, 0); assert.equal(o, 0);
  assert.ok(crowd.all.get('w').lamp > .95); assert.ok(crowd.all.get('p').lamp < .5); assert.ok(crowd.all.get('o').lamp < .01);
});

test('an agent with a question comes to the front, and goes back to work after the answer', () => {
  const crowd = new Walkers();
  crowd.set([agent('a', 'working'), agent('b', 'working'), agent('c', 'ready')]);
  walk(crowd, 2);
  crowd.set([agent('a', 'asking'), agent('b', 'working'), agent('c', 'ready')]);
  assert.equal(walk(crowd, 12).at(-1).id, 'a', 'the one in front is drawn last');
  const there = at(crowd, 'a');
  walk(crowd, 2);
  assert.ok(moved(there, at(crowd, 'a')) < .3, 'it waits there');
  crowd.set([agent('a', 'working'), agent('b', 'working'), agent('c', 'ready')]);
  walk(crowd, 6);
  assert.ok(moved(there, at(crowd, 'a')) > 2);
});

test('the lamp goes out when an agent has ended, and only then; later it fades', () => {
  const crowd = new Walkers();
  crowd.set([agent('a', 'working')], 0); walk(crowd, 3, 1440, 836, { now: 0 });
  assert.ok(crowd.all.get('a').lamp > .9);
  crowd.set([agent('a', 'ended', { online: false })], 0);
  const where = at(crowd, 'a');
  assert.equal(walk(crowd, 3, 1440, 836, { now: 3_000 }).length, 1);
  assert.ok(crowd.all.get('a').lamp < .01); assert.deepEqual(at(crowd, 'a'), where);
  assert.equal(walk(crowd, 5, 1440, 836, { now: 30_000 }).length, 0);
});

test('agents that ended before you came are not shown', () => {
  const crowd = new Walkers();
  crowd.set([agent('old', 'ended'), agent('a', 'ready')]);
  assert.deepEqual([...crowd.all.keys()], ['a']);
});

test('everyone stays inside the window, at every shape of window', () => {
  const states = ['working', 'asking', 'ready', 'paused', 'working'];
  for (const [w, h] of [[390, 714], [360, 560], [768, 900], [1024, 640], [1440, 836], [1920, 1000], [2560, 1000]]) {
    const crowd = new Walkers();
    crowd.set(Array.from({ length: 10 }, (_, i) => agent(`a${i}`, states[i % 5])));
    for (let i = 0; i < 20; i++) for (const a of walk(crowd, 1, w, h)) {
      const { x, y } = toScreen(shapeFor(w, h), w, h, [a.x, .9, a.z]);
      assert.ok(x > 0 && x < w && y > 0 && y < h, `${a.state} at ${Math.round(x)},${Math.round(y)} in ${w}x${h}`);
    }
  }
});

test('everyone moves out from behind an open card', () => {
  const crowd = new Walkers();
  crowd.set(['working', 'asking', 'ready', 'working', 'asking'].map((state, i) => agent(`a${i}`, state)));
  walk(crowd, 5);
  walk(crowd, 15, 1440, 836, { covered: 370 });
  for (let i = 0; i < 20; i++) for (const a of walk(crowd, 1, 1440, 836, { covered: 370 })) assert.ok(toScreen(shapeFor(1440, 836), 1440, 836, [a.x, .9, a.z]).x < 1070, a.state);
});

test('walkers do not pass through each other', () => {
  const crowd = new Walkers();
  crowd.set(['a', 'b', 'c', 'd', 'e'].map((id) => agent(id, 'working')));
  walk(crowd, 3);
  crowd.set(['a', 'b', 'c', 'd', 'e'].map((id) => agent(id, id === 'c' ? 'paused' : 'working')));
  let closest = 9;
  for (let t = 0; t < 60; t += 1 / 30) { const list = crowd.step(1 / 30, 1440, 836); for (const a of list) for (const b of list) if (a !== b) closest = Math.min(closest, Math.hypot(a.x - b.x, a.z - b.z)); }
  assert.ok(closest > .45, `came within ${closest.toFixed(2)} m`);
});

test('with reduced motion everyone is in place at once', () => {
  const crowd = new Walkers();
  crowd.set([agent('a', 'working'), agent('b', 'asking')]);
  crowd.step(1 / 60, 1440, 836, { still: true });
  const before = [at(crowd, 'a'), at(crowd, 'b')];
  walk(crowd, 3, 1440, 836, { still: true });
  assert.deepEqual([at(crowd, 'a'), at(crowd, 'b')], before);
});

test('labels never cover each other', () => {
  const labels = Array.from({ length: 24 }, (_, i) => ({ x: 200 + (i * 137) % 700, y: 400 + (i * 53) % 120, w: 90 + (i * 31) % 150, h: 50 + (i * 17) % 40 }));
  const up = lifts(labels), boxes = labels.map((l, i) => ({ l: l.x - l.w / 2, r: l.x + l.w / 2, t: l.y - up[i] - l.h, b: l.y - up[i] }));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t);
  assert.ok(up.every((n) => n >= 0));
});
