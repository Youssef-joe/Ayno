// The desert behind the board: its camera, where every agent walks, and where the labels go. No drawing here.
// tools/film/board.mjs renders the two background pictures with the same cameras.

export const SHAPES = {
  wide: { ratio: 16 / 9, eye: [0, 4.6, -20], aim: [-2.6, 2.5, 6], lens: 1.75, shift: [0, 0], middle: -6, reach: 8.2, depth: 3.4, front: -11.6, camp: -1 },
  tall: { ratio: 9 / 16, eye: [0, 6.2, -22], aim: [0, 2.2, 6], lens: 1.55, shift: [0, .1], middle: -6, reach: 2.9, depth: 5, front: -13.6, camp: 1 },
};
export const shapeFor = (w, h) => (w / h < .85 ? SHAPES.tall : SHAPES.wide);

const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** The camera's directions: forward, right, up. */
export function axes({ eye, aim }) {
  const f = unit(aim.map((x, i) => x - eye[i])), r = unit([f[2], 0, -f[0]]);
  return { f, r, u: [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]] };
}
/** The pictures cover the window, so half a picture can be taller than half the window. */
export const halfOf = (shape, w, h) => Math.max(h, w / shape.ratio) / 2;
/** Where a point of the world is in the window, and how many pixels one metre is there. */
export function toScreen(shape, w, h, point) {
  const { f, r, u } = axes(shape), d = point.map((x, i) => x - shape.eye[i]), far = dot(d, f), half = halfOf(shape, w, h), k = shape.lens / far;
  return { x: w / 2 + (k * dot(d, r) + shape.shift[0]) * half, y: h / 2 - (k * dot(d, u) + shape.shift[1]) * half, metre: k * half, far };
}
/** The x in the world that is at pixel `px` of the window, for a point on the ground at depth z. */
function groundX(shape, w, h, px, z) {
  const a = toScreen(shape, w, h, [0, 0, z]).x, b = toScreen(shape, w, h, [1, 0, z]).x;
  return (px - a) / (b - a);
}

const WALK = 1.05, HURRY = 2.6, ROOM = 1.25, LEAVE_MS = 20_000;
const ease = (from, to, dt, pace) => from + (to - from) * (1 - Math.exp(-dt * pace));

/**
 * Where everyone is. An agent's real state decides what it does:
 * working walks, asking comes to the front, ready waits in the camp, paused and offline stand still where they are,
 * ended goes dark where it stands and fades later.
 */
export class Walkers {
  all = new Map();
  /** agents: [{ id, state, online, beat }], beat grows with every step the agent reports. Agents that ended before you came are left out. */
  set(agents, now = Date.now()) {
    const here = new Set();
    for (const { id, state, online, beat } of agents) {
      let w = this.all.get(id);
      if (!w) {
        if (state === 'ended') continue;
        w = { id, x: null, z: 0, heading: 0, pace: 0, gait: 0, lamp: 0, flare: 0, seen: 0, along: null, beat };
        this.all.set(id, w);
      }
      here.add(id);
      if (beat > w.beat) w.flare = 1;
      if (state === 'ended') w.endedAt ??= now;
      Object.assign(w, { state, online, beat });
    }
    for (const id of this.all.keys()) if (!here.has(id)) this.all.delete(id);
  }

