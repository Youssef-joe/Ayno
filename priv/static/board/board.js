// Draws the board. Text from agents and people only ever goes in as text, never as HTML.
import { Desert } from './desert.js';
import { Link, endOf, guestOf, newId } from './link.js';
import { COLUMNS, Session, actionsFor, answerFor, columnOf, commandText, drop, entryText, isOpen, stateText } from './state.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const { data, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (data) Object.assign(node.dataset, data);
  node.append(...children.filter((c) => c != null));
  return node;
};
const setText = (node, text = '') => { if (node.textContent !== text) node.textContent = text; };
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const LABEL = { assign_task: 'New task', set_role: 'Change role', pause: 'Pause', resume: 'Resume', stop: 'Stop' };
const STATUS = { idle: 'Ready', working: 'Working', waiting: 'Needs an answer', paused: 'Paused', done: 'Finished', failed: 'Task failed', stopped: 'Stopped' };
const PROBLEM = {
  not_allowed: "You don't have permission to do that", agent_ended: 'That agent has ended', not_found: 'That agent is no longer here',
  too_large: 'That is too long to send', unavailable: "It isn't clear whether that was sent. Check the agent's history before sending it again",
};
const SHOWN_ENDED = 20, SHOWN_ENTRIES = 200, SLIP_MS = 7_000;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

let me = null; // { app, token }
let sessionId = null, session = new Session(), link = null, ready = false;
const cards = new Map(); // agent id -> its card and parts
const picked = new Set();
let open = null, tab = 'log', shown = SHOWN_ENTRIES, allEnded = false, dragged = null;
let view = 'cards', chosen = null; // the desert shows one agent's card at a time

// People

const colour = (id) => `c${[...id].reduce((sum, c) => (sum * 31 + c.codePointAt(0)) % 997, 7) % 6}`;
const face = (id) => el('i', { className: colour(id), textContent: (id[0] ?? '?').toUpperCase(), ariaHidden: 'true' });
const nameOf = (by) => (by.kind === 'person' ? (by.id === session.you.id ? 'You' : by.id) : by.kind === 'connector' ? by.name : 'Ayno');

// Commands

function say(text) {
  setText($('toast'), text);
  clearTimeout(say.timer);
  say.timer = setTimeout(() => setText($('toast')), 6_000);
}

/** Sends a command and says so if it didn't get through. The card shows the rest. */
async function send(ids, type, data = {}) {
  const { ok, error, message } = await link.command({ id: newId(), type, data, target: { agents: ids }, expires_in: 300 });
  if (!ok) say(PROBLEM[error] ?? message ?? 'That did not work');
  return !!ok;
}

const names = (ids) => (ids.length === 1 ? session.agents.get(ids[0]).name : `${ids.length} agents`);

async function act(type, ids) {
  if (!ids.length) return;
  if (type === 'stop') {
    const yes = await ask({ title: `Stop ${names(ids)}?`, text: 'This ends the agent and what it is running now. It can\'t be started again.', yes: 'Stop', danger: true });
    if (!yes) return;
    send(ids, 'stop');
  } else if (type === 'assign_task') {
    const got = await ask({ title: `New task for ${names(ids)}`, fields: [{ id: 'task', label: 'Task', long: true }], yes: 'Give the task' });
    if (got) send(ids, type, { task: got.task });
  } else if (type === 'set_role') {
    const got = await ask({ title: `New role for ${names(ids)}`, fields: [{ id: 'role', label: 'Role', max: 64 }, { id: 'instructions', label: 'What it means (optional)', long: true, optional: true }], yes: 'Change the role' });
    if (got) send(ids, type, { role: got.role, ...(got.instructions && { instructions: got.instructions }) });
  } else send(ids, type);
}

