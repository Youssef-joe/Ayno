// The camera's path from the hero to the gate, and where the three agents are. The page and tools/film both use it.
// Every key: progress, then what the world looks like there. Values between keys are smoothed.
const way = (z) => { const k = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); }; return 7 * Math.sin(Math.max(z - 20, 0) * .030) * k(20, 60, z) * (1 - k(170, 222, z)); };
const DUSK = { low: [.93, .45, .17], mid: [.50, .17, .07], top: [.13, .055, .04], glow: [1, .52, .2], orbc: [1, .80, .52], tone: [1, 1, 1], stars: 0 };
const NIGHT = { low: [.10, .34, .40], mid: [.03, .12, .19], top: [.012, .035, .07], glow: [.28, .58, .60], orbc: [.96, .95, .86], tone: [.44, .78, 1.05], stars: 1 };
const STORM = { low: [.80, .30, .10], mid: [.42, .13, .05], top: [.16, .045, .03], glow: [1, .36, .10], orbc: [1, .6, .3], tone: [.9, .58, .45], stars: 0 };
const DAWN = { low: [1, .72, .46], mid: [.84, .50, .36], top: [.40, .30, .34], glow: [1, .74, .44], orbc: [1, .93, .78], tone: [1.15, 1.12, 1.12], stars: 0 };
const KEYS = [
  { p: 0, eye: [0, 1.7, 0], aim: [0, 1.7, 12], lens: 2, shift: [.72, -.33], sun: [.035, .2, .979], orb: .208, fog: .0135, dust: 0, z: 30, ...DUSK },
  { p: .07, eye: [.30, 2.35, 7.4], aim: [.55, 2.55, 20], lens: 1.55, shift: [0, -.04], sun: [.035, .14, .979], orb: .2, fog: .0135, dust: 0, z: 34, ...DUSK },
  { p: .12, eye: [.62, 2.5, 13.6], aim: [.9, 2.7, 30], lens: 1.3, shift: [0, 0], sun: [.03, .05, .979], orb: .2, fog: .0125, dust: 0, z: 37, ...DUSK },
  { p: .22, eye: [3.5, 9.5, 31], aim: [3.2, 1, 50], lens: 1.55, shift: [0, .12], sun: [-.25, .34, .9], orb: .05, fog: .0100, dust: 0, z: 46, ...NIGHT },
  { p: .33, eye: [way(66) + 4.2, 1.9, 61], aim: [way(68) - .6, 1.7, 69.5], lens: 1.6, shift: [0, -.1], sun: [-.25, .34, .9], orb: .05, fog: .0090, dust: 0, z: 68, ...NIGHT },
  { p: .44, eye: [way(80) - 1.5, 10.5, 76], aim: [way(96) - 4.6, .2, 103], lens: 1.45, shift: [0, .06], sun: [-.25, .34, .9], orb: .05, fog: .0085, dust: 0, z: 93, ...NIGHT },
  { p: .52, eye: [way(84) - 1.6, 9.2, 79.5], aim: [way(96) - 4.6, .8, 103], lens: 1.5, shift: [0, .06], sun: [-.25, .32, .9], orb: .05, fog: .0085, dust: 0, z: 93, ...NIGHT },
  { p: .62, eye: [way(124) + 2.6, 2.4, 120], aim: [way(131), 1.9, 134], lens: 1.6, shift: [0, 0], sun: [.1, .2, .95], orb: .10, fog: .020, dust: .8, z: 131, ...STORM },
  { p: .71, eye: [way(134) + 2.0, 2.0, 131], aim: [way(139), 1.8, 144], lens: 1.7, shift: [0, 0], sun: [.1, .2, .95], orb: .10, fog: .022, dust: 1, z: 139, ...STORM },
  { p: .81, eye: [way(166) + 1.5, 4.2, 160], aim: [0, 9, 232], lens: 1.7, shift: [0, -.12], sun: [.20, .17, .95], orb: .085, fog: .0052, dust: .0, z: 176, ...DAWN },
  { p: .91, eye: [0, 2.6, 203], aim: [0, 8.6, 232], lens: 1.5, shift: [0, 0], sun: [.24, .2, .95], orb: .085, fog: .0035, dust: 0, z: 217, ...DAWN },
  { p: 1, eye: [0, 3.4, 222], aim: [0, 7.4, 240], lens: 1.2, shift: [0, 0], sun: [.24, .22, .95], orb: .085, fog: .0030, dust: 0, z: 236, ...DAWN },
];
const mix = (a, b, t) => Array.isArray(a) ? a.map((x, i) => x + (b[i] - x) * t) : a + (b - a) * t;
function at(p, tall) {
  let i = 0; while (i < KEYS.length - 2 && p > KEYS[i + 1].p) i++;
  const a = KEYS[i], b = KEYS[i + 1], u = (p - a.p) / (b.p - a.p), smooth = u * u * (3 - 2 * u), out = {};
  const tangent = (k, name, n) => { const q = KEYS[k - 1], r = KEYS[k + 1]; if (!q || !r) return 0; const v = (x) => n === undefined ? x[name] : x[name][n]; return (v(r) - v(q)) / (r.p - q.p); };
  for (const name of Object.keys(a)) {
    if (!['eye', 'aim', 'z'].includes(name)) { out[name] = mix(a[name], b[name], smooth); continue; }
    // The camera and the walkers keep their speed through a key
    const h = b.p - a.p, one = (x, y, n) => { const u2 = u * u, u3 = u2 * u; return x * (2 * u3 - 3 * u2 + 1) + tangent(i, name, n) * h * .6 * (u3 - 2 * u2 + u) + y * (3 * u2 - 2 * u3) + tangent(i + 1, name, n) * h * .6 * (u3 - u2); };
    out[name] = Array.isArray(a[name]) ? a[name].map((x, n) => one(x, b[name][n], n)) : one(a[name], b[name]);
  }
  out.folk = [0, 1, 2].map((i) => { const z = out.z - i * 2.4; return [way(z) + [-.5, .75, -.9][i], z]; });
  // A phone sees the same path through a wider lens. At the start both match the hero
  const hero = Math.max(0, 1 - p / .07);
  if (tall) { out.lens *= 1 - .46 * hero - .28 * (1 - hero); out.shift = [0, p < .07 ? out.shift[1] - .02 * hero : out.shift[1]]; }
  out.roll = Math.sin(p * 9) * .018 * (1 - hero); out.turn = -.3 + .3 * Math.min(1, p / .07);
  return out;
}
// Where a point of the world lands in the picture: x and y in half picture heights from the middle, and its distance
const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function project(s, point) {
  const f = unit(s.aim.map((x, i) => x - s.eye[i])), rx = unit([f[2], 0, -f[0]]), ry = [f[1] * rx[2] - f[2] * rx[1], f[2] * rx[0] - f[0] * rx[2], f[0] * rx[1] - f[1] * rx[0]];
  const d = point.map((x, i) => x - s.eye[i]), far = dot(d, f), x = s.lens * dot(d, rx) / far, y = s.lens * dot(d, ry) / far, c = Math.cos(s.roll), n = Math.sin(s.roll);
  return { x: c * x - n * y + s.shift[0], y: n * x + c * y + s.shift[1], far };
}
globalThis.journey = { at, project };
