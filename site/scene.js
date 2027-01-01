// The desert, the glass ayn and the wave. Plain WebGL: the sand is drawn once, the glass and the wave every frame.
{
const COMMON = `precision highp float;
uniform vec2 res; uniform vec3 view; // view: shift x, shift y, zoom
const float F = 2., EYE = 1.7, OZ = 12., S = 3.35, OY = 3.72;
const vec3 SUN = vec3(.035, .2, .979);
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
vec3 air(vec3 d, float disc){
  float y = max(d.y, 0.), s = distance(normalize(d), normalize(SUN));
  vec3 c = mix(vec3(.93,.45,.17), vec3(.50,.17,.07), smoothstep(0., .26, y));
  c = mix(c, vec3(.13,.055,.04), smoothstep(.16, .72, y));
  c += vec3(1.,.52,.2) * .62 * exp(-s*5.2);
  c = mix(c, vec3(1.,.80,.52), smoothstep(.212, .205, s) * mix(.30, .96, smoothstep(.0,.3,d.y)) * disc);
  return c;
}
vec3 sky(vec3 d){ return air(d, 1.); }
vec3 ray(vec2 frag){ vec2 uv = (frag*2. - res) / res.y; return normalize(vec3((uv - view.xy) * view.z, F)); }
`;
const QUAD = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }';

const SAND = COMMON + `
float ridge(vec2 p, float l, float k){
  float s = p.x/l + .55*sin(p.y/l*.9 + k) + 1.1*noise(p/l*.55 + k), f = fract(s);
  float v = f < .74 ? smoothstep(0., 1., f/.74*.86)/.95 : 1. - smoothstep(0., 1., (f-.74)/.26);
  return v * (.45 + .75*noise(p/l*.4 + k*3.));
}
float height(vec2 p){
  float far = smoothstep(5., 26., distance(p, vec2(0., 10.)));
  vec2 q = mat2(.83,-.56,.56,.83) * p;
  return far * (ridge(q, 15., 2.) * 2.1 + smoothstep(40., 130., p.y) * ridge(q*vec2(1.,.8), 46., 5.) * 8.)
    + (1.-far) * .1 * noise(p*.5);
}
vec4 look(vec2 at){
  vec3 d = ray(at), c = sky(d); float t = .8, hit = 0.;
  if (d.y < .12) for (int i = 0; i < 260; i++) {
    vec3 p = vec3(0., EYE, 0.) + d*t; float g = p.y - height(p.xz);
    if (g < .0012*t) { hit = 1.; break; }
    if (t > 260.) break;
    t += clamp(g*.42, .012, 3.);
  }
  float a = 1.;
  if (hit > .5) {
    vec3 p = vec3(0., EYE, 0.) + d*t; float e = .012 + .002*t;
    float h = height(p.xz);
    vec3 n = normalize(vec3(h - height(p.xz+vec2(e,0.)), e, h - height(p.xz+vec2(0.,e))));
    float w = noise(p.xz*.7)*5., near = exp(-t*.07);
    float rip = sin(p.z*15. + p.x*4. + w*2.6) * .5 + sin(p.z*27. + p.x*9. - w*3.) * .22;
    n = normalize(n + vec3(.07, 0., .22) * rip * near);
    vec3 L = normalize(vec3(.22, .3, .9));
    float lit = clamp(dot(n, L), 0., 1.), sh = 1., st = .3;
    for (int i = 0; i < 40; i++) { vec3 q = p + L*st; float g = q.y - height(q.xz); sh = min(sh, 9.*g/st); st += clamp(g, .12, 2.5); if (sh < .02 || st > 50.) break; }
    sh = clamp(sh, 0., 1.);
    vec3 sand = mix(vec3(.60,.27,.12), vec3(.80,.42,.19), noise(p.xz*.35));
    sand *= .93 + .14*hash(floor(p.xz*160.));
    c = sand * (vec3(.20,.115,.10) + vec3(1.75,1.12,.66) * lit * lit * 1.35 * sh);
    c += vec3(1.,.6,.3) * pow(clamp(dot(reflect(d, n), L), 0., 1.), 22.) * .16 * sh;
    vec3 haze = air(normalize(vec3(d.x, .012, d.z)), 0.);
    c = mix(c, haze, 1. - exp(-pow(t*.0135, 1.35)));
    a = clamp(log(t) / log(260.), 0., .99);
  }
  return vec4(min(c, 1.2), a);
}
void main(){
  // Four looks per pixel, so the crests have clean edges
  vec4 a = look(gl_FragCoord.xy + vec2(-.12,-.38)), b = look(gl_FragCoord.xy + vec2(.38,-.12)), c = look(gl_FragCoord.xy + vec2(.12,.38)), e = look(gl_FragCoord.xy + vec2(-.38,.12));
  gl_FragColor = vec4((a.rgb+b.rgb+c.rgb+e.rgb)*.25 + (hash(gl_FragCoord.xy) - .5)/90., a.a);
}`;

