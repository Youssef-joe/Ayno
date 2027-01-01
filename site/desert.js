// The three pretend agents in the desert
{
const $ = (s) => document.querySelector(s), folk = $('#folk'), canvas = $('#scene');
const names = ['review-1', 'build-1', 'deploy-1'], says = { on: 'Working', last: 'Finishing a command', held: 'Paused', gone: 'Stopped' };
folk.innerHTML = names.map((name) => `<div class="folk" data-s="on"><svg viewBox="0 0 120 130" aria-hidden="true">
<radialGradient id="g-${name}"><stop stop-color="#5ff0e0" stop-opacity=".9"/><stop offset="1" stop-color="#5ff0e0" stop-opacity="0"/></radialGradient>
<path d="M44 94 C38 118 22 150 4 176 L74 176 C78 150 78 118 76 94Z" fill="#35150b" opacity=".42"/>
<path d="M60 22c-8 0-12 6-12 13 0 6-3 10-6 17-5 13-8 30-9 45 9 3 44 3 54 0-1-17-5-33-10-45-3-7-5-11-5-17 0-7-4-13-12-13Z" fill="#26100a"/>
<path d="M60 22c8 0 12 6 12 13 0 6 2 10 5 17 5 12 9 28 10 45l-9 2c0-20-5-38-10-50-4-9-3-20-8-27Z" fill="#a84c20"/>
<path d="M41 54c-7 4-12 9-15 15l4 3c5-4 9-6 14-7Z" fill="#26100a"/><path d="M27 70v5" stroke="#26100a" stroke-width="1.6"/>
<circle class="glow" cx="27" cy="82" r="22" style="fill:url(#g-${name})"/><path class="lamp" d="M27 74l5 5v7l-5 5-5-5v-7Z"/></svg><p><b>${name}</b><span>Working</span></p></div>`).join('');
const people = [...folk.children], state = ['on', 'on', 'on'];
let order, timer;
const set = (i, s) => { state[i] = s; people[i].dataset.s = s; people[i].querySelector('span').textContent = says[s]; scene.light(i, s === 'on' ? 1 : s === 'last' ? .35 : 0); buttons(); };
const buttons = () => { const ended = state.every((s) => s === 'gone');
  $('[data-do=pause]').disabled = !state.includes('on'); $('[data-do=stop]').disabled = ended; $('[data-do=resume]').disabled = !state.some((s) => s === 'held' || s === 'gone'); $('[data-do=resume]').textContent = ended ? 'Start again' : 'Resume'; };
const tell = () => { if (!state.includes('last')) $('#news').textContent = names.map((n, i) => `${n}: ${says[state[i]]}`).join('. '); };
// Like the real thing: the order arrives, and an agent in the middle of a command finishes it first
const onReach = (i) => {
  if (order === 'pause' && state[i] === 'on') {
    if (i === 1) { set(1, 'last'); timer = setTimeout(() => { if (state[1] === 'last') { set(1, 'held'); tell(); } }, 1700); } else set(i, 'held');
  } else if (order === 'resume') set(i, 'on');
  else if (order === 'stop') set(i, 'gone');
  tell();
};
let scene;
try { scene = Scene(canvas, { onReach }); } catch (error) { console.error(error); canvas.classList.add('lost'); scene = { layout: () => [.2, .5, .8].map((x) => ({ x: x * canvas.clientWidth, y: canvas.clientHeight * .8, scale: 1 })), send() { names.forEach((_, i) => onReach(i)); }, light() {} }; }
const place = () => scene.layout().forEach(({ x, y, scale }, i) => { people[i].style.transform = `translate(${x}px,${y}px)`; people[i].querySelector('svg').style.transform = `scale(${scale})`; people[i].querySelector('svg').style.transformOrigin = '50% 74%'; });
// Small windows: shorten the agents' labels to the name, or hide them, rather than let them touch the buttons or each other
const text = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect(); };
const fit = () => {
  const taken = [...document.querySelectorAll('.speak p, .speak .btn, .words .btn')].filter((el) => el.offsetHeight).map((el) => el.matches('p') ? text(el) : el.getBoundingClientRect());
  const meet = (a, b) => a.left < b.right + 6 && b.left < a.right + 6 && a.top < b.bottom + 2 && b.top < a.bottom + 2;
  const clash = () => { const labels = people.flatMap((el, who) => [...el.querySelectorAll('b, span')].map((part) => ({ who, box: text(part) })).filter(({ box }) => box.width)); return labels.some(({ who, box }) => taken.some((b) => meet(box, b)) || labels.some((other) => other.who > who && meet(box, other.box))); };
  for (const room of ['', 'name', 'none']) { folk.dataset.room = room; if (room === 'none' || !clash()) break; }
};
const lay = () => { place(); fit(); };
addEventListener('resize', lay); document.fonts.ready.then(lay); lay(); buttons();
$('.speak').onclick = ({ target }) => { const what = target.dataset.do; if (!what) return; clearTimeout(timer); order = what; scene.send(); };
window.heroScene = scene;
}
