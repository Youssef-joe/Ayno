// Draws the agents in the desert. What they do comes from their real state; ground.js decides where they stand.
import { Walkers, axes, halfOf, lifts, shapeFor, toScreen } from './ground.js';

const HEAD = 2.05, LAMP = { working: [.22, .95, .86], ready: [.92, .80, .62], asking: [1, .60, .16], paused: [.86, .42, .36], ended: [0, 0, 0] };
const VERTEX = 'attribute vec2 p; uniform vec4 box; void main(){ gl_Position = vec4(mix(box.xy, box.zw, p), 0., 1.); }';
// One walker: its robe, its shadow and the light of its lamp on the sand. Drawn only in the small box around it
const WALKER = `precision highp float;
uniform vec2 res, shift, place; uniform vec3 eye, f, r, u, lampc; uniform float lens, halfp, turn, gait, pace, lamp, flare, seen;
float smin(float a, float b, float k){ float h = clamp(.5+.5*(b-a)/k, 0., 1.); return mix(b, a, h)-k*h*(1.-h); }
const vec3 HAND = vec3(-.50, .90, .26);
vec3 hand(){ return HAND+vec3(0., .03*sin(gait*2.), .07*sin(gait)*pace); }
float robe(vec3 p){
  p.y -= abs(sin(gait))*.035*pace; p.z -= p.y*.05*pace;
  float a = clamp(p.y/1.32, 0., 1.), low = 1.-a; vec3 q = p; q.z += .34*low*low-.05; q.x += .07*sin(gait+p.y*1.5)*low*pace; q.z += .06*sin(gait*2.+p.y*4.)*low*pace; q.x *= 1.+.10*sin(p.y*3.+1.);
  float fold = .022*sin(atan(q.x, q.z)*9.+p.y*2.+sin(gait)*pace)*low;
  float body = max(length(q.xz*vec2(1.,.86))-mix(.50, .15, pow(a, .62))-fold, abs(p.y-.66)-.66);
  float hood = length((p-vec3(0.,1.43,.07))*vec3(1.08,.80,.92))-.205, peak = length((p-vec3(0.,1.60,-.09))*vec3(1.5,1.1,.8))-.10;
  vec3 m = p-vec3(-.14,1.06,.08), n = hand()+vec3(0.,.02,-.02)-vec3(-.14,1.06,.08); float arm = length(m-n*clamp(dot(m,n)/dot(n,n), 0., 1.))-.07;
  return smin(smin(body, smin(hood, peak, .12), .15), arm, .08)*.66;
}
void main(){
  vec2 uv = (gl_FragCoord.xy-res*.5)/halfp-shift; vec3 d = normalize(f*lens+r*uv.x+u*uv.y);
  float cs = cos(turn), sn = sin(turn); mat2 M = mat2(cs, sn, -sn, cs); // into the walker's own directions
  vec3 o = eye-vec3(place.x, 0., place.y), L = normalize(vec3(-.24, .42, .9)); o.xz = M*o.xz; d.xz = M*d.xz; L.xz = M*L.xz;
  vec3 h = hand(), glow = lampc*lamp; float t = max(length(o)-3.2, 0.), ground = d.y < 0. ? -o.y/d.y : 99.; bool hit = false;
  for (int i = 0; i < 56; i++) { float g = robe(o+d*t); if (g < .004) { hit = true; break; } t += g; if (t > ground) break; }
  vec3 c = vec3(0.); float a = 0.;
  if (hit) {
    vec3 p = o+d*t; vec2 e = vec2(.008, -.008); vec3 n = normalize(e.xyy*robe(p+e.xyy)+e.yyx*robe(p+e.yyx)+e.yxy*robe(p+e.yxy)+e.xxx*robe(p+e.xxx)), to = h-p; float near = dot(to, to);
    c = vec3(.030,.034,.046)*(.7+.6*n.y)+vec3(.16,.27,.32)*max(dot(n, L), 0.)*.55+vec3(.14,.34,.38)*pow(1.-max(dot(-d, n), 0.), 3.)*.9;
    c += glow*(.25+.75*max(dot(n, normalize(to)), 0.))*.13/(near+.10)*(1.+flare);
    a = 1.;
  } else if (d.y < 0.) {
    vec3 p = o+d*ground; float rr = dot(p.xz-h.xz, p.xz-h.xz), sh = 1., st = .05;
    if (dot(p.xz, p.xz) < 9.) for (int i = 0; i < 18; i++) { float g = robe(p+L*st); sh = min(sh, 7.*g/st); st += clamp(g, .05, .4); if (sh < .02 || st > 4.5) break; }
    a = .62*(1.-clamp(sh, 0., 1.))*smoothstep(2.5, .9, length(p.xz)); a = max(a, .5*exp(-dot(p.xz, p.xz)*5.));
    float rim = smoothstep(2.6, 1.2, length(p.xz));
    c = glow*vec3(.9,.66,.48)*(.42*exp(-rr*1.5)+.10*exp(-rr*.4))*(1.+flare*1.2)*rim;
    float ring = length(p.xz)-(1.-flare)*2.4; c += glow*flare*flare*.5*exp(-ring*ring*60.)*rim; // a step just happened
  }
  // The lamp itself, in front of or behind the robe
  float along = dot(h-o, d), off = length(o+d*along-h);
  if (!hit || along < t+.12) { c += glow*(.9*exp(-off*off*120.)+.30*exp(-off*7.))*(1.+flare*.7)*smoothstep(1.1, .5, off)+vec3(1.)*lamp*smoothstep(.062, .03, off); if (lamp < .5) { float b = smoothstep(.07, .05, off); a = max(a, b); c = mix(c, vec3(.05,.06,.07)+glow*.8, b); } }
  gl_FragColor = vec4(c, a)*seen;
}`;
// Sand on the wind, low over the ground
const WIND = `precision highp float; uniform vec2 res; uniform float time, line;
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
void main(){ vec2 q = (gl_FragCoord.xy-vec2(0., line))/res.y; float n = noise(vec2(q.x*4.-time*.16, q.y*26.))*noise(vec2(q.x*11.-time*.42, q.y*60.)); gl_FragColor = vec4(vec3(.36,.50,.48)*n*.42*smoothstep(.16, 0., abs(q.y+.06)), 0.); }`;