const FRAME = COMMON + `
uniform sampler2D sand; uniform float time, turn, wave, power; uniform vec3 folk[3]; uniform vec2 mouse;
// The letter: two arcs that meet. x = distance to the line, y = its half width there
vec2 arc(vec2 p, float r, float a0, float a1, float w0, float w1, float w2){
  float a = atan(p.y, p.x); if (a < a0 - .6) a += 6.2832;
  float k = clamp(a, a0, a1), u = (k-a0)/(a1-a0);
  vec2 q = r*vec2(cos(k), sin(k));
  return vec2(distance(p, q), u < .5 ? mix(w0, w1, smoothstep(0., 1., u*2.)) : mix(w1, w2, smoothstep(0., 1., u*2.-1.)));
}
float edge(vec2 m, float z){ vec2 q = abs(vec2(m.x, z)) - m.y*vec2(.52, .95); return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - m.y*.46; }
float smin(float a, float b, float k){ float h = clamp(.5+.5*(b-a)/k, 0., 1.); return mix(b, a, h) - k*h*(1.-h); }
float ayn(vec3 p){
  return smin(edge(arc(p.xy - vec2(0.,.5), .36, .62, 5.41, .085, .17, .12), p.z),
              edge(arc(p.xy - vec2(.12,-.42), .653, 1.4, 5.75, .12, .2, .05), p.z), .09);
}
vec3 normal(vec3 p){ vec2 e = vec2(.004, -.004);
  return normalize(e.xyy*ayn(p+e.xyy) + e.yyx*ayn(p+e.yyx) + e.yxy*ayn(p+e.yxy) + e.xxx*ayn(p+e.xxx)); }
vec3 around(vec3 d){
  if (d.y > -.02) return sky(d);
  return mix(vec3(.72,.33,.13), vec3(.20,.085,.05), smoothstep(0., .8, -d.y));
}
void main(){
  vec2 uv = gl_FragCoord.xy/res;
  vec4 s = texture2D(sand, uv); vec3 c = s.rgb, d = ray(gl_FragCoord.xy);
  float cs = cos(turn), sn = sin(turn);
  if (s.a < .985) {
    float far = exp(s.a*log(260.)), flat_ = d.y < 0. ? -EYE/d.y : 999.;
    // The stored distance is coarse; close by the sand is nearly flat, which is exact
    vec3 g = vec3(0., EYE, 0.) + d*mix(flat_, far, smoothstep(.10, .22, abs(far-flat_)/far));
    // The glass throws a long shadow, with light gathered inside it
    vec3 L = normalize(vec3(.1, .36, .9)); float k = (OZ - g.z)/L.z;
    if (k > 0.) {
      vec3 o = (g + L*k - vec3(0., OY, OZ))/S; float sd = ayn(vec3(o.x/max(cs,.3), o.y, 0.)), soft = .035 + k*.007;
      c *= 1. - .66*smoothstep(soft, -soft, sd);
      c += vec3(1.,.5,.16)*.55*smoothstep(-.07, -.19, sd) * (.75+.25*sin(time*.9+g.x*5.+g.z*3.)) * exp(-k*.07);
      c += vec3(.06,.42,.40)*.35*smoothstep(.05, 0., abs(sd+.09)) * exp(-k*.07);
    }
    float r = distance(g.xz, vec2(0., OZ-.5));
    if (wave > 0.) {
      float x = r - wave, fade = exp(-wave*.085);
      c += (vec3(.20,.92,.84)*exp(-x*x*9.) + vec3(1.,.66,.34)*.5*exp(-x*x*.9)*step(x, 0.)) * fade * (.55+.45*noise(g.xz*7.));
      c *= 1. + .22*sin(x*9.)*exp(-x*x*.5)*fade;
    }
    for (int i = 0; i < 3; i++) { vec2 f = g.xz - folk[i].xy; c += vec3(.16,.82,.74)*folk[i].z*.5*exp(-dot(f,f)*2.6); }
  }
  // The glass
  vec3 ro = (vec3(0., EYE, 0.) - vec3(0., OY, OZ))/S, rd = d;
  ro.xz = mat2(cs, sn, -sn, cs)*ro.xz; rd.xz = mat2(cs, sn, -sn, cs)*rd.xz;
  vec3 a = (-vec3(.95,1.4,.36)-ro)/rd, b = (vec3(.95,1.4,.36)-ro)/rd, lo = min(a,b), hi = max(a,b);
  float t = max(max(lo.x,lo.y),lo.z), end = min(min(hi.x,hi.y),hi.z), close = 9.;
  if (t < end) {
    bool hit = false;
    for (int i = 0; i < 64; i++) { float g = ayn(ro+rd*t); close = min(close, g); if (g < .0015) { hit = true; break; } t += g*.9; if (t > end) break; }
    vec3 p = ro+rd*t;
    bool buried = p.y*S + OY < .05 + .05*sin(p.x*6.);
    if (hit && !buried) {
      vec3 n = normal(p), i1 = refract(rd, n, .74); float len = .03;
      for (int i = 0; i < 26; i++) { float g = -ayn(p + i1*len); if (g < .002) break; len += max(g, .008); }
      vec3 m = -normal(p + i1*len), o1 = refract(i1, m, 1.28), o2 = refract(i1, m, 1.35);
      if (dot(o1,o1) < .1) o1 = reflect(i1, m); if (dot(o2,o2) < .1) o2 = reflect(i1, m);
      mat2 back = mat2(cs, -sn, sn, cs); vec3 wn = n, rf = reflect(rd, n);
      o1.xz = back*o1.xz; o2.xz = back*o2.xz; wn.xz = back*wn.xz; rf.xz = back*rf.xz;
      vec3 e1 = around(o1), e2 = around(o2), inside = vec3(e1.r, mix(e1.g,e2.g,.5), e2.b);
      vec3 amber = exp(-len*vec3(.35,1.5,3.1));
      float flow = .5+.5*sin(p.y*5.2 - p.x*3.4 + m.x*3.6 + m.y*2.2 + time*.28);
      vec3 glaze = mix(vec3(.03,.50,.50), vec3(.06,.20,.50), smoothstep(-.6,.8,m.y));
      vec3 g = inside*amber*1.5 + glaze * pow(flow, 2.4) * 1.05;
      float fr = .05 + .95*pow(1.-clamp(dot(-rd, n), 0., 1.), 4.);
      g = mix(g, around(rf)*1.25, fr*.72);
      vec3 key = normalize(vec3(-.55,.75,-.5)), rim = normalize(vec3(.6,.35,.6));
      g += vec3(1.,.93,.80)*pow(max(dot(rf, key),0.), 46.)*.95;
      g += vec3(1.,.62,.28)*pow(max(dot(rf, rim),0.), 9.)*.5;
      g += vec3(.25,1.,.9)*power*(.18 + fr*.8);
      g *= mix(.55, 1., smoothstep(0., .9, p.y*S+OY));
      c = g;
    } else c += vec3(1.,.56,.24)*.16*exp(-max(close,0.)*16.) + vec3(.2,.9,.8)*power*.25*exp(-max(close,0.)*9.);
  }
  // Sand on the wind
  float low = smoothstep(.20, .0, abs(d.y+.035));
  float dust = noise(vec2(d.x*7.-time*.22, d.y*34.+time*.05))*noise(vec2(d.x*19.-time*.5, d.y*70.));
  c += vec3(1.,.55,.26)*dust*low*.34;
  c *= 1. - .30*pow(length((uv-.5)*vec2(1.,.9))*1.25, 3.);
  c += (hash(gl_FragCoord.xy+fract(time)*91.) - .5)*.022;
  gl_FragColor = vec4(c, 1.);
}`;