function ask({ title, text = '', fields = [], yes, danger }) {
  const box = $('dialog'), back = document.activeElement;
  setText($('dialog-title'), title);
  setText($('dialog-text'), text);
  $('dialog-fields').replaceChildren(...fields.map(({ id, label, long, optional, max }) =>
    el('label', {}, label, el(long ? 'textarea' : 'input', { name: id, required: !optional, maxLength: max ?? 8_000, ...(long && { rows: 3 }) }))));
  setText($('dialog-yes'), yes);
  $('dialog-yes').className = danger ? 'stop' : '';
  box.showModal();
  if (danger) $('dialog-no').focus();
  // Acts on the click itself. The browser's own 'close' event comes late, and not at all in a hidden tab
  return new Promise((resolve) => {
    const finish = (values) => {
      if (box.open) box.close();
      if (back?.isConnected) back.focus();
      resolve(values);
    };
    $('dialog-no').onclick = () => finish(null);
    box.oncancel = (e) => { e.preventDefault(); finish(null); };
    box.firstElementChild.onsubmit = (e) => {
      e.preventDefault();
      const values = Object.fromEntries([...box.querySelectorAll('[name]')].map((f) => [f.name, f.value.trim()]));
      if (fields.every((f) => f.optional || values[f.id])) finish(values);
    };
  });
}

// Cards

function makeCard(id) {
  const part = {
    name: el('button', { className: 'name', type: 'button' }), role: el('small'), label: document.createTextNode(''),
    pick: el('input', { type: 'checkbox' }), more: el('button', { className: 'more', type: 'button', textContent: '⋯' }),
    sign: el('p', { className: 'sign' }), task: el('p', { className: 'task' }), last: el('p', { className: 'last' }),
    prompt: el('pre', { tabIndex: 0 }), choices: el('div', { className: 'choices' }), slips: el('div', { className: 'slips' }),
    text: el('textarea', { rows: 1, maxLength: 8_000 }), send: el('button', { textContent: 'Send' }),
  };
  part.name.append(part.label, part.role);
  part.pickBox = el('label', {}, part.pick);
  part.head = el('header', { className: 'head', draggable: true }, part.name, part.pickBox, part.more);
  part.ask = el('div', { className: 'ask' }, part.prompt, part.choices);
  part.form = el('form', { className: 'say' }, part.text, part.send);
  part.card = el('article', { className: 'card', data: { id } }, part.head, part.sign, part.task, part.last, part.ask, part.slips, part.form);
  part.more.ariaHasPopup = 'menu';

  part.name.onclick = () => openPanel(id);
  part.pick.onchange = () => { part.pick.checked ? picked.add(id) : picked.delete(id); draw(); };
  part.more.onclick = () => openMenu(id, part.more);
  part.text.oninput = () => { part.text.rows = Math.min(5, part.text.value.split('\n').length); };
  part.text.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); part.form.requestSubmit(); } };
  part.form.onsubmit = async (e) => {
    e.preventDefault();
    const text = part.text.value.trim();
    if (!text || part.busy) return;
    part.busy = true;
    // With a question open, the box answers it
    const agent = session.agents.get(id), question = part.text.dataset.question;
    if (question && agent.question?.request_id !== question) { part.busy = false; return say('That question is no longer open. Send again to write to the agent.'); }
    const sent = await (question ? send([id], 'answer', { request_id: question, text }) : send([id], 'instruct', { text }));
    part.busy = false;
    if (sent && part.text.value.trim() === text) { part.text.value = ''; part.text.rows = 1; } // kept if it failed
  };
  part.head.ondragstart = (e) => {
    dragged = id;
    e.dataTransfer.setData('text/plain', session.agents.get(id).name);
    e.dataTransfer.setDragImage(part.card, 20, 20);
  };
  part.head.ondragend = () => { dragged = null; for (const c of columns.values()) c.box.classList.remove('over', 'no'); };
  cards.set(id, part);
  return part;
}

function signOf(agent) {
  const status = agent.ended && agent.status === 'failed' ? 'Ended unexpectedly' : STATUS[agent.status] ?? agent.status;
  return agent.online || agent.ended ? status : `Offline. Last known: ${status.toLowerCase()}`;
}

