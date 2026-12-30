// One sentence, many machines. Each machine receives the same event and renders it its own way.
{
const $ = s => document.querySelector(s), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const chars = s => [...s], latin = s => !/[^\u0000-\u024f]/.test(s);

// Quiet mechanical clicks, off until asked for
let audio = null;
const tick = (f = 1800, v = .05) => { if (!audio) return; const n = audio.createBufferSource(), b = audio.createBuffer(1, 500, audio.sampleRate), d = b.getChannelData(0); for (let i = 0; i < 500; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / 500) ** 6; const q = audio.createBiquadFilter(), g = audio.createGain(); q.type = 'bandpass'; q.frequency.value = f; g.gain.value = v * 6; n.buffer = b; n.connect(q).connect(g).connect(audio.destination); n.start(); };
$('#sound').onclick = e => { audio = audio ? (audio.close(), null) : new AudioContext(); e.target.textContent = audio ? 'Sound off' : 'Sound on'; e.target.setAttribute('aria-pressed', !!audio); tick(); };

// Departure board
const COLS = 14, ROWS = 2, ABC = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', board = $('#board'), cells = [];
for (let i = 0; i < COLS * ROWS; i++) { const c = el('i'), s = el('b', '', ' '); c.append(s); board.append(c); cells.push({c, s, now: ' ', want: ' '}); }
const wrap = (s, n, rows) => { const out = ['']; for (const w of s.split(' ')) { const l = out.at(-1); if (l && chars(l + ' ' + w).length > n && out.length < rows) out.push(w); else out[out.length - 1] = l ? l + ' ' + w : w; } while (out.length < rows) out.push(''); return out.map(l => chars(l).slice(0, n)); };
let flapping = 0;
const flap = () => { let busy = false; for (const x of cells) if (x.now != x.want) { busy = true; const a = ABC.indexOf(x.now), b = ABC.indexOf(x.want); x.now = still || b < 0 || a < 0 ? x.want : (b - a + ABC.length) % ABC.length > 5 ? ABC[(b - 3 + ABC.length) % ABC.length] : ABC[(a + 1) % ABC.length]; x.s.textContent = x.now; if (!still) x.c.animate([{transform: 'rotateX(-70deg)', filter: 'brightness(.6)'}, {transform: 'none', filter: 'none'}], 65); } if (busy) tick(1400, .03); flapping = busy ? setTimeout(flap, 62) : 0; };
const toBoard = m => { const t = m.toUpperCase(), g = latin(m) ? wrap(t, COLS, ROWS).flatMap(l => Array.from({length: COLS}, (_, i) => l[i] || ' ')) : null;
  board.classList.toggle('whole', !g); board.dataset.text = m; if (g) { cells.forEach((x, i) => x.want = g[i]); if (!flapping) flap(); } };

// Bus sign: the words are rasterised, so any script works
const cv = $('#dots'), cx = cv.getContext('2d'), DW = 116, DH = 24, dots = Array.from({length: DW * DH}, () => ({v: 0, to: 0, at: 0})), pad = Object.assign(document.createElement('canvas'), {width: DW, height: DH}), px = pad.getContext('2d', {willReadFrequently: true}); let dotRaf = 0;
const drawDots = t => { dotRaf = 0; let busy = false; const k = cv.width / DW; cx.fillStyle = '#17150f'; cx.fillRect(0, 0, cv.width, cv.height); dots.forEach((d, i) => { if (d.v != d.to) { busy = true; if (t > d.at) d.v = still ? d.to : d.v + Math.sign(d.to - d.v) * Math.min(.25, Math.abs(d.to - d.v)); } const x = (i % DW + .5) * k, y = ((i / DW | 0) + .5) * k; cx.fillStyle = d.v > .5 ? '#ffd21f' : '#35322a'; cx.beginPath(); cx.ellipse(x, y, k * .42 * Math.max(.12, Math.abs(d.v * 2 - 1)), k * .42, .7, 0, 7); cx.fill(); }); if (busy) dotRaf = requestAnimationFrame(drawDots); };
const toDots = m => { px.fillStyle = '#000'; px.fillRect(0, 0, DW, DH); px.fillStyle = '#fff'; px.textAlign = 'center'; px.textBaseline = 'middle'; if (latin(m)) m = m.toUpperCase(); let s = 19; do px.font = `600 ${s}px Rubik, Arial, sans-serif`; while (px.measureText(m).width > DW - 4 && --s > 7); px.fillText(m, DW / 2, DH / 2 + 1, DW - 3); const d = px.getImageData(0, 0, DW, DH).data, now = performance.now(); dots.forEach((o, i) => { const to = d[i * 4] > 105 ? 1 : 0; if (to != o.to) { o.to = to; o.at = now + (i % DW) * 2 + Math.random() * 90; } }); if (!dotRaf) dotRaf = requestAnimationFrame(drawDots); };
new ResizeObserver(() => { cv.width = Math.round(cv.clientWidth * Math.min(devicePixelRatio || 1, 2)); cv.height = cv.width * DH / DW; if (!dotRaf) dotRaf = requestAnimationFrame(drawDots); }).observe(cv);

// Receipt printer: prints finished messages, and catches up after it is plugged back in
const roll = $('#roll'); let plugged = true, missed = [], printed = 0, last = '';
const print = (m, late) => { const r = el('div', 'slip' + (late ? ' late' : '')); r.append(el('small', '', `No. ${String(++printed).padStart(3, '0')}${late ? ', late' : ''}`), el('p', '', m)); roll.prepend(r); while (roll.children.length > 6) roll.lastChild.remove(); if (!still) { const h = r.offsetHeight; roll.animate([{transform: `translateY(${-h}px)`}, {transform: 'none'}], {duration: 520, easing: 'steps(9)'}); for (let i = 0; i < 8; i++) setTimeout(tick, i * 60, 900, .05); } };
const toPrinter = m => { if (!m || m == last) return; last = m; if (plugged) print(m); else { missed.push(m); $('#plug').textContent = `Plug in (${missed.length} missed)`; } };
$('#plug').onclick = e => { plugged = !plugged; $('.printer').classList.toggle('off', !plugged); e.target.textContent = plugged ? 'Unplug' : 'Plug in'; if (plugged) missed.splice(0).forEach((m, i) => setTimeout(print, i * 620, m, true)); };

// Phone, label maker, signal lamp
const toPhone = m => { $('#ping').textContent = m; };
const buzz = () => { if (!still) $('#handset').animate([0, -5, 5, -4, 4, -2, 0].map(x => ({transform: `translateX(${x}px) rotate(${x / 5}deg)`})), 380); };
const toLabel = m => { const t = $('#tape'), room = t.parentNode.clientWidth; t.replaceChildren(...(latin(m) ? chars(m.toUpperCase()).map(c => el('span', '', c)) : [el('span', '', m)])); t.style.fontSize = Math.max(10, Math.min(34, room * 1.2 / Math.max(8, chars(m).length))) + 'px'; };
const MORSE = Object.fromEntries('A.- B-... C-.-. D-.. E. F..-. G--. H.... I.. J.--- K-.- L.-.. M-- N-. O--- P.--. Q--.- R.-. S... T- U..- V...- W.-- X-..- Y-.-- Z--.. 0----- 1.---- 2..--- 3...-- 4....- 5..... 6-.... 7--... 8---.. 9----.'.split(' ').map(x => [x[0], x.slice(1)]));
let lampRun = 0; const lamp = $('#lamp'), wait = ms => new Promise(r => setTimeout(r, ms));
const toLamp = async m => { const id = ++lampRun, seq = chars(m.toUpperCase()).filter(c => c != ' ').map(c => [c, MORSE[c] || '.-']); if (still) { lamp.classList.toggle('on', !!m); return; }
  for (const [c, code] of seq) { $('#code').textContent = code.replace(/\./g, '•').replace(/-/g, '–'); for (const x of code) { if (id != lampRun) return; lamp.classList.add('on'); await wait(x == '.' ? 80 : 210); lamp.classList.remove('on'); await wait(70); } await wait(150); if (id != lampRun) return; } $('#code').textContent = ''; };

// The channel. BroadcastChannel carries it to other windows of this page for real.
const field = $('#say'), radio = 'BroadcastChannel' in window ? new BroadcastChannel('ayno-wall') : null; let idle = 0;
const receive = m => { toBoard(m); toDots(m); toPhone(m); toLabel(m); clearTimeout(idle); idle = setTimeout(() => { toPrinter(m.trim()); if (m.trim()) { buzz(); toLamp(m); flipMark(); } }, 750); };
const PAIRS = [['#2447ff', '#ff4b2e'], ['#ff4b2e', '#141414'], ['#141414', '#2447ff']]; let pair = 0;
const flipMark = () => { const m = $('.mark'); pair = (pair + 1) % PAIRS.length; m.querySelector('.t').style.fill = PAIRS[pair][0]; m.querySelector('.b').style.fill = PAIRS[pair][1]; if (!still) m.animate([{transform: 'perspective(200px) rotateX(-80deg)'}, {transform: 'none'}], {duration: 260, easing: 'ease-out'}); };
const say = m => { receive(m); radio?.postMessage(m); };
let auto = true; const stop = () => auto = false;
field.addEventListener('input', () => { stop(); say(field.value); tick(2400, .03); });
field.addEventListener('focus', () => { if (auto) { stop(); field.select(); } });
if (radio) radio.onmessage = e => { if (typeof e.data != 'string') return; stop(); field.value = chars(e.data).slice(0, 28).join(''); receive(field.value); };
$('#other').onclick = () => { stop(); open('index.html#second', 'ayno-second', 'width=560,height=820'); };
$('#line').onsubmit = e => { e.preventDefault(); clearTimeout(idle); toPrinter(field.value.trim()); buzz(); toLamp(field.value); };
document.fonts.ready.then(async () => { const first = field.value; if (location.hash == '#second') { auto = false; field.value = ''; receive(''); return; } if (still) { receive(first); return; }
  field.value = ''; receive(''); for (let i = 1; i <= first.length && auto; i++) { await wait(75); if (!auto) break; field.value = first.slice(0, i); receive(field.value); } });
}
