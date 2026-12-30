// The Nile, painted in code. The sky, banks and boats are drawn once with Canvas 2D;
// a shader adds the water. A ripple lights each boat's lantern when it arrives.
{
const VS = `#version 300 es
in vec2 a;void main(){gl_Position=vec4(a,0,1);}`;
const FS = `#version 300 es
precision highp float;
uniform vec2 res;uniform float hz,time,night;uniform vec3 pulse[6];uniform sampler2D scene,boat;
uniform vec4 bt[7];uniform vec4 bs[7];uniform vec3 deep,mid,lamp;
out vec4 o;
float h1(vec2 p){uvec2 v=uvec2(ivec2(floor(p+.5))+8192);uint n=v.x*1597334677u^v.y*3812015801u;n=(n^(n>>15u))*2246822519u;n^=n>>13u;return float(n&65535u)/65535.;}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
vec4 spr(vec2 p,float i){ // p: x -.5..+.5, y 0..1 above the waterline (with .1 of hull below)
  vec2 u=vec2(p.x+.5,(p.y+.1)/1.1);if(u.x<0.||u.x>1.||u.y<0.||u.y>1.)return vec4(0);return texture(boat,vec2((u.x+i)*.5,u.y));}
void main(){
  vec2 f=gl_FragCoord.xy;float H=res.y,dy=hz-f.y;vec3 c;vec2 dis=vec2(0);float crest=0.;
  if(dy<=0.)c=texture(scene,vec2(f.x/res.x,(f.y-hz)/(H-hz))).rgb;
  else{
    float z=.30/(dy/H+.004);vec2 w=vec2((f.x-res.x*.5)/H*z/.9,z);
    float fade=1./(1.+z*.22);
    // slow surface of the river, stretched sideways
    float a=ns(vec2(w.x*2.2+time*.05,w.y*9.-time*.22)),b=ns(vec2(w.x*5.-time*.08,w.y*21.+time*.3));
    float s=(a-.5)*.75+(b-.5)*.45;
    float r=0.;for(int i=0;i<6;i++){float ag=time-pulse[i].z;if(ag>0.&&ag<9.){float d=length(w-pulse[i].xy),fr=ag*.75,x=d-fr;
      float env=exp(-x*x*(x>0.?60.:5.))*exp(-ag*.33);r+=sin(x*30.)*env;}}
    dis=vec2(s*.012+r*.008,s*.030+r*.022)*H*fade;
    vec2 q=vec2(f.x+dis.x,clamp(dy*1.25+dis.y,1.,H-hz-1.));
    vec3 sky=texture(scene,vec2(q.x/res.x,q.y/(H-hz))).rgb;
    float near=smoothstep(0.,.9,dy/hz);
    vec3 body=mix(mid,deep,near);
    c=mix(sky,body+vec3(.62,.12,.0)*smoothstep(.42,.72,sky.r-sky.b)*(1.-night),mix(.20,.78,pow(near,.6)));
    // printed wave strokes
    float st=smoothstep(.70,.76,ns(vec2(w.x*3.4+a*1.5,w.y*15.-time*.25)))*smoothstep(.02,.2,dy/hz);
    c=mix(c,mix(body,sky,.75),st*.42);
    float cr=smoothstep(.34,.62,r);c=mix(c,mix(sky,vec3(1.,.96,.86),.72),cr*.8);c=mix(c,deep,smoothstep(.34,.62,-r)*.38);
  }
  for(int i=0;i<7;i++){
    float S=bs[i].x;if(S<1.)continue;vec2 p=(f-bt[i].xy)/S;float cs=cos(bt[i].z),sn=sin(bt[i].z);
    vec2 pr=vec2(p.x+dis.x/S*1.6,-p.y*1.12+dis.y/S*.9);
    float fl=bs[i].z;vec2 L=vec2(.375*fl,.225);float li=bs[i].y;
    if(p.y<0.&&dy>0.){vec2 t=mat2(cs,-sn,sn,cs)*pr;t.x*=fl;vec4 k=spr(t,bs[i].w);float al=k.a*.62*smoothstep(-.95,-.0,p.y);c=mix(c,mix(k.rgb/max(k.a,.001),deep,.42),al);
      float gx=(p.x-L.x)+dis.x/S*3.;c+=lamp*li*exp(-gx*gx*900.)*exp(p.y*3.2)*.75;}
    vec2 t=mat2(cs,sn,-sn,cs)*p;vec2 tt=vec2(t.x*fl,t.y);vec4 k=spr(tt,bs[i].w);
    if(p.y<-.012-.006*sin(p.x*40.+time))k*=0.;
    k.rgb*=mix(vec3(1),vec3(.50,.60,.78),night);k.rgb+=lamp*li*k.a*.42*exp(-dot(t-L,t-L)*16.);
    c=c*(1.-k.a)+k.rgb;
    float d=length(t-L);c+=lamp*li*(exp(-d*d*260.)*.75+exp(-d*7.5)*.20);c=mix(c,vec3(1.,.97,.82),smoothstep(.017,.010,d)*clamp(li*1.4,0.,1.));
  }
  c+=(h1(f)-.5)*.035; // paper grain
  o=vec4(c,1);
}`;

const DAY = {sky: ['#8fc3c4', '#cfe0cf', '#fce3bd', '#f9b48f'], sun: '#ff6b3d', halo: '255,196,140', far: '#dd9a92', hill: '#b56f7c', bank: '#6d4a63', tree: '#3f3a55', wall: ['#f7d9b8', '#e9b796', '#cf8f86'], cloud: '255,246,228', deep: [.05,.27,.33], mid: [.16,.52,.54], bird: '#3f3a55'};
const NIGHT = {sky: ['#0b2536', '#143b4e', '#2f5668', '#7a6c86'], sun: '#fff1cf', halo: '255,236,200', far: '#4b5470', hill: '#33415c', bank: '#1d2c45', tree: '#12203a', wall: ['#57607c', '#485370', '#3a4663'], cloud: '190,205,220', deep: [.03,.12,.19], mid: [.10,.29,.37], bird: null};
const rnd = s => () => (s = (s * 16807) % 2147483647) / 2147483647;

function paintScene(W, H, P, unit, night, sunX) {
  const c = Object.assign(document.createElement('canvas'), {width: W, height: H}), g = c.getContext('2d'), r = rnd(night ? 77 : 41);
  const sky = g.createLinearGradient(0, 0, 0, H); P.sky.forEach((x, i) => sky.addColorStop([0, .42, .76, 1][i], x)); g.fillStyle = sky; g.fillRect(0, 0, W, H);
  const sx = W * sunX, tall = W < H * 1.4, sy = H - unit * (night ? (tall ? .30 : .40) : tall ? .085 : .215), R = unit * (night ? .055 : tall ? .105 : .145);
  const halo = g.createRadialGradient(sx, sy, R * .8, sx, sy, R * 4.2); halo.addColorStop(0, `rgba(${P.halo},.75)`); halo.addColorStop(1, `rgba(${P.halo},0)`); g.fillStyle = halo; g.fillRect(0, 0, W, H);
  if (night) for (let i = 0; i < 150; i++) { g.globalAlpha = .25 + r() * .7; g.fillStyle = '#fff4dc'; g.beginPath(); g.arc(r() * W, r() * H * .72, unit * (.0008 + r() * .0016), 0, 7); g.fill(); } g.globalAlpha = 1;
  g.fillStyle = P.sun; g.beginPath(); g.arc(sx, sy, R, 0, 7); g.fill();
  // long flat clouds, as in a woodblock print
  for (let i = 0; i < 9; i++) { const wide = W > H * 1.4, x = W * (night || !wide ? r() : .74 + r() * .36), y = H - unit * (wide ? .20 + r() * .36 : .10 + r() * .12), w = unit * (.14 + r() * .30), h = unit * (.005 + r() * .010); g.fillStyle = `rgba(${P.cloud},${night ? .10 : .62})`;
    g.beginPath(); g.moveTo(x - w, y); g.bezierCurveTo(x - w * .4, y - h * 2.2, x + w * .3, y - h * 1.6, x + w, y); g.bezierCurveTo(x + w * .4, y + h * 1.3, x - w * .3, y + h, x - w, y); g.fill(); }
  const ridge = (col, base, amp, f, ph) => { g.fillStyle = col; g.beginPath(); g.moveTo(0, H); for (let x = 0; x <= W + 8; x += 8) { const u = x / unit * f + ph; g.lineTo(x, H - unit * (base + amp * (.5 + .5 * Math.sin(u)) * (.65 + .35 * Math.sin(u * .43 + 1)))); } g.lineTo(W, H); g.fill(); };
  ridge(P.far, .035, .075, 2.3, .6); ridge(P.hill, .020, .052, 3.7, 2.4);
  const palm = (x, y, s, lean) => { g.strokeStyle = g.fillStyle = P.tree; g.lineCap = 'round'; const tx = x + lean * s * .35, ty = y - s; g.lineWidth = s * .045; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + lean * s * .02, y - s * .55, tx, ty); g.stroke();
    for (let i = 0; i < 11; i++) { const a = -Math.PI * (i / 10) , l = s * (.42 + .08 * Math.sin(i * 2.1)), ex = tx + Math.cos(a) * l, ey = ty + Math.sin(a) * l * .62 + l * .34, mx = tx + Math.cos(a) * l * .55, my = ty + Math.sin(a) * l * .85 - l * .08;
      g.beginPath(); g.moveTo(tx, ty); g.quadraticCurveTo(mx, my - s * .05, ex, ey); g.quadraticCurveTo(mx, my + s * .055, tx, ty); g.fill(); } };
  const house = (x, y, w, h, dome) => { const [a, b, d] = P.wall; g.fillStyle = a; g.fillRect(x, y - h, w * .62, h); g.fillStyle = b; g.fillRect(x + w * .62, y - h, w * .38, h);
    if (dome) { g.fillStyle = a; g.beginPath(); g.arc(x + w * .5, y - h, w * .34, Math.PI, 0); g.fill(); g.fillStyle = b; g.beginPath(); g.arc(x + w * .5, y - h, w * .34, -Math.PI * .42, 0); g.lineTo(x + w * .5, y - h); g.fill(); }
    g.fillStyle = night ? '#ffcf70' : d; const dw = w * .15; g.beginPath(); g.moveTo(x + w * .2, y); g.lineTo(x + w * .2, y - h * .42); g.arc(x + w * .2 + dw / 2, y - h * .42, dw / 2, Math.PI, 0); g.lineTo(x + w * .2 + dw, y); g.fill(); };
  const lift = x => unit * (.010 + .006 * Math.sin(x / unit * 5));
  for (const [cx, n] of W > H * 1.4 ? [[.09, 5], [.47, 4], [.93, 5]] : [[.16, 4], [.86, 4]]) for (let i = 0; i < n; i++) { const w = unit * (.030 + r() * .022), x = W * cx + (i - n / 2) * unit * .043; house(x, H - lift(x), w, w * (.62 + r() * .5), i % 2 == 0); }
  g.fillStyle = P.bank; g.beginPath(); g.moveTo(0, H); for (let x = 0; x <= W + 6; x += 6) g.lineTo(x, H - lift(x)); g.lineTo(W, H); g.fill();
  const N = Math.round(W / unit * 13); for (let i = 0; i < N; i++) { const x = W * (i + r()) / N; if (Math.sin(x / unit * 4.1 + 1) > -.25) palm(x, H - unit * .006, unit * (.045 + r() * .055), r() * 1.4 - .7); }
  if (P.bird && W > H * 1.4) { g.strokeStyle = P.bird; g.lineWidth = unit * .0028; for (let i = 0; i < 9; i++) { const k = Math.abs(i - 4), x = W * .53 + (i - 4) * unit * .026, y = H - unit * (.50 - k * .013), s = unit * .010; g.beginPath(); g.moveTo(x - s, y - s * .5); g.quadraticCurveTo(x - s * .3, y - s * .7, x, y); g.quadraticCurveTo(x + s * .3, y - s * .7, x + s, y - s * .5); g.stroke(); } }
  return c;
}

