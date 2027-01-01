// The three pretend agents in the desert, and the pictures in the arches
{
const $ = (s) => document.querySelector(s), folk = $('#folk'), canvas = $('#scene');
const names = ['review-1', 'build-1', 'docs-1'], says = { on: 'Working', last: 'Finishing a command', held: 'Paused', gone: 'Stopped' };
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
addEventListener('resize', place); place(); buttons();
$('.speak').onclick = ({ target }) => { const what = target.dataset.do; if (!what) return; clearTimeout(timer); order = what; scene.send(); };

const frame = (id, sky, art) => `<svg viewBox="0 0 360 400" aria-hidden="true"><defs><clipPath id="c-${id}"><path d="M34 400V190C34 118 92 82 180 26 268 82 326 118 326 190V400Z"/></clipPath><linearGradient id="s-${id}" x1="0" y1="0" x2="0" y2="1">${sky.map((c, i) => `<stop offset="${i / (sky.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient></defs>
<path fill="#1b0d09" d="M0 400V0H360V400Z"/><path fill="none" stroke="#d9692a" stroke-width="1.5" d="M20 400V186C20 108 84 72 180 10 276 72 340 108 340 186V400"/><g clip-path="url(#c-${id})"><path fill="url(#s-${id})" d="M0 0H360V400H0Z"/>${art}</g></svg>`;
const man = (x, y, s, lamp = '#8dfff0') => `<g transform="translate(${x} ${y}) scale(${s})"><path fill="#1f0d08" d="M0-46c-5 0-7 4-7 8 0 5-9 20-11 40h36C16-18 7-33 7-38c0-4-2-8-7-8Z"/><circle cx="-17" cy="-12" r="9" fill="${lamp}" opacity=".3"/><circle cx="-17" cy="-12" r="3.4" fill="${lamp}"/></g>`;
const dunes = (a, b, c) => `<path fill="${a}" d="M0 292C70 250 130 262 196 290 250 262 310 258 360 280V400H0Z"/><path fill="${b}" d="M0 330c90-42 180-26 360 8v62H0Z"/><path fill="${c}" d="M0 330c60-28 110-30 158-22C120 330 70 360 0 372Z"/>`;
$('#arches').innerHTML = [
  ['Watch', 'See every step, message and question as it happens, from all your agents at once.', ['#45160b', '#c9541f', '#ffc27a'], `<circle cx="180" cy="214" r="74" fill="#ffe3b5"/><path d="M76 214c60-62 148-62 208 0-60 62-148 62-208 0Z" fill="none" stroke="#45160b" stroke-width="9"/><circle cx="180" cy="214" r="34" fill="#0f6e6e"/><circle cx="180" cy="214" r="15" fill="#1b0d09"/><circle cx="191" cy="203" r="6" fill="#fff3dc"/>${dunes('#b04b1d', '#7a3216', '#a2441b')}${man(112, 356, .8)}${man(180, 366, .95)}${man(252, 358, .8)}`],
  ['Steer', 'Send a message in the middle of a job, answer a question, or hand over a new task or role.', ['#08343b', '#12807c', '#f5c58c'], `${Array.from({ length: 26 }, (_, i) => `<circle cx="${40 + i * 67 % 290}" cy="${80 + i * 41 % 130}" r="${1 + i % 3 * .6}" fill="#fbe9cf"/>`).join('')}<path fill="#ffe3b5" d="M180 96l9 24 24 9-24 9-9 24-9-24-24-9 24-9Z"/>${dunes('#c8692f', '#8a3917', '#b85522')}<path d="M180 400c-30-34 60-44 20-70s-50-20-22-44" fill="none" stroke="#ffe3b5" stroke-width="3" stroke-dasharray="2 10" stroke-linecap="round"/>${man(176, 290, .5)}${man(206, 334, .78)}`],
  ['Stop', 'Hold an agent at its next safe point, or end it. Stop goes ahead of everything else.', ['#2c150d', '#7a3216', '#e27a35'], `<path fill="#3c180c" d="M84 340V214c0-44 40-66 96-104 56 38 96 60 96 104v126Z"/><path fill="#ffcf94" d="M112 340V226c0-30 28-46 68-76 40 30 68 46 68 76v114Z"/><path fill="#0f6e6e" d="M112 340V226c0-30 28-46 68-76v190ZM182 340V150c40 30 66 46 66 76v114Z"/><path d="M180 150v190" stroke="#08343b" stroke-width="4"/><g fill="none" stroke="#6fe3d6" stroke-width="1.5" opacity=".8">${[222, 262, 302].map((y) => [146, 214].map((x) => `<path d="M${x - 14} ${y - 14}h28v28h-28ZM${x} ${y - 20}l20 20-20 20-20-20Z"/>`).join('')).join('')}</g><path fill="#8a3917" d="M0 338c120-16 240-16 360 0v62H0Z"/>${man(180, 378, 1, '#4a2618')}`],
].map(([title, text, sky, art]) => `<div class="arch">${frame(title, sky, art)}<div><h3>${title}</h3><p>${text}</p></div></div>`).join('');
}