export class Desert {
  covered = 0; // pixels on the right behind the open card
  #box; #canvas; #gl; #walker; #wind; #tags = new Map(); #walkers = new Walkers(); #on = false; #frame = 0; #last = 0; #began = 0; #slow = 16; #level = 1; #size = [0, 0]; #calm = matchMedia('(prefers-reduced-motion: reduce)'); #choose;

  constructor(box, { choose }) {
    this.#box = box; this.#choose = choose;
    this.#canvas = document.createElement('canvas');
    this.#canvas.ariaHidden = 'true';
    box.append(this.#canvas);
    new ResizeObserver(() => this.#again()).observe(box);
    this.#canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.#gl = null; });
    this.#canvas.addEventListener('webglcontextrestored', () => this.#start());
    this.#calm.addEventListener('change', () => this.#again());
  }

  /** agents: what the board's tagOf makes. */
  set(agents, chosen) {
    this.#walkers.set(agents);
    for (const a of agents) {
      let tag = this.#tags.get(a.id);
      if (!this.#walkers.all.has(a.id)) continue; // ended before you came
      if (!tag) {
        const part = (className) => { const s = document.createElement('span'); s.className = className; return s; };
        tag = { node: document.createElement('button'), name: document.createElement('b'), sign: part('sign-text'), note: part('note'), lift: null };
        tag.node.type = 'button'; tag.node.className = 'tag'; tag.node.hidden = true;
        tag.node.append(tag.name, tag.sign, tag.note);
        tag.node.onclick = () => this.#choose(a.id);
        this.#tags.set(a.id, tag);
        this.#box.append(tag.node);
      }
      for (const [node, text] of [[tag.name, a.name], [tag.sign, a.sign], [tag.note, a.note]]) if (node.textContent !== text) { node.textContent = text; tag.size = null; }
      if (tag.node.dataset.state !== a.state) { tag.node.dataset.state = a.state; tag.size = null; }
      for (const [name, on] of [['away', !a.online], ['sent', a.sent], ['chosen', a.id === chosen]]) tag.node.classList.toggle(name, on);
      tag.node.ariaExpanded = String(a.id === chosen);
    }
    for (const [id, { node }] of this.#tags) if (!this.#walkers.all.has(id)) { node.remove(); this.#tags.delete(id); }
    const crowd = this.#walkers.all.size > 8;
    if (this.#box.classList.contains('crowd') !== crowd) { this.#box.classList.toggle('crowd', crowd); this.#measureAgain(); }
    this.#again();
  }

  clear() { this.#walkers = new Walkers(); for (const { node } of this.#tags.values()) node.remove(); this.#tags.clear(); }
  focus(id) { this.#tags.get(id)?.node.focus({ preventScroll: true }); }

  /** Draws only while it is on the page. */
  run(on) {
    if (on === this.#on) return;
    this.#on = on; this.#last = 0;
    if (on) { if (!this.#gl) this.#start(); this.#measureAgain(); this.#again(); }
  }

  #measureAgain() { for (const tag of this.#tags.values()) tag.size = null; }
  #again() { if (this.#on && !this.#frame) this.#frame = requestAnimationFrame((now) => this.#draw(now)); }

  #start() {
    const gl = this.#canvas.getContext('webgl', { antialias: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) return; // the labels still work without the figures
    const program = (source) => {
      const p = gl.createProgram();
      for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, source]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); }
      gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join('\n') || gl.getProgramInfoLog(p));
      const at = {};
      return { p, set: (name, ...v) => { at[name] ??= gl.getUniformLocation(p, name); gl[`uniform${v.length}f`](at[name], ...v); } };
    };
    try { this.#walker = program(WALKER); this.#wind = program(WIND); } catch (e) { if (!gl.isContextLost()) console.error(e); return; }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.#gl = gl; this.#size = [0, 0];
  }

  #draw(now) {
    this.#frame = 0;
    if (!this.#on) return;
    const w = this.#box.clientWidth, h = this.#box.clientHeight, still = this.#calm.matches;
    if (!w || !h) return;
    const gap = this.#last ? now - this.#last : 16;
    this.#last = now; this.#began ||= now;
    // A slow machine gets fewer pixels, not fewer frames
    if (gap < 400) this.#slow = this.#slow * .95 + gap * .05;
    if (this.#slow > 30 && this.#level > .4 && now - this.#began > 1500) { this.#level *= .8; this.#slow = 16; }
    const shape = shapeFor(w, h), list = this.#walkers.step(Math.min(gap, 100) / 1000, w, h, { still, covered: this.covered });
    this.#box.classList.toggle('tall', shape.ratio < 1);
    if (this.#gl) this.#paint(shape, w, h, list, still ? 0 : now / 1000);
    this.#label(shape, w, h, list, still, gap / 1000);
    if (!still) this.#again();
  }

  #paint(shape, w, h, list, time) {
    const gl = this.#gl, ratio = Math.min(Math.max(devicePixelRatio || 1, 1.5), 2) * this.#level, size = [Math.round(w * ratio), Math.round(h * ratio)];
    if (size.join() !== this.#size.join()) { [this.#canvas.width, this.#canvas.height] = this.#size = size; gl.viewport(0, 0, ...size); }
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    const wind = this.#wind, line = toScreen(shape, w, h, [shape.eye[0], 0, 400]).y;
    gl.useProgram(wind.p);
    wind.set('box', -1, 1 - 2 * Math.min(1, line / h + .28), 1, 1 - 2 * Math.max(0, line / h - .12)); wind.set('res', ...size); wind.set('time', time); wind.set('line', (h - line) * ratio);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const { p, set } = this.#walker, { f, r, u } = axes(shape);
    gl.useProgram(p);
    set('res', ...size); set('shift', ...shape.shift); set('eye', ...shape.eye); set('f', ...f); set('r', ...r); set('u', ...u); set('lens', shape.lens); set('halfp', halfOf(shape, w, h) * ratio);
    for (const a of list) {
      const { x, y, metre } = toScreen(shape, w, h, [a.x, 0, a.z]), side = 2.7 * metre, box = [x - side, y + 1.5 * metre, x + side, y - 2.3 * metre];
      set('box', box[0] / w * 2 - 1, 1 - box[1] / h * 2, box[2] / w * 2 - 1, 1 - box[3] / h * 2);
      const beat = a.state === 'asking' && a.online && time ? .8 + .2 * Math.sin(time * 3.2) : 1;
      set('place', a.x, a.z); set('turn', a.heading); set('gait', a.gait); set('pace', Math.min(a.pace, 1.3)); set('lampc', ...LAMP[a.state]); set('lamp', a.lamp * beat); set('flare', a.flare); set('seen', a.seen);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  #label(shape, w, h, list, still, dt) {
    const shown = new Set(list.map((a) => a.id));
    for (const [id, { node }] of this.#tags) if (node.hidden === shown.has(id)) node.hidden = !shown.has(id);
    const boxes = list.map((a) => {
      const tag = this.#tags.get(a.id), at = toScreen(shape, w, h, [a.x, HEAD, a.z]);
      tag.size ??= [tag.node.offsetWidth, tag.node.offsetHeight];
      const [tw, th] = tag.size;
      return { tag, a, x: Math.max(tw / 2 + 8, Math.min(w - this.covered - tw / 2 - 8, at.x)), y: Math.max(th + 8, at.y), w: tw, h: th };
    });
    lifts(boxes).forEach((lift, i) => {
      const { tag, a, x, y, w: tw, h: th } = boxes[i];
      tag.lift = tag.lift === null || still ? lift : tag.lift + (lift - tag.lift) * (1 - Math.exp(-dt * 16));
      tag.node.style.transform = `translate(${(x - tw / 2).toFixed(1)}px,${Math.max(4, y - th - tag.lift).toFixed(1)}px)`;
      tag.node.style.setProperty('--line', `${Math.max(0, Math.min(tag.lift, y - th - 4)).toFixed(0)}px`);
      tag.node.style.zIndex = 100 - Math.round(a.z);
    });
  }
}