function paintBoats() {
  const S = 1024, c = Object.assign(document.createElement('canvas'), {width: S * 2, height: S * 1.1}), g = c.getContext('2d');
  [['#125866', '#ff6b3d', '#ffd9a0'], ['#a63d40', '#f7e3c0', '#ffd166']].forEach(([hull, stripe, trim], n) => {
    g.save(); g.translate(S * (n + .5), S); g.scale(S, -S); g.lineCap = g.lineJoin = 'round';
    const path = f => { g.beginPath(); f(); };
    // sail: a tall lateen, lit from the left
    const sail = () => { g.moveTo(-.335, .175); g.quadraticCurveTo(-.10, .60, .165, .965); g.bezierCurveTo(.275, .70, .315, .42, .245, .165); g.quadraticCurveTo(-.04, .115, -.335, .175); };
    path(sail); g.fillStyle = '#fff6e4'; g.fill(); g.save(); path(sail); g.clip();
    path(() => { g.moveTo(.165, .965); g.bezierCurveTo(.10, .68, .10, .40, .04, .10); g.lineTo(.4, .1); g.lineTo(.4, .97); }); g.fillStyle = '#f6d9b4'; g.fill();
    path(() => { g.moveTo(.165, .965); g.bezierCurveTo(.215, .68, .235, .40, .17, .10); g.lineTo(.4, .1); g.lineTo(.4, .97); }); g.fillStyle = '#e9b98f'; g.fill();
    g.strokeStyle = 'rgba(150,96,80,.28)'; g.lineWidth = .0028; for (let i = 1; i < 8; i++) path(() => { g.moveTo(-.335 + i * .072, .10); g.quadraticCurveTo(-.06 + i * .046, .55, .165, .965); }), g.stroke();
    if (n) { path(() => { g.moveTo(-.4, .30); g.quadraticCurveTo(0, .25, .4, .31); g.lineTo(.4, .36); g.quadraticCurveTo(0, .30, -.4, .35); }); g.fillStyle = 'rgba(255,107,61,.85)'; g.fill(); }
    g.restore();
    g.strokeStyle = '#4a3140'; g.lineWidth = .011; path(() => { g.moveTo(-.35, .155); g.quadraticCurveTo(-.10, .60, .172, .985); }); g.stroke();
    g.lineWidth = .013; path(() => { g.moveTo(-.035, .02); g.lineTo(-.005, .70); }); g.stroke();
    path(() => { g.moveTo(.172, .985); g.quadraticCurveTo(.215, .995, .255, .965); g.quadraticCurveTo(.21, .962, .170, .955); }); g.fillStyle = stripe; g.fill();
    // hull
    const h = () => { g.moveTo(-.455, .145); g.quadraticCurveTo(-.33, .062, -.05, .060); g.quadraticCurveTo(.25, .058, .425, .115); g.quadraticCurveTo(.40, -.02, .30, -.055); g.lineTo(-.27, -.055); g.quadraticCurveTo(-.38, -.01, -.455, .145); };
    path(h); g.fillStyle = hull; g.fill(); g.save(); path(h); g.clip(); path(() => { g.moveTo(-.5, .125); g.quadraticCurveTo(-.33, .030, -.05, .030); g.quadraticCurveTo(.25, .028, .45, .085); }); g.strokeStyle = stripe; g.lineWidth = .016; g.stroke();
    path(() => { g.moveTo(-.5, -.02); g.quadraticCurveTo(0, -.01, .5, .02); g.lineTo(.5, -.1); g.lineTo(-.5, -.1); }); g.fillStyle = 'rgba(20,20,45,.28)'; g.fill(); g.restore();
    path(() => { g.moveTo(-.455, .147); g.quadraticCurveTo(-.33, .064, -.05, .062); g.quadraticCurveTo(.25, .060, .425, .117); }); g.strokeStyle = trim; g.lineWidth = .009; g.stroke();
    // sailor in a white galabeya
    path(() => { g.moveTo(.255, .072); g.quadraticCurveTo(.262, .150, .290, .158); g.quadraticCurveTo(.322, .150, .335, .085); }); g.fillStyle = '#fffaf0'; g.fill(); path(() => g.arc(.289, .176, .0175, 0, 7)); g.fillStyle = '#8a5546'; g.fill(); path(() => g.arc(.289, .183, .0175, 0, 3.2)); g.fillStyle = '#fffaf0'; g.fill();
    // lantern pole
    g.strokeStyle = '#4a3140'; g.lineWidth = .008; path(() => { g.moveTo(.392, .10); g.lineTo(.392, .262); g.lineTo(.375, .262); g.lineTo(.375, .24); }); g.stroke();
    path(() => g.rect(.360, .207, .030, .036)); g.fillStyle = '#c98a3b'; g.fill();
    g.restore();
  });
  return c;
}