function drawCard(agent) {
  const part = cards.get(agent.id) ?? makeCard(agent.id);
  const can = session.canCommand && !agent.ended;
  setText(part.role, agent.role);
  if (part.label.data !== agent.name) part.label.data = agent.name;
  part.name.title = 'Open history';
  part.pick.ariaLabel = `Select ${agent.name}`;
  part.more.ariaLabel = `What ${agent.name} can do`;
  part.pickBox.hidden = part.more.hidden = !can;
  part.head.draggable = can;
  part.pick.checked = picked.has(agent.id);
  part.card.classList.toggle('picked', picked.has(agent.id));

  const away = !agent.online && !agent.ended, sign = signOf(agent);
  if (part.sign.textContent !== sign) {
    const first = !part.sign.textContent || !part.card.isConnected;
    setText(part.sign, sign);
    if (!first) { part.sign.classList.remove('turn'); void part.sign.offsetWidth; part.sign.classList.add('turn'); }
  }
  part.card.classList.toggle('gone', away);
  setText(part.task, agent.task);
  part.task.hidden = !agent.task;
  setText(part.last, agent.last ? entryText(agent.last) : '');
  part.last.hidden = !agent.last;
  part.last.classList.toggle('bad', agent.last?.type === 'failed');

  drawQuestion(agent, part, can);
  drawSlips(agent, part);
  part.form.hidden = !can || !(part.text.dataset.question || agent.can.includes('instruct'));
  return part;
}

function drawQuestion(agent, part, can) {
  const question = agent.ended ? null : agent.question;
  part.ask.hidden = !question;
  // Only a free question takes a typed answer. A permission is a clear yes or no
  const typed = question?.kind === 'question' && !answerFor(session, agent) ? question.request_id : '';
  if ((part.text.dataset.question ?? '') !== typed) part.text.dataset.question = typed;
  part.text.placeholder = typed ? 'Or type an answer' : 'Message';
  part.text.ariaLabel = typed ? `Answer to ${agent.name}` : `Message to ${agent.name}`;
  if (!question) { part.asked = null; return; }

  const sent = answerFor(session, agent);
  const key = [question.request_id, !!sent, can].join();
  if (part.asked === key) return;
  part.asked = key;
  setText(part.prompt, question.prompt);
  const options = question.kind === 'permission' ? [['allow', 'Allow once'], ['deny', 'Refuse']] : (question.choices ?? []).map((c) => [c, c]);
  part.choices.replaceChildren(...(can ? options : []).map(([choice, label]) => {
    const unseen = choice === 'allow' && question.kind === 'permission' && question.truncated;
    const button = el('button', { type: 'button', textContent: label, className: choice === 'deny' ? 'alt' : '', disabled: !!sent || unseen });
    button.onclick = async () => {
      for (const b of part.choices.children) b.disabled = true;
      if (!await send([agent.id], 'answer', { request_id: question.request_id, choice })) { part.asked = null; draw(); }
    };
    return button;
  }));
  if (question.kind === 'permission' && question.truncated) part.choices.append(el('small', { textContent: 'Too long to show in full, so it can only be refused here.' }));
}

/** Commands on their way, and for a moment the last one that ended. */
function drawSlips(agent, part) {
  const now = Date.now();
  let ended = 0;
  const list = session.commandsFor(agent.id).slice(0, 30).filter((c) => {
    const state = c.states.get(agent.id);
    if (isOpen(state.state)) return true;
    if (ended++) return false;
    const age = now - Date.parse(state.at);
    if (age < SLIP_MS && !drawSlips.timer) drawSlips.timer = setTimeout(() => { drawSlips.timer = null; draw(); }, Math.max(200, SLIP_MS - age));
    return age < SLIP_MS;
  }).slice(0, 4);
  const key = list.map((c) => c.id + c.states.get(agent.id).state).join();
  if (part.slipKey === key) return;
  part.slipKey = key;
  part.slips.replaceChildren(...list.map((c) => {
    const state = c.states.get(agent.id), done = state.state === 'applied';
    return el('div', { className: `slip ${isOpen(state.state) ? '' : done ? 'done' : 'failed'}` }, face(c.by.id ?? '?'),
      el('div', {}, el('span', { textContent: commandText(c) }), el('small', { textContent: `${nameOf(c.by)}: ${stateText(c.type, state)}` })));
  }));
}

// Columns

