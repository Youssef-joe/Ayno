// The journey: the scroll position picks the frame, and the lamps, labels and answers are drawn over it
{
const FRAMES = 280, $ = (s) => document.querySelector(s), canvas = $('#film'), ctx = canvas.getContext('2d'), road = $('.journey'), stage = $('.stage');
const calm = matchMedia('(prefers-reduced-motion:reduce)').matches, clamp = (x) => Math.min(1, Math.max(0, x));
const names = ['review-1', 'build-1', 'deploy-1'], beats = [...document.querySelectorAll('[data-in]')].map((el) => ({ el, from: +el.dataset.in, to: +el.dataset.out }));
const hero = [$('#scene'), $('#folk'), $('.words'), $('.speak'), $('.follow')];
const answers = { fork: null, storm: null };
let tall, images, p = -1, aim = 0, width, height;

// First every 32nd frame, then the ones between, so a slow line gets a rough film early instead of a smooth one late
const load = () => {
  const set = tall ? 'tall' : 'wide', mine = images = new Array(FRAMES), order = [];
  for (let step = 32; step; step >>= 1) for (let n = 0; n < FRAMES; n += step) if (!order.includes(n)) order.push(n);
  const next = () => {
    const n = order.shift(); if (n === undefined || images !== mine) return;
    const image = new Image();
    image.onload = () => { mine[n] = image; if (Math.abs(n - aim * (FRAMES - 1)) < 33) p = -1; next(); }; image.onerror = next;
    image.src = `film/${set}/${String(n).padStart(3, '0')}.webp`;
  };
  for (let n = 0; n < 6; n++) next();
};
const near = (n, way) => { for (let i = n; i >= 0 && i < FRAMES; i += way) if (images[i]) return i; return -1; };

// An agent's lamp: working, waiting for an answer, or out
const lampOf = (i, at) => i === 1 && !answers.fork && at > .44 && at < .6 ? 'ask' : i === 2 && !answers.storm && at > .6 && at < .78 ? 'ask' : i === 2 && answers.storm === 'stop' && at > .6 ? 'out' : 'on';
const LIGHT = { on: ['160,255,240', '60,220,205'], ask: ['255,226,170', '255,150,40'] };
const chips = $('#chips');
names.forEach((name) => { const chip = document.createElement('div'), text = document.createElement('p'), b = document.createElement('b'), span = document.createElement('span'); chip.className = 'chip'; chip.style.setProperty('--up', `${[190, 112, 34][chips.children.length]}px`); text.className = 'glass'; b.textContent = name; text.append(b, span); chip.append(text); chips.append(chip); });
const STEPS = [['Read login.ts', 'The form accepts an empty password', 'Read reset.ts'], ['Edit login.test.ts', 'Run the login tests', 'All 24 tests pass'], ['Read package.json', 'Check the version number', 'Wait for the tests']];

const draw = (at) => {
  const s = journey.at(at, tall), exact = at * (FRAMES - 1), a = near(Math.floor(exact), -1), b = near(Math.ceil(exact), 1), one = a < 0 ? b : a;
  if (one < 0) return;
  const w = images[one].naturalWidth, h = images[one].naturalHeight, scale = Math.max(width / w, height / h), x = (width - w * scale) / 2, y = (height - h * scale) / 2;
  const paint = (n, alpha) => { ctx.globalAlpha = alpha; ctx.drawImage(images[n], x, y, w * scale, h * scale); };
  ctx.globalCompositeOperation = 'source-over'; paint(one, 1);
  if (b > one && !calm) paint(b, clamp((exact - one) / (b - one)));
  for (const n of [Math.round(exact) + 2, Math.round(exact) + 4, Math.round(exact) - 2]) images[n]?.decode?.().catch(() => {});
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
  if (to === p) return;
  p = to; overlay(calm ? aim : p); draw(p);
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
