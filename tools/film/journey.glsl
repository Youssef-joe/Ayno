precision highp float;
uniform vec2 res; uniform vec3 eye, aim, sun, low, mid, top, glow, orbc, tone; uniform float lens, orb, fog, dust, stars, time, turn, roll, lamp, plain; uniform vec2 shift; uniform vec3 folk[3];
const float OZ = 12., S = 3.35, OY = 3.72, GATE = 232., FORK = 96.;
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ return noise(p)*.5+noise(p*2.1+7.)*.27+noise(p*4.3+3.)*.15+noise(p*8.7)*.08; }
float way(float z){ return 7.*sin(max(z-20., 0.)*.030)*smoothstep(20., 60., z)*(1.-smoothstep(170., 222., z)); }
float other(float z){ return way(z) - max(z-FORK, 0.)*.55; }
vec3 air(vec3 d, float disc){
  float y = max(d.y, 0.), s = distance(d, normalize(sun));
  vec3 c = mix(low, mid, smoothstep(0., .26, y)); c = mix(c, top, smoothstep(.16, .72, y));
  c += glow*.62*exp(-s*5.2);
  return mix(c, orbc, smoothstep(orb+.004, orb-.002, s)*mix(.30, .96, smoothstep(0., .3, d.y))*disc);
}
float ridge(vec2 p, float l, float k){
  float s = p.x/l + .55*sin(p.y/l*.9+k) + 1.1*noise(p/l*.55+k), f = fract(s);
  return (f < .74 ? smoothstep(0., 1., f/.74*.86)/.95 : 1.-smoothstep(0., 1., (f-.74)/.26))*(.45+.75*noise(p/l*.4+k*3.));
}
float height(vec2 p){
  float a = abs(p.x-way(p.y)); if (p.y > FORK) a = min(a, abs(p.x-other(p.y)));
  float off = smoothstep(2.5, 20., a)*smoothstep(6., 26., distance(p, vec2(0., 10.)))*(1.-.8*smoothstep(195., 222., p.y)*smoothstep(60., 20., abs(p.x)));
  off *= mix(1., smoothstep(13., 34., length((p-vec2(0., -4.))*vec2(.75, 1.))), plain); // the board's agents walk on open, level sand
  vec2 q = mat2(.83,-.56,.56,.83)*p;
  return off*(ridge(q, 15., 2.)*3. + smoothstep(18., 70., a)*ridge(q*vec2(1.,.8), 46., 5.)*9.) + (.22*noise(p*.35) + .05*sin(p.y*.8+p.x*.3))*(1.-plain*smoothstep(26., 12., distance(p, vec2(0., -4.))));
}
float box(vec3 p, vec3 b){ vec3 q = abs(p)-b; return length(max(q, 0.))+min(max(q.x, max(q.y, q.z)), 0.); }
// A pointed arch: two circles meeting over straight sides
float pointed(vec2 p, float w, float h){ p.x = abs(p.x); return p.y < h ? p.x-w : length(p-vec2(-w*.65, h))-w*1.65; }
float smin(float a, float b, float k){ float h = clamp(.5+.5*(b-a)/k, 0., 1.); return mix(b, a, h)-k*h*(1.-h); }
float robe(vec3 p){ // a hooded walker, about 1.7 high, heading towards +z, lamp in the left hand
  float a = clamp(p.y/1.32, 0., 1.); vec3 q = p; q.z += .34*(1.-a)*(1.-a)-.05; q.x *= 1.+.10*sin(p.y*3.+1.);
  float fold = .022*sin(atan(q.x, q.z)*9.+p.y*2.)*(1.-a);
  float body = max(length(q.xz*vec2(1.,.86))-mix(.50, .15, pow(a, .62))-fold, abs(p.y-.66)-.66);
  float hood = length((p-vec3(0.,1.43,.07))*vec3(1.08,.80,.92))-.205, peak = length((p-vec3(0.,1.60,-.09))*vec3(1.5,1.1,.8))-.10;
  vec3 m = p-vec3(-.14,1.06,.08), n = vec3(-.36,-.14,.16); float arm = length(m-n*clamp(dot(m,n)/dot(n,n), 0., 1.))-.075;
  return smin(smin(body, smin(hood, peak, .12), .15), arm, .08)*.66;
}
float stone(vec3 p){ // the waymark: an eight pointed column
  float h = height(vec2(way(FORK)-3.6, FORK+7.)); p -= vec3(way(FORK)-3.6, h+2.6, FORK+7.); vec2 q = mat2(.7071,-.7071,.7071,.7071)*p.xz; float w = .95-.09*p.y;
  float d = min(max(abs(p.x), abs(p.z)), max(abs(q.x), abs(q.y)))-w*.72; return max(d*.8, abs(p.y)-3.);
}
float city(vec3 p){
  p.z -= GATE; if (p.z < -14.) return -p.z-9.;
  float x = abs(p.x), g = pointed(p.xy, 4.6, 8.);
  float front = box(p-vec3(0., 9., 1.), vec3(8.4, 9.6, 2.6));
  front = max(front, -max(g, abs(p.z+1.)-8.));
  float rim = max(box(p-vec3(0., 9., -1.7), vec3(7.7, 9., .25)), -(g-.7)); front = min(front, rim);
  float wall = box(vec3(x-38., p.y-2.7, p.z-2.), vec3(31., 5., 1.6));
  float teeth = box(vec3(mod(x, 2.4)-1.2, p.y-8.2, p.z-2.), vec3(.62, .75, 1.)); if (x > 8. && x < 69.) wall = min(wall, teeth);
  vec3 t = vec3(x-10.6, p.y, p.z-1.); float r = 1.55-.030*t.y;
  float tower = max(length(t.xz)-r, t.y-23.); tower = min(tower, max(length(t.xz)-r-.5, abs(t.y-21.)-.55)); tower = min(tower, length((t-vec3(0.,23.2,0.))*vec3(1.,.72,1.))-1.15);
  vec3 o = vec3(p.x+20., p.y-9., p.z-22.); float dome = min(length(o*vec3(1.,.86,1.))-8.5, max(length(o.xz)-7.6, abs(o.y+4.)-5.));
  o = vec3(p.x-27., p.y-7., p.z-30.); dome = min(dome, min(length(o*vec3(1.,.8,1.))-6.5, max(length(o.xz)-5.8, abs(o.y+4.)-5.)));
  o = vec3(p.x+46., p.y-7., p.z-26.); dome = min(dome, max(box(o, vec3(4.,9.,4.)), 0.-9.));
  return min(min(front, wall), min(tower, dome));
}
float things(vec3 p){
  float d = 1e3;
  for (int i = 0; i < 3; i++) { vec3 f = p-vec3(folk[i].x, height(folk[i].xy)-.04, folk[i].y); float far = length(f-vec3(0.,.8,0.))-1.3; d = min(d, far > .6 ? far : robe(f)); }
  if (abs(p.z-FORK-7.) < 14.) d = min(d, stone(p));
  return min(d, city(p));
}
vec2 arc(vec2 p, float r, float a0, float a1, float w0, float w1, float w2){ float a = atan(p.y, p.x); if (a < a0-.6) a += 6.2832; float k = clamp(a, a0, a1), u = (k-a0)/(a1-a0); return vec2(distance(p, r*vec2(cos(k), sin(k))), u < .5 ? mix(w0, w1, smoothstep(0., 1., u*2.)) : mix(w1, w2, smoothstep(0., 1., u*2.-1.))); }
float edge(vec2 m, float z){ vec2 q = abs(vec2(m.x, z))-m.y*vec2(.52, .95); return length(max(q, 0.))+min(max(q.x, q.y), 0.)-m.y*.46; }
float ayn(vec3 p){ return smin(edge(arc(p.xy-vec2(0.,.5), .36, .62, 5.41, .085, .17, .12), p.z), edge(arc(p.xy-vec2(.12,-.42), .653, 1.4, 5.75, .12, .2, .05), p.z), .09); }
vec3 normal(vec3 p){ vec2 e = vec2(.004,-.004); return normalize(e.xyy*ayn(p+e.xyy)+e.yyx*ayn(p+e.yyx)+e.yxy*ayn(p+e.yxy)+e.xxx*ayn(p+e.xxx)); }
vec3 around(vec3 d){ return d.y > -.02 ? air(d, 1.) : tone*mix(vec3(.72,.33,.13), vec3(.20,.085,.05), smoothstep(0., .8, -d.y)); }
float star(vec2 p){ p = abs(fract(p)-.5); vec2 q = mat2(.7071,-.7071,.7071,.7071)*p; float d = min(max(p.x, p.y), max(abs(q.x), abs(q.y))); return min(abs(d-.345), abs(d-.2)); }
void main(){
  vec2 uv = (gl_FragCoord.xy*2.-res)/res.y-shift; uv = mat2(cos(roll), -sin(roll), sin(roll), cos(roll))*uv;
  vec3 f = normalize(aim-eye), rx = normalize(cross(vec3(0,1,0), f)), ry = cross(f, rx), d = normalize(f*lens+rx*uv.x+ry*uv.y), c = air(d, 1.);
  vec3 L = normalize(vec3(sun.x+.12, max(sun.y, .2)+.1, sun.z));
  float t = .05, kind = 0.;
  for (int i = 0; i < 300; i++) { vec3 p = eye+d*t; float g = (p.y-height(p.xz))*.42, o = things(p); if (min(g, o) < .0011*t+.0006) { kind = g < o ? 1. : 2.; break; } if (t > 420. || (p.y > 40. && d.y > 0.)) break; t += clamp(min(g, o), .006, 4.); }
  if (kind < .5 && stars > 0. && d.y > .04) { vec2 q = d.xy/abs(d.z)*90., i = floor(q); float h = hash(i); if (h > .955 && plain*smoothstep(orb+.03, orb, distance(d, normalize(sun))) < .5) c += stars*vec3(.9,.95,1.)*smoothstep(.16*h, 0., distance(fract(q), vec2(.5)+.3*(vec2(hash(i+3.), hash(i+7.))-.5)))*fract(h*77.); }
  if (kind > .5) {
    vec3 p = eye+d*t, n; float e = .012+.002*t;
    if (kind < 1.5) { float h = height(p.xz); n = normalize(vec3(h-height(p.xz+vec2(e,0.)), e, h-height(p.xz+vec2(0.,e)))); }
    else { vec2 k = vec2(.004+.0006*t, -(.004+.0006*t)); n = normalize(k.xyy*things(p+k.xyy)+k.yyx*things(p+k.yyx)+k.yxy*things(p+k.yxy)+k.xxx*things(p+k.xxx)); }
    vec3 base; bool built = kind > 1.5 && city(p) < .02+.003*t;
    if (kind < 1.5) {
      float w = noise(p.xz*.7)*5.; n = normalize(n+vec3(.07,0.,.22)*(sin(p.z*15.+p.x*4.+w*2.6)*.5+sin(p.z*27.+p.x*9.-w*3.)*.22)*exp(-t*.07));
      base = mix(vec3(.60,.27,.12), vec3(.80,.42,.19), noise(p.xz*.35))*(.93+.14*hash(floor(p.xz*160.)));
      // A trodden track; it forks
      float a = p.z > 15. ? abs(p.x-way(p.z)+.5*noise(p.zz*.4)-.25) : 9.; if (p.z > FORK) a = min(a, abs(p.x-other(p.z)+.5*noise(p.zz*.4+4.)-.25));
      base *= 1.+mix(-.35, 1.5, stars)*smoothstep(1.25, .45, a)*(.6+.4*noise(p.xz*5.));
    } else if (built) {
      base = mix(vec3(.66,.36,.19), vec3(.78,.47,.27), noise(p.xy*.8))*(.86+.14*step(.06, fract(p.y*1.4)));
      vec2 q = p.xy; float g = pointed(q, 4.6, 8.); q.x = abs(q.x);
      bool tile = (q.x < 8. && p.z < GATE-1.2 && g > .7) || (q.x < 5. && p.z > GATE-1.5 && g < .6) || (q.x > 8.9 && q.x < 13. && p.y > 20.) || (p.z > GATE+9. && p.y > 8.);
      if (tile) { vec2 u = p.z > GATE-1.3 && q.x < 5. ? vec2(p.z, p.y) : p.xy; float s = star(u*.52); base = mix(vec3(.05,.42,.43), vec3(.04,.20,.40), step(.5, noise(floor(u*.52)*3.1))); base = mix(vec3(.93,.72,.42), base, smoothstep(.016, .03, s)); }
    } else if (abs(p.z-FORK-7.) < 2.5 && abs(p.x-way(FORK)+3.6) < 2.5) { base = vec3(.52,.30,.18); float s = star(vec2(p.x-way(FORK)+3.6, p.y-height(vec2(way(FORK)-3.6, FORK+7.)))*.62+.5); base = mix(vec3(.05,.55,.53), base, smoothstep(.02, .045, s)); }
    else base = vec3(.16,.065,.04);
    float lit = clamp(dot(n, L), 0., 1.), sh = 1., st = .25;
    for (int i = 0; i < 44; i++) { vec3 q = p+n*.03+L*st; float g = min((q.y-height(q.xz))*.9, things(q)); sh = min(sh, 9.*g/st); st += clamp(g, .1, 3.); if (sh < .02 || st > 60.) break; }
    sh = clamp(sh, 0., 1.);
    c = tone*base*(vec3(.20,.115,.10)*(.8+.5*n.y)*(built ? 3.4 : 1.)+vec3(1.75,1.12,.66)*(kind < 1.5 ? lit*lit*1.35 : lit)*sh);
    c += tone*vec3(1.,.6,.3)*pow(clamp(dot(reflect(d, n), L), 0., 1.), 22.)*.16*sh;
    if (kind < 1.5) c += plain*base*vec3(1.05,.72,.42)*exp(-dot(p.xz-vec2(0.,OZ), p.xz-vec2(0.,OZ))*.028); // the letter lights the sand
    if (kind > 1.5) c += tone*glow*.5*pow(1.-clamp(dot(-d, n), 0., 1.), 3.);
    c = mix(c, air(normalize(vec3(d.x, .012, d.z)), 0.), 1.-exp(-pow(t*fog, 1.35)));
  }
  // The glass letter
  float cs = cos(turn), sn = sin(turn); mat2 M = mat2(cs, sn, -sn, cs);
  vec3 ro = (eye-vec3(0., OY, OZ))/S, rd = d; ro.xz = M*ro.xz; rd.xz = M*rd.xz;
  vec3 a = (-vec3(.95,1.4,.36)-ro)/rd, b = (vec3(.95,1.4,.36)-ro)/rd, lo = min(a, b), hi = max(a, b); float u = max(max(max(lo.x, lo.y), lo.z), 0.), end = min(min(hi.x, hi.y), hi.z);
  if (u < end && u*S < t) {
    bool hit = false; for (int i = 0; i < 110; i++) { float g = ayn(ro+rd*u); if (g < .0012) { hit = true; break; } u += g*.85; if (u > end) break; }
    vec3 p = ro+rd*u;
    if (hit && u*S < t && p.y*S+OY > .1) {
      vec3 n = normal(p), i1 = refract(rd, n, .74); float len = .03; for (int i = 0; i < 40; i++) { float g = -ayn(p+i1*len); if (g < .002) break; len += max(g, .006); }
      vec3 m = -normal(p+i1*len), o1 = refract(i1, m, 1.28), o2 = refract(i1, m, 1.35), rf = reflect(rd, n); if (dot(o1,o1) < .1) o1 = reflect(i1, m); if (dot(o2,o2) < .1) o2 = reflect(i1, m);
      mat2 B = mat2(cs, -sn, sn, cs); o1.xz = B*o1.xz; o2.xz = B*o2.xz; rf.xz = B*rf.xz;
      vec3 e1 = around(o1), e2 = around(o2), g = vec3(e1.r, mix(e1.g, e2.g, .5), e2.b)*exp(-len*vec3(.35,1.5,3.1))*1.5;
      float flow = .5+.5*sin(p.y*5.2-p.x*3.4+m.x*3.6+m.y*2.2+time*.28); g += mix(vec3(.03,.50,.50), vec3(.06,.20,.50), smoothstep(-.6, .8, m.y))*pow(flow, 2.4)*1.05;
      float fr = .05+.95*pow(1.-clamp(dot(-rd, n), 0., 1.), 4.); g = mix(g, around(rf)*1.25, fr*.72);
      g = mix(g, g*.45+vec3(1.,.50,.17)*(.30+.95*exp(-len*2.2))+vec3(1.,.8,.5)*fr*.5, plain);
      c = g+vec3(1.,.93,.80)*pow(max(dot(rf, normalize(vec3(-.55,.75,-.5))), 0.), 46.)*.95+vec3(1.,.62,.28)*pow(max(dot(rf, normalize(vec3(.6,.35,.6))), 0.), 9.)*.5;
    }
  }
  float k = noise(vec2(d.x*7.-time*.22, d.y*34.))*noise(vec2(d.x*19.-time*.5, d.y*70.)); c += tone*glow*k*smoothstep(.20, 0., abs(d.y+.035))*.30;
  // The storm: sheets of sand between you and everything else
  if (dust > 0.) { vec2 q = vec2(d.x*2.2-time*1.3, d.y*3.6+d.x*.5); float m = fbm(q*1.3+fbm(q*2.+time*.3)*1.6), near = 1.-exp(-min(t, 90.)*.16*dust); c = mix(c, mix(low*.34, low*1.02, m*m*1.9), clamp(near*(.45+m*.95), 0., .97)); c += low*.5*dust*pow(noise(vec2(d.x*26.-time*9., d.y*130.+d.x*30.)), 7.); }
  gl_FragColor = vec4(c, 1.);
}