const columns = new Map(COLUMNS.map(({ id, title }) => {
  const count = el('span'), list = el('div', { className: 'cards' }), none = el('p', { className: 'none', textContent: 'Nobody' });
  const more = el('button', { type: 'button', className: 'plain', hidden: true });
  more.onclick = () => { allEnded = !allEnded; draw(); };
  const box = el('section', { className: 'col', ariaLabel: title, data: { id } }, el('h2', {}, title, count), list, none, more);
  const wanted = () => (picked.has(dragged) ? [...picked] : [dragged]).map((a) => session.agents.get(a));
  box.ondragover = (e) => {
    if (!dragged) return;
    const plans = wanted().map((a) => drop(a, id));
    const ok = plans.some((p) => p.type);
    if (ok || plans.some((p) => p.why)) e.preventDefault(); // so a refusal can be explained
    box.classList.toggle('over', ok);
    box.classList.toggle('no', !ok && plans.some((p) => p.why));
  };
  box.ondragleave = (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('over', 'no'); };
  box.ondrop = (e) => {
    e.preventDefault();
    box.classList.remove('over', 'no');
    if (!dragged) return;
    const agents = wanted(), plans = agents.map((a) => drop(a, id));
    const type = plans.find((p) => p.type)?.type;
    if (type) act(type, agents.filter((a, i) => plans[i].type === type).map((a) => a.id));
    else if (plans.some((p) => p.why)) say(plans.find((p) => p.why).why);
  };
  $('board').append(box);
  return [id, { box, count, list, none, more }];
}));