window.Scene = (canvas, { onReach }) => {
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: !location.search.includes('soft') });
  const F = 2, EYE = 1.7, OZ = 12;
  // Where the three agents stand, wide and narrow
  const spots = { wide: [[-4.1, 9.1], [-1.15, 7.8], [2.45, 8.6]], tall: [[-2.25, 8], [0, 6.9], [2.25, 8]] };
  let view, folk, size = [0, 0], level = 1, slow = 0, last = 0, start, waveAt = 0, reached = [], lights = [1, 1, 1], shown = true, mouse = 0, aim = 0, dirty = true, away = false;

  const layout = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight, tall = w / h < 1;
    view = tall ? [0, -.35, 1.85] : [Math.min(w / h * .44, .92), -.33, 1];
    folk = tall ? spots.tall : spots.wide;
    return folk.map(([x, z]) => ({ x: w / 2 + (F * x / z / view[2] + view[0]) * h / 2, y: h / 2 - (F * -EYE / z / view[2] + view[1]) * h / 2, scale: h / 900 * 8 / z / view[2] }));
  };
  if (!gl) return { layout, show() {}, send() { [0, 1, 2].forEach((i) => onReach(i)); }, light() {} };

  const program = (source) => {
    const p = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, QUAD], [gl.FRAGMENT_SHADER, source]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join('\n') || gl.getProgramInfoLog(p));
    return { p, at: new Proxy({}, { get: (cache, k) => cache[k] ??= gl.getUniformLocation(p, k) }) };
  };
  const sand = program(SAND), frame = program(FRAME);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  for (const { p } of [sand, frame]) { gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p); }
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture(), buffer = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);

  const use = ({ p, at }) => { gl.useProgram(p); gl.uniform2f(at.res, ...size); gl.uniform3f(at.view, ...view); };
  const bake = () => {
    const ratio = Math.min(Math.max(devicePixelRatio || 1, 1.3), 1.6) * level;
    size = [Math.max(2, Math.round(canvas.clientWidth * ratio)), Math.max(2, Math.round(canvas.clientHeight * ratio))];
    [canvas.width, canvas.height] = size;
    layout();
    gl.viewport(0, 0, ...size);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ...size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    use(sand); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    dirty = false;
  };
  const draw = (now) => {
    requestAnimationFrame(draw);
    if (!shown || away || document.hidden) { last = 0; return; }
    if (calm && !dirty && !waveAt) return;
    if (dirty) bake();
    start ??= now;
    // A slow machine gets fewer pixels, not fewer frames
    if (last && !calm) { slow = slow * .95 + (now - last) * .05; if (slow > 30 && level > .5 && now - start > 1500) { level *= .8; slow = 0; dirty = true; } }
    last = now;
    const radius = waveAt ? (calm ? 99 : (now - waveAt) / 1000 * 4.6) : 0;
    if (waveAt) folk.forEach(([x, z], i) => { if (!reached[i] && radius > Math.hypot(x, z - OZ + .5)) { reached[i] = true; onReach(i); } });
    mouse += (aim - mouse) * .04;
    use(frame);
    const { at } = frame, time = calm ? 3 : (now - start) / 1000;
    gl.uniform1f(at.time, time);
    gl.uniform1f(at.turn, -.30 + Math.sin(time * .22) * .13 + mouse * .22);
    gl.uniform1f(at.wave, radius > 40 ? 0 : radius);
    gl.uniform1f(at.power, waveAt && !calm ? Math.exp(-radius * .55) : 0);
    gl.uniform3fv(at['folk[0]'], folk.flatMap(([x, z], i) => [x, z, lights[i]]));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.classList.add('on');
    if (radius > 40) waveAt = 0;
  };
  new ResizeObserver(() => { dirty = true; }).observe(canvas);
  new IntersectionObserver(([e]) => { shown = e.isIntersecting; }).observe(canvas);
  addEventListener('pointermove', (e) => { aim = e.clientX / innerWidth * 2 - 1; }, { passive: true });
  canvas.addEventListener('webglcontextlost', () => canvas.classList.add('lost'));
  requestAnimationFrame(draw);
  return { layout, show(on) { away = !on; }, send() { waveAt = performance.now(); reached = []; }, light(i, on) { lights[i] = on; if (calm) dirty = true; } };
};
}