  /** Moves everyone by dt seconds. With `still` they are put in their places at once. `covered`: pixels on the right that something else covers. */
  step(dt, w, h, { now = Date.now(), still = false, covered = 0 } = {}) {
    const shape = shapeFor(w, h), list = [...this.all.values()], live = list.filter((a) => a.state !== 'ended');
    // Keep the whole walk in view when the window cuts the sides of the picture
    const edge = (z, side) => groundX(shape, w, h, side < 0 ? w * .07 : w * .93 - covered, z);
    const span = (z) => [Math.max(edge(z, -1), -shape.reach * 1.25), Math.min(edge(z, 1), shape.reach * 1.1)];
    const row = (kind) => live.filter((a) => a.state === kind);
    const asking = row('asking'), ready = row('ready'), walking = live.filter((a) => a.state === 'working' || a.state === 'paused');
    const loop = (along) => { const z = shape.middle + Math.sin(along) * shape.depth, [a, b] = span(z); return [(a + b) / 2 + Math.cos(along) * (b - a) / 2 * .9, z]; };
    walking.forEach((a, i) => { a.along ??= (i / walking.length + .12) * Math.PI * 2; });

    const place = (a) => {
      if (a.state === 'working' || (a.x === null && a.state === 'paused')) return loop(a.along);
      if (a.state === 'asking') {
        const i = asking.indexOf(a), across = Math.max(1, Math.floor((span(shape.front)[1] - span(shape.front)[0]) / 2.1)), z = shape.front + Math.floor(i / across) * 1.7, [l, r] = span(z), n = Math.min(asking.length, across);
        return [(l + r) / 2 + (i % across - (n - 1) / 2) * 2.1, z];
      }
      if (a.state === 'ready') {
        const z0 = shape.camp, [l, r] = span(z0), across = Math.max(2, Math.floor((r - l) / 1.9)), i = ready.indexOf(a);
        return [l + .6 + (i % across) * 1.9 + (Math.floor(i / across) % 2) * .7, z0 + Math.floor(i / across) * 1.6];
      }
      return null; // stands where it is
    };

    for (const a of list) {
      const goal = a.online || a.x === null ? place(a) ?? (a.x === null ? loop(1) : null) : null;
      if (a.x === null || (still && goal)) { [a.x, a.z] = goal; a.heading = a.state === 'working' ? Math.PI / 2 : Math.PI; }
      let pace = 0;
      if (goal && !still) {
        let dx = goal[0] - a.x, dz = goal[1] - a.z;
        const far = Math.hypot(dx, dz), roams = a.state === 'working';
        if (roams && far < 1.2) a.along -= dt * WALK / (shape.reach * .8);
        if (roams || far > .08) {
          // Walk round whoever is in the way
          for (const b of list) {
            const ex = a.x - b.x, ez = a.z - b.z, gap = Math.hypot(ex, ez);
            if (b !== a && b.x !== null && gap < ROOM) { const push = (ROOM - gap) / ROOM * 1.6 * Math.max(far, .6) / (gap || 1); dx += (ex || .1) * push; dz += ez * push; }
          }
          const n = Math.hypot(dx, dz) || 1; pace = roams && far < 2.5 ? WALK : Math.min(HURRY, Math.max(.5, far * .9));
          const move = Math.min(pace * dt, n);
          a.x += dx / n * move; a.z += dz / n * move;
          turn(a, Math.atan2(dx, dz), dt * 4);
        } else turn(a, Math.PI, dt * 3); // face the people watching
      }
      a.pace = ease(a.pace, pace, dt, 8);
      a.gait += dt * a.pace * 4.2;
      const light = !a.online || a.state === 'ended' ? 0 : a.state === 'paused' ? .35 : 1;
      a.lamp = still ? light : ease(a.lamp, light, dt, 3);
      a.flare = still ? 0 : a.flare * Math.exp(-dt * 1.6);
      const leaving = a.endedAt !== undefined && now - a.endedAt > LEAVE_MS;
      a.seen = still ? (leaving ? 0 : 1) : ease(a.seen, leaving ? 0 : a.online || a.state === 'ended' ? 1 : .55, dt, 1.6);
      a.left = leaving && a.seen < .02;
    }
    return list.filter((a) => !a.left).sort((a, b) => b.z - a.z); // far ones first
  }
}
function turn(a, to, most) {
  const off = ((to - a.heading + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  a.heading += Math.max(-most, Math.min(most, off));
}

/** Lifts labels until none covers another. Each: { x, y, w, h }, x its middle and y where it would like to end. Returns how far up each goes. */
export function lifts(labels, gap = 6) {
  const placed = [];
  const order = labels.map((l, i) => [l, i]).sort(([a], [b]) => b.y - a.y), out = new Array(labels.length).fill(0);
  for (const [l, i] of order) {
    let bottom = l.y;
    for (let hit = true; hit;) {
      hit = false;
      for (const p of placed) if (Math.abs(p.x - l.x) < (p.w + l.w) / 2 + gap && bottom > p.top - gap && bottom - l.h < p.bottom + gap) { bottom = p.top - gap - .01; hit = true; }
    }
    placed.push({ x: l.x, w: l.w, top: bottom - l.h, bottom });
    out[i] = l.y - bottom;
  }
  return out;
}
