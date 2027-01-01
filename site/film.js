// The journey: the scroll position picks the frame, and the lamps, labels and answers are drawn over it
{
const FRAMES = 280, $ = (s) => document.querySelector(s), canvas = $('#film'), ctx = canvas.getContext('2d'), road = $('.journey'), stage = $('.stage');
const calm = matchMedia('(prefers-reduced-motion:reduce)').matches, clamp = (x) => Math.min(1, Math.max(0, x));
const names = ['review-1', 'build-1', 'deploy-1'], beats = [...document.querySelectorAll('[data-in]')].map((el) => ({ el, from: +el.dataset.in, to: +el.dataset.out }));
const hero = [$('#scene'), $('#folk'), $('.words'), $('.speak'), $('.follow')];
const answers = { fork: null, storm: null };
let tall, film, fresh, p = -1, aim = 0, width, height;

// The film is one file: every 32nd frame first, then the ones between, so a slow line gets a rough film early instead of a smooth one late.
// Each frame in it: number (2 bytes), length (4 bytes), picture. tools/film/pack.mjs writes it
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const avif = createImageBitmap(new Blob([Uint8Array.from(atob('AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAdAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAQAAAAEAAAABBwaXhpAAAAAAMKCgoAAAAMYXYxQ4EATAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAlbWRhdAoKAgAABUz/xq+UBDIPEADTgNtmmhAAEACkfmmQ'), (c) => c.charCodeAt(0))], { type: 'image/avif' })).then((b) => { b.close(); return true; }, () => false);
const load = async () => {
  const mine = film = { blobs: new Array(FRAMES), ready: new Map(), busy: new Set() }, type = await avif ? 'avif' : 'webp', url = `film/${tall ? 'tall' : 'wide'}.${type}.bin`;
  // On a very slow line, or when the visitor asks to save data, every other frame is enough
  const line = navigator.connection, enough = line?.saveData || /2g/.test(line?.effectiveType) ? FRAMES / 2 : FRAMES;
  let rest = new Uint8Array(0), got = 0, frames = 0;
  for (let tries = 0; tries < 6 && film === mine; tries++) {
    const stop = new AbortController();
    try {
      // A dropped connection carries on where it stopped
      const answer = await fetch(url, { headers: got ? { Range: `bytes=${got}-` } : {}, priority: 'low', signal: stop.signal });
      if (answer.status === 416) return; if (!answer.ok) throw new Error(answer.status);
      let skip = answer.status === 206 ? 0 : got; const reader = answer.body.getReader();
      for (;;) {
        let { done, value } = await reader.read(); if (done) return; if (film !== mine) return stop.abort();
        if (skip) { const cut = Math.min(skip, value.length); skip -= cut; value = value.subarray(cut); }
        got += value.length; tries = 0;
        const all = new Uint8Array(rest.length + value.length); all.set(rest); all.set(value, rest.length); let at = 0;
        for (const view = new DataView(all.buffer); all.length - at >= 6;) {
          const n = view.getUint16(at), size = view.getUint32(at + 2); if (all.length - at - 6 < size) break;
          mine.blobs[n] = new Blob([all.subarray(at + 6, at + 6 + size)], { type: `image/${type}` }); at += 6 + size; frames++;
          if (Math.abs(n - aim * (FRAMES - 1)) < 33) want();
        }
        rest = all.slice(at); if (frames >= enough) return stop.abort();
      }
    } catch { await pause(600 * (tries + 1)); }
  }
};
// Only the pictures around the current one are kept unpacked, and a few far apart for quick jumps. Unpacking happens off the main thread
const want = () => {
  const mine = film, to = Math.round(aim * (FRAMES - 1)), here = p < 0 ? to : Math.round(p * (FRAMES - 1)), way = to < here ? -1 : 1, list = [], keep = (n) => n % 32 === 0 || Math.min(Math.abs(n - here), Math.abs(n - to)) <= 12;
  for (const [n, picture] of mine.ready) if (!keep(n)) { picture.close(); mine.ready.delete(n); }
  for (let d = 0; d <= 8; d++) list.push(here + d * way, to + d, to - d);
  for (let n = 0; n < FRAMES; n += 32) list.push(n);
  for (const n of [nearest(mine.blobs, here), nearest(mine.blobs, to), ...list]) {
    if (mine.busy.size >= 4) return; if (!mine.blobs[n] || mine.ready.has(n) || mine.busy.has(n)) continue;
    mine.busy.add(n);
    createImageBitmap(mine.blobs[n]).then((picture) => { if (film !== mine) return picture.close(); mine.ready.set(n, picture); fresh = true; }, () => { mine.blobs[n] = undefined; }).then(() => { mine.busy.delete(n); if (film === mine) want(); });
  }
};
const nearest = (list, n) => { for (let d = 0; d < FRAMES; d++) { if (list[n - d]) return n - d; if (list[n + d]) return n + d; } return -1; };
const near = (n, way) => { for (let i = n; i >= 0 && i < FRAMES; i += way) if (film.ready.has(i)) return i; return -1; };

// An agent's lamp: working, waiting for an answer, or out
const lampOf = (i, at) => i === 1 && !answers.fork && at > .44 && at < .6 ? 'ask' : i === 2 && !answers.storm && at > .6 && at < .78 ? 'ask' : i === 2 && answers.storm === 'stop' && at > .6 ? 'out' : 'on';
const LIGHT = { on: ['160,255,240', '60,220,205'], ask: ['255,226,170', '255,150,40'] };
const chips = $('#chips');
names.forEach((name) => { const chip = document.createElement('div'), text = document.createElement('p'), b = document.createElement('b'), span = document.createElement('span'); chip.className = 'chip'; chip.style.setProperty('--up', `${[190, 112, 34][chips.children.length]}px`); text.className = 'glass'; b.textContent = name; text.append(b, span); chip.append(text); chips.append(chip); });
const STEPS = [['Read login.ts', 'The form accepts an empty password', 'Read reset.ts'], ['Edit login.test.ts', 'Run the login tests', 'All 24 tests pass'], ['Read package.json', 'Check the version number', 'Wait for the tests']];

const draw = (at) => {
  const s = journey.at(at, tall), exact = at * (FRAMES - 1), a = near(Math.floor(exact), -1), b = near(Math.ceil(exact), 1);
  // Blend two neighbours; if they are far apart, as on a slow line, show the closer one
  const close = b - a <= 8, one = a < 0 ? b : b < 0 || close || exact - a < b - exact ? a : b;
  if (one < 0) return;
  const { width: w, height: h } = film.ready.get(one), scale = Math.max(width / w, height / h), x = (width - w * scale) / 2, y = (height - h * scale) / 2;
  const paint = (n, alpha) => { ctx.globalAlpha = alpha; ctx.drawImage(film.ready.get(n), x, y, w * scale, h * scale); };
  ctx.globalCompositeOperation = 'source-over'; paint(one, 1);
  if (b > one && close && !calm) paint(b, clamp((exact - one) / (b - one)));
  ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 1;
  s.folk.forEach(([fx, fz], i) => {
    const q = journey.project(s, [fx - .52, 1.02, fz + .26]), lamp = lampOf(i, at);
    if (q.far < .6) return;
    const half = h * scale / 2, X = width / 2 + q.x * half, Y = height / 2 - q.y * half;
    if (!tall && innerWidth > 860) chips.children[i].style.transform = `translate(${X / width * stage.clientWidth}px,${Y / height * stage.clientHeight}px)`;
    if (lamp === 'out' || at < .09) return;
    const r = Math.max(1.6, .085 * s.lens / q.far * half), power = clamp((at - .09) / .05) * Math.exp(-q.far * s.fog * 1.5) * (1 - .45 * s.dust), [core, halo] = LIGHT[lamp];
    for (const [size, colour, alpha] of [[r * 11, halo, .30], [r * 4, halo, .55], [r * 1.5, core, 1]]) { const g = ctx.createRadialGradient(X, Y, 0, X, Y, size); g.addColorStop(0, `rgba(${colour},${alpha * power})`); g.addColorStop(1, `rgba(${colour},0)`); ctx.fillStyle = g; ctx.fillRect(X - size, Y - size, size * 2, size * 2); }
  });
};
const overlay = (at) => {
  // The live hero dissolves into the first frames of the film
  const gone = clamp((at - .004) / .03), words = clamp(at / .022);
  hero.forEach((el, i) => { const o = 1 - (i === 0 ? gone : words); el.style.opacity = o; el.style.visibility = o ? '' : 'hidden'; if (i === 2 || i === 3) el.style.transform = `translateY(${-words * 50}px)`; });
  window.heroScene.show(gone < 1); stage.classList.toggle('far', at > .03);
  for (const { el, from, to } of beats) {
    const o = Math.min(clamp((at - from) / .022), clamp((to - at) / .022)), side = at < (from + to) / 2 ? 1 : -1;
    el.style.opacity = o; el.style.visibility = o > .02 ? 'visible' : 'hidden'; if (el !== chips) el.style.transform = calm ? '' : `translateY(${(1 - o) * 46 * side}px)`;
  }
  const t = clamp((at - .255) / .16); [...chips.children].forEach((chip, i) => { const text = STEPS[i][Math.min(2, Math.floor(t * 3 + i * .3 - .2 < 0 ? 0 : t * 3 + i * .3 - .2))], span = chip.querySelector('span'); if (span.textContent !== text) span.textContent = text; });
  $('.trail').style.opacity = clamp((at - .03) / .04); $('.trail i').style.transform = `scaleX(${at})`;
};
const measure = () => {
  const ratio = Math.min(devicePixelRatio || 1, 1.5); width = canvas.width = Math.round(stage.clientWidth * ratio); height = canvas.height = Math.round(stage.clientHeight * ratio);
  const now = width / height < .8; if (now !== tall) { tall = now; load(); } p = -1;
};
const frame = () => {
  requestAnimationFrame(frame);
  const box = road.getBoundingClientRect(); if (box.bottom < 0 || box.top > innerHeight) return;
  // Rest on a whole frame: between two, the picture would be doubled. On the move that reads as motion blur
  aim = Math.round(clamp(-box.top / (box.height - stage.clientHeight)) * (FRAMES - 1)) / (FRAMES - 1);
  // With reduced motion the film is a set of stills, one for each part of the story
  const still = [0, .15, .33, .5, .68, .84, .96].reduce((a, b) => Math.abs(b - aim) < Math.abs(a - aim) ? b : a);
  const to = calm ? (aim < .03 ? 0 : still || .15) : p < 0 ? aim : Math.abs(aim - p) < .00005 ? aim : p + (aim - p) * .16;
  if (to === p && !fresh) return;
  fresh = false; p = to; want(); overlay(calm ? aim : p); draw(p);
};

// Your answers change what they do, and end up in the story at the gate
const TOLD = {
  Postgres: 'Setting up the tests with Postgres', SQLite: 'Setting up the tests with SQLite',
  allow: 'Published the package. You allowed it once.', refuse: 'Left the package alone and carried on', stop: 'Ended before the package was published',
};
const story = () => {
  const rows = [['review-1', 'Found that the form accepts an empty password'], ['build-1', 'Added a test. All 24 pass'],
    ['build-1', 'Asked which database the tests should use'], answers.fork ? ['You', `Answered ${answers.fork}`, 1] : ['You', 'fork', 2],
    ['deploy-1', 'Asked to publish the package'], answers.storm ? ['You', { allow: 'Allowed it once. The package is out', refuse: 'Refused. Nothing was published', stop: 'Stopped deploy-1. Nothing was published' }[answers.storm], 1] : ['You', 'storm', 2]];
  $('#story').replaceChildren(...rows.map(([who, what, kind]) => {
    const li = document.createElement('li'), b = document.createElement('b'), text = document.createElement('span'); b.textContent = who; if (kind) li.className = 'you';
    if (kind === 2) { const back = document.createElement('button'); back.type = 'button'; back.textContent = 'go back and answer'; back.onclick = () => go(what === 'fork' ? .505 : .68); text.append('Haven’t answered, so it is still waiting: ', back); } else text.textContent = what;
    li.append(b, text); return li;
  }));
};
const go = (at) => scrollTo({ top: road.offsetTop + at * (road.offsetHeight - stage.clientHeight), behavior: calm ? 'auto' : 'smooth' });
for (const id of ['fork', 'storm']) $(`#${id}`).onclick = ({ target }) => {
  const a = target.dataset.a; if (!a) return;
  answers[id] = a; const box = $(`#${id} .ask`); box.dataset.s = a === 'stop' ? 'gone' : 'on';
  box.querySelector('.who span').textContent = a === 'stop' ? 'Stopped' : 'Working'; box.querySelector('.q').textContent = TOLD[a];
  box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === target)); story(); p = -1;
};
$('.follow').onclick = (e) => { e.preventDefault(); go(.15); };
story(); addEventListener('resize', measure); measure(); requestAnimationFrame(frame);
}