function drawBoard() {
  const active = document.activeElement, before = new Map();
  if (!calm.matches) for (const [id, { card }] of cards) if (card.isConnected) before.set(id, card.getBoundingClientRect());
  const lists = Object.fromEntries(COLUMNS.map((c) => [c.id, []]));
  for (const agent of session.agents.values()) if (agent.name) lists[columnOf(agent)].push(agent);
  lists.ended.reverse();
  const moved = [];
  for (const [id, { box, count, list, none, more }] of columns) {
    const all = lists[id], some = id === 'ended' && !allEnded ? all.slice(0, SHOWN_ENDED) : all;
    setText(count, String(all.length));
    none.hidden = all.length > 0;
    box.classList.toggle('void', !all.length);
    more.hidden = id !== 'ended' || all.length <= SHOWN_ENDED;
    setText(more, allEnded ? 'Show fewer' : `Show all ${all.length}`);
    const nodes = some.map((agent) => drawCard(agent).card);
    // Touch the page only where something changed, so typing and focus are left alone
    nodes.forEach((node, i) => {
      if (list.children[i] === node) return;
      if (before.has(node.dataset.id) && node.parentNode !== list) moved.push(node);
      list.insertBefore(node, list.children[i] ?? null);
    });
    while (list.children.length > nodes.length) list.lastChild.remove();
  }
  if (active?.isConnected && document.activeElement !== active) active.focus({ preventScroll: true });
  for (const node of moved) {
    const from = before.get(node.dataset.id), to = node.getBoundingClientRect();
    node.animate([{ transform: `translate(${from.x - to.x}px,${from.y - to.y}px)` }, { transform: 'none' }], { duration: 350, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

// The desert: the same agents, walking. It shows and sends nothing the cards don't

const desert = new Desert($('desert'), { choose: (id) => choose(id === chosen ? null : id) });

function choose(id) {
  const before = chosen;
  chosen = id;
  draw.now();
  if (id) cards.get(id).name.focus({ preventScroll: true });
  else if (before) desert.focus(before);
}
$('chosen-close').onclick = () => choose(null);

function tagOf(agent) {
  // A command on its way comes first, so everyone sees who sent what
  const waiting = session.commandsFor(agent.id).find((c) => isOpen(c.states.get(agent.id).state)), sign = signOf(agent);
  const note = waiting ? `${nameOf(waiting.by)}: ${commandText(waiting)}`
    : agent.question && !agent.ended ? agent.question.prompt.split('\n')[0]
    : agent.online && agent.status === 'working' && agent.last ? entryText(agent.last) : '';
  return { id: agent.id, name: agent.name, state: columnOf(agent), online: agent.online, beat: agent.last?.seq ?? 0, sign, note, sent: !!waiting };
}

function drawDesert() {
  const all = [...session.agents.values()].filter((a) => a.name);
  desert.set(all.map(tagOf), chosen);
  const ended = all.filter((a) => a.ended).length;
  $('ended').hidden = !ended;
  setText($('ended'), `${ended} ended`);
  const agent = session.agents.get(chosen), host = $('chosen-card');
  $('chosen').hidden = !agent;
  if (!agent) { desert.covered = 0; $('desert').style.translate = ''; return; }
  $('chosen').dataset.id = columnOf(agent);
  const active = document.activeElement, { card } = drawCard(agent);
  if (host.firstChild !== card) host.replaceChildren(card);
  // Keep everyone in sight: beside the card, or above it on a phone
  const narrow = innerWidth <= 700, box = $('chosen');
  desert.covered = narrow ? 0 : box.offsetWidth;
  $('desert').style.translate = narrow ? `0 ${-Math.max(0, box.offsetHeight - $('world').offsetHeight * .05)}px` : '';
  if (active?.isConnected && card.contains(active) && document.activeElement !== active) active.focus({ preventScroll: true });
}
$('ended').onclick = () => show('cards');

function show(wanted) {
  view = wanted === 'desert' ? 'desert' : 'cards';
  localStorage.setItem('ayno-view', view);
  for (const name of ['desert', 'cards']) $(`view-${name}`).ariaPressed = String(view === name);
  draw();
}
for (const name of ['desert', 'cards']) $(`view-${name}`).onclick = () => show(name);

// Menu

function openMenu(id, button) {
  const menu = $('menu'), actions = actionsFor(session.agents.get(id));
  menu.replaceChildren(...actions.map((type) => {
    const item = el('button', { type: 'button', role: 'menuitem', textContent: LABEL[type], className: type === 'stop' ? 'stop' : '' });
    item.onclick = () => { closeMenu(); act(type, [id]); };
    return item;
  }));
  menu.hidden = false;
  menu.button = button;
  const at = button.getBoundingClientRect(), size = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(at.right - size.width, innerWidth - size.width - 8))}px`;
  menu.style.top = `${at.bottom + size.height > innerHeight ? Math.max(8, at.top - size.height) : at.bottom}px`;
  menu.firstChild?.focus();
}
function closeMenu() {
  if ($('menu').hidden) return;
  $('menu').hidden = true;
  $('menu').button?.focus();
}
$('menu').onkeydown = (e) => {
  const items = [...$('menu').children], at = items.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
  if (to !== undefined) { e.preventDefault(); items.at(to % items.length).focus(); }
  if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
};
document.addEventListener('pointerdown', (e) => { if (!$('menu').hidden && !$('menu').contains(e.target) && !$('menu').button.contains(e.target)) closeMenu(); });
document.addEventListener('scroll', () => closeMenu(), true);

// Several at once

function drawPicked() {
  for (const id of picked) if (session.agents.get(id)?.ended !== false) picked.delete(id);
  const box = $('picked'), agents = [...picked].map((id) => session.agents.get(id));
  box.hidden = !picked.size || !session.canCommand;
  if (box.hidden) return;
  setText($('picked-count'), `${picked.size} selected`);
  const types = [...new Set(agents.flatMap(actionsFor))].sort((a, b) => Object.keys(LABEL).indexOf(a) - Object.keys(LABEL).indexOf(b));
  if (box.dataset.types === types.join()) return;
  box.dataset.types = types.join();
  $('picked-actions').replaceChildren(...types.map((type) => {
    const button = el('button', { type: 'button', textContent: LABEL[type], className: type === 'stop' ? 'stop' : '' });
    button.onclick = () => act(type, [...picked].filter((id) => actionsFor(session.agents.get(id)).includes(type)));
    return button;
  }));
}
$('picked-none').onclick = () => { picked.clear(); draw(); };
$('picked-say').onsubmit = async (e) => {
  e.preventDefault();
  const box = $('picked-text'), text = box.value.trim();
  if (text && await send([...picked], 'instruct', { text }) && box.value.trim() === text) box.value = '';
};

// Side panel

function openPanel(id) {
  open = id; shown = SHOWN_ENTRIES;
  $('panel-list').replaceChildren();
  draw.now();
  $('panel-list').scrollTop = 0;
  $('panel-name').focus();
}
function closePanel() { const card = cards.get(open); open = null; draw(); card?.name.focus(); }
function drawPanel() {
  const agent = session.agents.get(open);
  $('panel').hidden = !agent;
  if (!agent) return;
  setText($('panel-name'), agent.name);
  const facts = [['Status', cards.get(open)?.sign.textContent], ['Role', agent.role], ['Instructions', agent.instructions], ['Task', agent.task], ['Last heard from', agent.last_seen && clock(agent.last_seen)]].filter(([, v]) => v);
  const key = JSON.stringify(facts);
  if ($('panel-facts').dataset.key !== key) {
    $('panel-facts').dataset.key = key;
    $('panel-facts').replaceChildren(...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
  }
  for (const id of ['log', 'commands']) { const on = tab === id; $(`tab-${id}`).ariaSelected = String(on); $(`tab-${id}`).tabIndex = on ? 0 : -1; }
  $('panel-list').setAttribute('aria-labelledby', `tab-${tab}`);

  // Newest first
  const rows = (tab === 'log' ? agent.log.filter((e) => e.command || entryText(e)).reverse() : session.commandsFor(open).map((command) => ({ seq: command.id, at: command.at, type: 'command', command })));
  const list = $('panel-list'), old = new Map([...list.children].map((n) => [n.dataset.key, n])), height = list.scrollHeight, top = list.scrollTop;
  const nodes = rows.slice(0, shown).map((entry) => {
    const state = entry.command?.states.get(open), rowKey = `${tab} ${entry.seq} ${state?.state ?? ''}`;
    return old.get(rowKey) ?? el('div', { className: `entry ${entry.type}`, data: { key: rowKey } }, el('time', { textContent: clock(entry.at), dateTime: entry.at }),
      el('div', {}, entry.command ? commandText(entry.command) : entryText(entry), state && el('small', { textContent: `${nameOf(entry.command.by)}: ${stateText(entry.command.type, state)}, ${clock(state.at)}` })));
  });
  if (rows.length > shown) {
    const more = el('button', { type: 'button', className: 'plain', textContent: 'Show earlier' });
    more.onclick = () => { shown += SHOWN_ENTRIES; draw(); };
    nodes.push(more);
  }
  if (!nodes.length) nodes.push(el('p', { className: 'quiet', textContent: 'Nothing yet' }));
  if (nodes.length !== list.children.length || nodes.some((n, i) => n !== list.children[i])) {
    list.replaceChildren(...nodes);
    if (top > 0) list.scrollTop = top + list.scrollHeight - height; // new lines don't push away what you are reading
  }
}
$('panel-close').onclick = closePanel;
for (const id of ['log', 'commands']) {
  $(`tab-${id}`).onclick = () => { tab = id; shown = SHOWN_ENTRIES; draw(); };
  $(`tab-${id}`).onkeydown = (e) => { if (/^Arrow(Left|Right)$/.test(e.key)) { const other = $(`tab-${id === 'log' ? 'commands' : 'log'}`); other.click(); other.focus(); } };
}
document.addEventListener('keydown', (e) => { if (e.key !== 'Escape' || $('dialog').open || $('sharing').open) return; if (open) closePanel(); else if (view === 'desert' && chosen) choose(null); });

// The whole page

let planned = false;
function draw() {
  if (planned) return;
  planned = true;
  // Hidden tabs get no frames, but their title should still say who is waiting
  document.hidden ? setTimeout(draw.now, 200) : requestAnimationFrame(draw.now);
}
draw.now = () => {
  planned = false;
  const any = [...session.agents.values()].some((a) => a.name);
  const walking = view === 'desert';
  $('board').hidden = !ready || !any || walking;
  $('world').hidden = !ready || !any || !walking;
  $('view').hidden = !ready || !any;
  desert.run(!$('world').hidden);
  if (ready) { walking ? drawDesert() : drawBoard(); drawPicked(); drawPanel(); drawPeople(); drawEmpty(any); }
  const asking = [...session.agents.values()].filter((a) => columnOf(a) === 'asking');
  document.title = `${asking.length ? `(${asking.length}) ` : ''}Ayno board`;
  setText($('news'), asking.length ? `${asking.map((a) => a.name).join(', ')} ${asking.length > 1 ? 'need' : 'needs'} an answer` : '');
};

function drawPeople() {
  const key = [...session.people, session.guests].join('\n');
  if ($('people').dataset.key === key) return;
  $('people').dataset.key = key;
  $('people').replaceChildren(...session.people.map((id) => el('li', { className: 'who', title: id }, face(id), el('span', { textContent: id === session.you.id ? `${id} (you)` : id }))),
    ...(session.guests ? [el('li', { className: 'guests', textContent: `+ ${session.guests} by link`, title: 'Watching with a watch-only link' })] : []));
}

function drawEmpty(any) {
  $('empty').hidden = any;
  if (any) return;
  setText($('empty-title'), 'No agents here yet');
  setText($('empty-text'), 'Start a connector where your agents should work. Put this in agents.json, then run it with a connector key. They show up here by themselves.');
  if (session.you.guest) setText($('empty-text'), 'They show up here by themselves.');
  $('empty-code').hidden = !!session.you.guest;
  setText($('empty-code'), JSON.stringify({ url: location.origin, app: me.app, session: sessionId, agents: [{ name: 'review-1', role: 'reviewer', task: 'Review the login page.', cwd: '/path/to/its/own/folder' }] }, null, 2));
  $('empty-action').hidden = true;
}

function status(text, off = false) { setText($('line'), text); $('line').classList.toggle('off', off); }

// Signing in and choosing a session

function keep(token) { me.token = token; sessionStorage.setItem('ayno', JSON.stringify(me)); }

async function http(method, path, body) {
  try {
    const response = await fetch(`/apps/${encodeURIComponent(me.app)}/agents${path}`, { method, headers: { authorization: `Bearer ${me.token}`, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    if (response.ok) return { ok: response.status === 204 ? true : await response.json() };
    return { error: { 401: 'token', 403: 'not_allowed' }[response.status] ?? 'unavailable' };
  } catch { return { error: 'unavailable' }; }
}

function signOut(title = 'Open your board', text = 'Use the link someone sent you, or paste your app and token here.') {
  link?.close();
  $('sign-in').hidden = !!me && !!guestOf(me.token); // a guest has nothing to fill in
  link = null; me = null; ready = false; open = chosen = null;
  sessionStorage.removeItem('ayno');
  desert.run(false);
  for (const id of ['board', 'world', 'view', 'empty', 'picker', 'new-session', 'share', 'sign-out', 'panel', 'picked']) $(id).hidden = true;
  for (const id of ['dialog', 'sharing']) if ($(id).open) $(id).close();
  $('people').replaceChildren(); delete $('people').dataset.key;
  status('');
  setText($('door-title'), title); setText($('door-text'), text);
  $('door').hidden = false;
}

async function enter(wanted) {
  $('door').hidden = true;
  const only = guestOf(me.token);
  $('sign-out').hidden = !!only;
  if (only) { $('picker').hidden = true; return join(only); }
  status('Connecting');
  const { ok, error } = await http('GET', '/sessions');
  if (!me) return;
  if (error === 'unavailable') { status("Can't reach Ayno, trying again", true); return setTimeout(() => me && enter(wanted), 3_000); }
  if (error) return error === 'not_allowed' ? signOut('You have no role here', 'Ask an owner of this workspace to add you.') : signOut('That sign-in has ended', 'Ask for a new link. Each one works for an hour until you open it.');
  const select = $('session');
  select.replaceChildren(...ok.sessions.map((s) => el('option', { value: s.id, textContent: s.name })));
  $('picker').hidden = !ok.sessions.length;
  $('new-session').hidden = false;
  if (!ok.sessions.length) {
    status('');
    setText($('empty-title'), 'Start your first session');
    setText($('empty-text'), 'A session is one piece of work: its agents, the people watching and everything that happens.');
    $('empty-code').hidden = true;
    setText($('empty-action'), 'New session');
    $('empty-action').hidden = $('empty').hidden = false;
    return;
  }
  join(ok.sessions.some((s) => s.id === wanted) ? wanted : ok.sessions[0].id);
}

function join(id) {
  link?.close();
  sessionId = id;
  $('session').value = id;
  sessionStorage.setItem('ayno-session', id);
  const mine = (session = new Session());
  ready = false; open = chosen = null; picked.clear(); cards.clear(); desert.clear(); allEnded = false;
  for (const { list } of columns.values()) list.replaceChildren();
  $('empty').hidden = $('board').hidden = $('world').hidden = $('panel').hidden = $('picked').hidden = true;
  status('Connecting');
  link = new Link({
    app: me.app, session: id, token: me.token, head: () => mine.head,
    handlers: {
      page: (page) => mine.page(page),
      entry: (entry) => { const fits = mine.entry(entry); if (ready) draw(); return fits; },
      people: (people, guests) => { mine.people = people; mine.guests = guests; draw(); },
      up: () => {
        ready = true;
        $('new-session').hidden = !mine.canCommand;
        $('share').hidden = mine.you.role !== 'owner';
        status(mine.canCommand ? '' : mine.you.guest ? `Watching until ${until(mine.you.until)}` : 'You can watch, not command');
        draw();
      },
      full: () => status('Too many people are watching, trying again', true),
      down: () => status('Connection lost, trying again. The agents carry on.', true),
      token: keep,
      ended: (code) => {
        if (guestOf(me.token)) signOut('This link no longer works', GUEST_END);
        else if (code === 'token_expired') signOut('That sign-in has ended', 'Ask for a new link.');
        else if (code === 'not_allowed') signOut('You no longer have a role here', 'Ask an owner of this workspace to add you.');
        else enter(); // the session was deleted
      },
    },
  });
}

// Watch-only links

const GUEST_END = 'It has ended or was turned off. Ask the person who sent it for a new one.';
const until = (at) => new Date(at).toLocaleString([], { ...(new Date(at).toDateString() !== new Date().toDateString() && { weekday: 'short', day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' });

const note = (text) => setText($('sharing-note'), text); // the page's own messages are behind the dialog

async function listLinks() {
  const { ok } = await http('GET', `/sessions/${sessionId}/watch-links`);
  $('sharing-old').hidden = !ok?.links.length;
  $('sharing-list').replaceChildren(...(ok?.links ?? []).map(({ id, expires_at }) => {
    const off = el('button', { type: 'button', className: 'alt', textContent: 'Turn off', ariaLabel: `Turn off the link that works until ${until(expires_at)}` });
    off.onclick = async () => { off.disabled = true; const { error } = await http('DELETE', `/watch-links/${id}`); note(error ? "Couldn't turn it off. The link still works" : 'Turned off'); listLinks(); };
    return el('li', {}, `Until ${until(expires_at)}`, off);
  }));
}
$('share').onclick = () => {
  note('');
  $('sharing-new').hidden = true;
  $('sharing-local').hidden = !/^(localhost|127\.|\[::1\])/.test(location.hostname);
  $('sharing').showModal();
  listLinks();
};
$('sharing-make').onsubmit = async (e) => {
  e.preventDefault();
  const { ok } = await http('POST', `/sessions/${sessionId}/watch-links`, { expires_in: +$('sharing-time').value });
  if (!ok) return note("Couldn't make a link");
  note('');
  $('sharing-link').value = `${location.origin}/board#${new URLSearchParams({ app: me.app, token: ok.token, view: 'desert' })}`;
  $('sharing-new').hidden = false;
  $('sharing-link').select();
  listLinks();
};
$('sharing-copy').onclick = async () => {
  $('sharing-link').select();
  try { await navigator.clipboard.writeText($('sharing-link').value); note('Copied'); } catch { note('Press Ctrl+C or ⌘C to copy'); } // browsers only allow it over https
};
$('sharing-close').onclick = () => $('sharing').close();

async function newSession() {
  const got = await ask({ title: 'New session', fields: [{ id: 'name', label: 'Name', max: 64 }], yes: 'Create' });
  if (!got) return;
  const { ok, error } = await http('POST', '/sessions', { name: got.name });
  if (ok) enter(ok.id); else say(PROBLEM[error] ?? "Couldn't create it");
}
$('new-session').onclick = $('empty-action').onclick = newSession;
$('session').onchange = (e) => join(e.target.value);
$('sign-out').onclick = () => signOut();
$('sign-in').onsubmit = (e) => { e.preventDefault(); me = { app: $('app').value.trim() }; keep($('token').value.trim()); $('sign-in').reset(); enter(); };

function begin() {
  const given = new URLSearchParams(location.hash.slice(1));
  // A link signs in whoever opens it, so it must not stay in the address bar or the history
  if (given.size) history.replaceState(null, '', location.pathname);
  try { me = JSON.parse(sessionStorage.getItem('ayno')); } catch {}
  if (given.get('token')) { me = { app: given.get('app') ?? '' }; keep(given.get('token')); }
  show(given.get('view') ?? localStorage.getItem('ayno-view'));
  if (!me) return signOut();
  if (endOf(me.token) <= Date.now()) return guestOf(me.token) ? signOut('This link no longer works', GUEST_END) : signOut('That sign-in has ended', 'Ask for a new link. Each one works for an hour until you open it.');
  enter(given.get('session') ?? sessionStorage.getItem('ayno-session'));
}
addEventListener('hashchange', () => { if (location.hash.includes('token=')) { link?.close(); begin(); } });
begin();
