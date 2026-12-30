// The Ayno eye: an engraving drawn per pixel. Contour lines are offsets of the eyelid,
// so a published event travels outwards through the whole drawing.
{
const VS = `#version 300 es
in vec2 a;void main(){gl_Position=vec4(a,0,1);}`;
const FS = `#version 300 es
precision highp float;
uniform vec2 res,ctr,look,mouse;uniform float scl,time,open,dil,px;uniform int mode;uniform float pulse[4];uniform vec4 calm;
out vec4 o;
const vec3 OR=vec3(1.,.306,.102),INK=vec3(.105,.055,.04),CR=vec3(1.,.945,.87),TE=vec3(.02,.60,.60);
float h1(vec2 p){uvec2 v=uvec2(ivec2(floor(p+.5))+4096);uint n=v.x*1597334677u^v.y*3812015801u;n=(n^(n>>15u))*2246822519u;n^=n>>13u;return float(n&65535u)/65535.;}
float smin(float a,float b){float h=max(.07-abs(a-b),0.)/.07;return min(a,b)-h*h*.0175;}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float ves(vec2 p,float hh){p=abs(p);float R=(1.+hh*hh)/(2.*hh),c=R-hh;return p.x*c>p.y+c?length(p-vec2(1,0)):length(p+vec2(0,c))-R;}
// distance to a quadratic curve, with the position along it
vec2 bez(vec2 p,vec2 A,vec2 B,vec2 C){float bd=1e9,bt=0.;vec2 a=A;for(int i=1;i<=18;i++){float t=float(i)/18.;vec2 b=mix(mix(A,B,t),mix(B,C,t),t),q=b-a;float h=clamp(dot(p-a,q)/dot(q,q),0.,1.),d=length(p-a-q*h);if(d<bd){bd=d;bt=(float(i)-1.+h)/18.;}a=b;}return vec2(bd,bt);}
float fill(float d,float e){return smoothstep(e,-e,d);}
float lines(float s,float k){float w=fwidth(s)*1.1,v=abs(fract(s)-.5)*2.;return smoothstep(k+w,k-w,v)*step(.015,k);}
vec2 bend(vec2 p){p.y-=.10*p.x+.05*sin(p.x*2.2);p.y/=p.y>0.?1.12:.88;return p;}

vec3 ball(vec2 p,vec2 q,float d,vec2 g,vec3 iris,float e,float fine){
  // white of the eye, shaded with curved strokes
  float sh=smoothstep(-.02,-.30,d);float lid=smoothstep(.30,-.02,-d)*step(0.,q.y)*.5;
  float k=clamp((1.-sh)*.55+lid*.7+smoothstep(.45,1.,abs(p.x))*.35,0.,.9);
  vec3 c=mix(CR,INK,lines((p.y+.22*p.x*p.x)*fine,k*.8));
  vec2 v=p-g;float r=length(v),a=atan(v.y,v.x),R=.40;
  if(r<R+.02){
    float rr=r/R;
    float f=a*28.+3.*ns(vec2(a*5.,r*9.))+ (ns(vec2(a*14.,3.))-.5)*4.*rr;
    float kk=mix(.75,.22,smoothstep(.35,.72,rr));kk=mix(kk,.85,smoothstep(.72,1.,rr));
    vec3 ic=mix(iris,mix(iris,CR,.65),smoothstep(.75,.42,rr)*.85);
    ic=mix(ic,INK,lines(f/3.14159*2.,kk)*.92);
    ic=mix(ic,INK,lines(rr*9.,.22)*.45);
    ic=mix(ic,INK,smoothstep(.90,.96,rr));
    float pu=.36+dil*.16+.012*sin(a*9.);
    ic=mix(ic,INK,fill(rr-pu,e/R));
    c=mix(c,ic,fill(r-R,e));
    c=mix(c,INK,smoothstep(.16,.0,-d)*.55*step(0.,q.y));
    c=mix(c,CR,fill(length((v-vec2(-.13,.14))*vec2(1.,.8))-.066,e));
    c=mix(c,CR,fill(length(v-vec2(.13,-.13))-.024,e));
  }
  return c;
}

vec3 hero(vec2 fc){
  vec2 p=(fc-ctr)/scl;float e=1.2/scl;
  vec2 q=bend(p);q.y/=max(open,.04);
  float d=ves(q,.47);
  float far=ves(bend(p),.47);
  float w=0.;for(int i=0;i<4;i++){float ag=time-pulse[i];if(ag>0.&&ag<5.)w+=exp(-pow((far-ag*.95)*5.5,2.))*exp(-ag*.45);}
  // skin: contour lines, swelling where the form turns away from the light
  float n=ns(p*1.3+3.)*.6+ns(p*2.9)*.25;
  float s=far+.07*n+.028*sin(p.x*1.8+time*.25)+w*.045;
  float up=smoothstep(-.05,.25,q.y);
  float k=.25+.20*n;
  k+=.55*exp(-pow((far-.20)*9.,2.))*up;
  k+=.28*exp(-pow((far-.13)*7.,2.))*(1.-up);
  k+=.34*smoothstep(-.7,-1.5,p.x)*smoothstep(1.3,.1,abs(p.y-.1));
  k-=.22*exp(-pow((far-.42)*5.,2.))*up;
  k+=.22*smoothstep(1.2,2.6,length(p-vec2(-.2,.5)));
  vec2 uv=fc/res;float quiet=smoothstep(.62,1.25,length((uv-calm.xy)/calm.zw));
  k=(k+w*.5)*mix(.0,1.,quiet);
  float fr=clamp(scl/8.6,20.,46.);
  vec3 ln=mix(INK,CR,clamp(w*1.7,0.,1.));
  vec3 c=mix(OR,vec3(1.,.40,.16),.5*exp(-far*1.6));
  c=mix(c,ln,lines(s*fr,clamp(k,0.,.86)));
  // cross-hatching in the deepest shadow
  float x=exp(-pow((far-.17)*11.,2.))*up*.45*quiet;c=mix(c,INK,lines((p.x*.8+p.y*1.1)*fr*.9,x));
  // brow
  vec2 b=bez(p,vec2(-1.22,.60),vec2(-.25,1.24),vec2(1.62,.74));float bw=.105*pow(sin(3.14159*clamp(b.y*.86+.12,0.,1.)),.6);
  float hair=lines((p.x*1.15-p.y*.75+.05*ns(p*9.))*fr*1.05,.20);
  c=mix(c,mix(INK,OR,hair*.9),fill(b.x-bw,e));
  // eye
  if(d<.0)c=ball(p,q,d,look,TE,e,fr*.8);
  // kohl, tail, tear and spiral
  float kw=mix(.045,.105,smoothstep(-.1,.2,q.y))*(1.-.35*smoothstep(.2,-1.,p.x));
  float m=abs(far*step(.5,open)+d*step(open,.5)-kw*.35)-kw*.65;
  vec2 t=bez(p,vec2(.90,.13),vec2(1.35,.14),vec2(2.05,.36));m=smin(m,t.x-mix(.058,.026,t.y));
  t=bez(p,vec2(-.96,-.115),vec2(-1.12,-.16),vec2(-1.30,-.36));m=smin(m,t.x-mix(.042,.008,t.y));
  t=bez(p,vec2(-.30,-.46),vec2(-.27,-.80),vec2(-.40,-1.16));m=smin(m,t.x-mix(.075,.012,t.y));
  vec2 S=vec2(1.38,-.80);
  t=bez(p,vec2(.12,-.47),vec2(.52,-1.12),S+vec2(0.,-.27));m=smin(m,t.x-mix(.05,.042,t.y));
  vec2 z=p-S;float a=atan(z.x,-z.y);if(a<0.)a+=6.28318;
  for(int i=0;i<3;i++){float th=a+6.28318*float(i);if(th<10.6)m=min(m,abs(length(z)-(.27-.0205*th))-mix(.042,.026,th/10.6));}
  // engraved highlight inside the kohl
  c=mix(c,INK,fill(m,e));
  c=mix(c,OR,fill(abs(m+.024)-.0035,e)*.8);
  c=mix(c,CR,fill(m,e)*clamp(w*.9,0.,.75));
  if(open<.5&&d<0.)c=mix(c,INK,.0);
  return c;
}

vec3 crowd(vec2 fc){
  float cw=scl;vec2 cell=vec2(cw,cw*.60);vec2 g=fc/cell;float row=floor(g.y);g.x+=mod(row,2.)*.5;vec2 id=floor(g);
  vec2 c0=(id+.5-vec2(mod(row,2.)*.5,0.))*cell;float u=cw*.405;vec2 p=(fc-c0)/u;float r=h1(id+7.);
  if(r<.5)p.x=-p.x;
  float bt=mod(time*.6+r*13.,7.);float op=min(open,1.-.96*exp(-pow((bt-1.)*7.,2.)));
  vec2 q=bend(p);float far=ves(q,.5);q.y/=max(op,.05);float d=ves(q,.5),e=1.2/u;
  vec2 dir=(mouse-c0)/u;dir=dir/(1.+length(dir)*.9)*vec2(.42,.20);if(r<.5)dir.x=-dir.x;
  float w=0.;vec2 o2=mouse;for(int i=0;i<4;i++){float ag=time-pulse[i];if(ag>0.&&ag<4.)w+=exp(-pow((length(fc-o2)/cw-ag*2.2)*2.2,2.))*exp(-ag*.5);}
  vec3 col=mix(INK,mix(OR,CR,clamp(w,0.,1.)),lines((far+.04*ns(p*2.+id))*clamp(u/8.,8.,17.),.26+.2*r+w*.4));
  vec3 ir=r<.34?OR:(r<.72?TE:vec3(.93,.62,.12));
  if(d<0.)col=ball(p,q,d,dir,ir,e,clamp(u/7.,8.,20.));
  float m=abs(d-.03)-.055;vec2 t=bez(p,vec2(.88,.12),vec2(1.02,.13),vec2(1.22,.24));m=smin(m,t.x-mix(.06,.02,t.y));
  col=mix(col,mix(OR,CR,clamp(w,0.,1.)),fill(m,e));
  return col;
}
void main(){vec2 fc=gl_FragCoord.xy;o=vec4(mode==0?hero(fc):crowd(fc),1);}`;

const still = matchMedia('(prefers-reduced-motion: reduce)');
window.aynoEye = (canvas, mode) => {
  const gl = canvas.getContext('webgl2', {antialias: false, preserveDrawingBuffer: true});
  if (!gl) return {pulse() {}};
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x);
    if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(x)); return x; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(pr, 0, 'a'); gl.vertexAttribPointer(gl.getAttribLocation(pr, 'a'), 2, gl.FLOAT, false, 0, 0);
  const U = n => gl.getUniformLocation(pr, n), u = Object.fromEntries(['res','ctr','look','mouse','scl','time','open','dil','mode','pulse','calm'].map(n => [n, U(n)]));
  let W, H, k, seen = true, raf = 0, t0 = performance.now(), look = [0, .02], aim = [-.12, -.03], mouse = [0, 0], target = null, dil = 0, slot = 0, close = -9;
  const pulses = new Float32Array(4).fill(-99);
  const geo = () => { const narrow = canvas.clientWidth < 900;
    return narrow ? {c: [.47, .70], s: Math.min(.36 * W, .24 * H), calm: [.4, .12, 1.1, .36]} : {c: [.605, .565], s: Math.min(.255 * W, .40 * H), calm: [.17, .24, .40, .50]}; };
  const size = () => { k = Math.min(devicePixelRatio || 1, 2); W = canvas.width = Math.round(canvas.clientWidth * k); H = canvas.height = Math.round(canvas.clientHeight * k); gl.viewport(0, 0, W, H); kick(); };
  const draw = now => {
    raf = 0; const t = (now - t0) / 1000, g = geo();
    if (mode == 0 && target) { const x = (target[0] - g.c[0] * W) / g.s, y = (target[1] - g.c[1] * H) / g.s, l = 1 + Math.hypot(x, y) * .8; aim = [x / l * .46, y / l * .17]; }
    else if (mode == 0 && !still.matches) aim = [Math.sin(t * .5) * .2 - .08, Math.sin(t * .37) * .05];
    const want = target || [W * .5, H * -.4]; for (const i of [0, 1]) { look[i] += (aim[i] - look[i]) * .09; mouse[i] += (want[i] - mouse[i]) * .12; }
    if (still.matches) { look = [...aim]; mouse = [...want]; }
    dil *= .965; const bl = still.matches ? 9 : (t % 7.3) - 6.6;
    const open = Math.min(1 - .97 * Math.exp(-((bl * 8) ** 2)), 1 - .97 * Math.exp(-(((t - close - .25) * 6) ** 2)));
    gl.uniform2f(u.res, W, H); gl.uniform2f(u.ctr, g.c[0] * W, g.c[1] * H); gl.uniform2f(u.look, ...look); gl.uniform2f(u.mouse, ...mouse);
    gl.uniform1f(u.scl, mode ? Math.max(150 * k, W / 9) : g.s); gl.uniform1f(u.time, t); gl.uniform1f(u.open, mode ? 1 - .97 * Math.exp(-(((t - close - .4) * 3) ** 2)) : open);
    gl.uniform1f(u.dil, dil); gl.uniform1i(u.mode, mode); gl.uniform1fv(u.pulse, pulses); gl.uniform4f(u.calm, ...g.calm);
    gl.drawArrays(gl.TRIANGLES, 0, 3); if (seen && !still.matches) kick();
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
  addEventListener('pointermove', e => { const r = canvas.getBoundingClientRect(); target = [(e.clientX - r.left) * k, (r.bottom - e.clientY) * k]; if (still.matches) kick(); }, {passive: true});
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) kick(); }); io.observe(canvas);
  const ro = new ResizeObserver(size); ro.observe(canvas); size();
  return {
    pulse() { if (still.matches) return; pulses[slot++ % 4] = (performance.now() - t0) / 1000; dil = 1; kick(); },
    blink() { if (still.matches) return; close = (performance.now() - t0) / 1000; kick(); }
  };
};
}