const still = matchMedia('(prefers-reduced-motion: reduce)');
// boats: [world x, distance, sprite, facing]
const FLEET = {
  dayWide: [[-3.3, 7.6, 1, 1], [1.05, 6.4, 0, -1], [-.98, 3.5, 0, 1], [2.55, 3.7, 1, 1], [.78, 1.62, 1, 1]],
  dayTall: [[-1.0, 5.6, 1, 1], [1.15, 4.6, 0, -1], [-.42, 2.5, 0, 1], [.20, 1.5, 1, 1]],
  nightWide: [[-4.4, 6.2, 1, 1], [3.9, 6.6, 0, -1], [-1.95, 3.1, 0, 1], [-.75, 4.4, 1, 1], [1.35, 4.2, 0, -1], [2.15, 2.7, 1, -1], [.10, 2.05, 0, 1]],
  nightTall: [[-1.3, 5.4, 1, 1], [1.2, 5.0, 0, -1], [-.60, 3.2, 0, 1], [.75, 3.0, 1, -1], [.02, 2.1, 0, 1]]
};
window.aynoNile = (canvas, night) => {
  const gl = canvas.getContext('webgl2', {antialias: false, alpha: false});
  if (!gl) return null;
  const P = night ? NIGHT : DAY, sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(x)); return x; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const U = n => gl.getUniformLocation(pr, n), u = {}; for (const n of ['res','hz','time','night','pulse','scene','boat','bt','bs','deep','mid','lamp']) u[n] = U(n);
  const tex = unit => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, unit ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v); };
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  tex(0); tex(1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paintBoats()); gl.generateMipmap(gl.TEXTURE_2D);
  gl.uniform1i(u.scene, 0); gl.uniform1i(u.boat, 1); gl.uniform1f(u.night, night ? 1 : 0); gl.uniform3f(u.deep, ...P.deep); gl.uniform3f(u.mid, ...P.mid); gl.uniform3f(u.lamp, 1, .66, .25);
  let W, H, hz, k, fleet, raf = 0, seen = true, last = 0, slot = 0, out = false; const t0 = performance.now(), now = () => (performance.now() - t0) / 1000, waves = Array.from({length: 6}, () => [0, 0, -99]);
  const size = () => { k = Math.min(devicePixelRatio || 1, 2); const w = Math.round(canvas.clientWidth * k), h = Math.round(canvas.clientHeight * k); if (!w || !h || (w == W && h == H)) return; W = canvas.width = w; H = canvas.height = h; gl.viewport(0, 0, W, H);
    const wide = W > H * 1.15; hz = Math.round(H * (night ? .46 : wide ? .35 : .37)); fleet = FLEET[(night ? 'night' : 'day') + (wide ? 'Wide' : 'Tall')].map(b => ({b, lit: night ? .8 : .12, want: 0, kick: 0, ph: b[0] * 3}));
    gl.activeTexture(gl.TEXTURE0); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paintScene(W, H - hz, P, wide ? H : Math.min(H, W * 1.25), night, night ? .80 : wide ? .66 : .60)); kick(); };
  const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
  const draw = () => { raf = 0; const t = now(), dt = Math.min(t - last, .05); last = t; const A = new Float32Array(28), B = new Float32Array(28);
    fleet.forEach((s, i) => { const [x, z, sp, dir] = s.b; let hit = 0; for (const w of waves) { const ag = t - w[2], d = Math.hypot(x - w[0], z - w[1]) - ag * .75; if (ag > 0 && ag < 9 && Math.abs(d) < .09) hit = 1; if (ag > 0 && ag < 9 && d < .1) s.kick = Math.max(s.kick, Math.exp(-ag * .3) * Math.exp(d * 1.6)); }
      if (hit) { s.want = 1.25; out = false; } s.want += ((out ? 0 : night ? .55 : .16) - s.want) * dt * .45; s.lit += (s.want - s.lit) * Math.min(1, dt * 5); s.kick *= Math.exp(-dt * .8);
      const m = still.matches ? 0 : 1, sc = .78 / z * H * (W > H * 1.15 ? 1 : night ? .8 : .56);
      A.set([W * .5 + x / z * H * .9, hz - .30 / z * H + m * Math.sin(t * .9 + s.ph) * sc * .006 + s.kick * Math.sin(t * 4.2 + s.ph) * sc * .014, m * Math.sin(t * .7 + s.ph) * .014 + s.kick * Math.sin(t * 3.4 + s.ph) * .055, 0], i * 4); B.set([sc, s.lit * (1 + .06 * m * Math.sin(t * 11 + s.ph * 5)), dir, sp], i * 4); });
    gl.uniform2f(u.res, W, H); gl.uniform1f(u.hz, hz); gl.uniform1f(u.time, still.matches ? 3 : t); gl.uniform3fv(u.pulse, waves.flat()); gl.uniform4fv(u.bt, A); gl.uniform4fv(u.bs, B); gl.drawArrays(gl.TRIANGLES, 0, 3); if (seen && !still.matches) kick(); };
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen && W) kick(); }); io.observe(canvas); const ro = new ResizeObserver(size); ro.observe(canvas); size();
  return {
    // Start a ripple at a click on the water, or beside the nearest boat
    ripple(e) { if (still.matches) return; const f = fleet[fleet.length - 1].b; let x = f[0], z = f[1]; if (e) { const r = canvas.getBoundingClientRect(), px = (e.clientX - r.left) * k, dy = hz - (r.bottom - e.clientY) * k; if (dy > H * .02) { z = .30 / (dy / H + .004); x = (px - W * .5) / H * z / .9; } } waves[slot++ % 6] = [x, z, now()]; kick(); },
    lanternsOut() { out = true; fleet.forEach(s => s.want = 0); for (const w of waves) w[2] = -99; kick(); }
  };
};
}
