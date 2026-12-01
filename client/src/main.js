import './style.css';
import { Game } from './game.js';
import { setupCanvas, drawBoard, drawBoardString, drawPreview, drawQueue } from './render.js';
import { socket, fetchLeaderboard, submitScore } from './net.js';

const $ = (s) => document.querySelector(s);

const screens = { menu: $('#screen-menu'), game: $('#screen-game') };
const nameInput = $('#name');
const joinInput = $('#join-code');
const overlay = $('#overlay');
const modal = $('#modal');
const garbageFill = $('#garbage-fill');

const CELL = 30;
const boardCtx = setupCanvas($('#board'), CELL * 10, CELL * 20);
const holdCtx = setupCanvas($('#hold'), 120, 80);
const nextCtx = setupCanvas($('#next'), 120, 320);
const oppCtx = setupCanvas($('#opp-board'), 150, 300);

// Input timing (ms)
const DAS = 140;
const ARR = 35;
const SOFT_RATE = 35;

let game = null;
let session = null; // { mode, opponent, name, started, ended, lastSent, timers }
let oppState = null;
let rafId = 0;
let lastTime = 0;
let currentTab = 'all';

/* ---------- helpers ---------- */

function storageGet(k) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function storageSet(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function showScreen(name) {
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('active', k === name);
}

function menuMsg(text, isError = false) {
  const el = $('#menu-msg');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function showModal(html, onCancel) {
  $('#modal-body').innerHTML = html;
  modal.classList.remove('hidden');
  $('#modal-cancel').onclick = () => {
    hideModal();
    onCancel?.();
  };
}
function hideModal() {
  modal.classList.add('hidden');
}

function showOverlay(html) {
  overlay.innerHTML = html;
  overlay.classList.remove('hidden');
}
function hideOverlay() {
  overlay.classList.add('hidden');
  overlay.innerHTML = '';
}

const textCache = new Map();
function setText(sel, value) {
  const v = String(value);
  if (textCache.get(sel) === v) return;
  textCache.set(sel, v);
  $(sel).textContent = v;
}

nameInput.value = storageGet('bf-name') || '';
function getName() {
  const n = nameInput.value.replace(/[^A-Za-z0-9 _.-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  nameInput.value = n;
  if (n.length < 2) {
    menuMsg('Enter a player name first (2–16 letters, numbers, spaces, _ . -).', true);
    nameInput.focus();
    return null;
  }
  storageSet('bf-name', n);
  return n;
}

function requireServer() {
  if (socket.connected) return true;
  menuMsg('Not connected to the game server yet. It may be waking up — try again in a few seconds.', true);
  return false;
}

/* ---------- game session ---------- */

function endSession() {
  if (session) session.timers.forEach(clearTimeout);
  session = null;
  game = null;
  oppState = null;
  cancelAnimationFrame(rafId);
  resetInput();
  hideOverlay();
}

function startGame({ mode, seed = (Math.random() * 2 ** 32) >>> 0, opponent = null, countdown = 3000 }) {
  endSession();
  const name = storageGet('bf-name') || nameInput.value || 'Guest';
  const g = new Game({ seed });
  const s = { mode, opponent, name, started: false, ended: false, lastSent: 0, timers: [] };
  game = g;
  session = s;

  const versus = mode === 'versus';
  $('#opponent').classList.toggle('hidden', !versus);
  $('.board-wrap').classList.toggle('versus', versus);
  $('#mode-label').textContent = versus ? `${name} vs ${opponent}` : `Solo Marathon · ${name}`;

  if (versus) {
    $('#opp-name').textContent = opponent;
    g.on('attack', (n) => socket.emit('attack', n));
    g.on('gameover', () => {
      if (s.ended) return;
      socket.emit('board', { cells: g.snapshot(), score: g.score, lines: g.lines });
      socket.emit('dead');
      showOverlay('<h2>Topped out</h2><p class="muted">Waiting for result…</p>');
    });
  } else {
    g.on('gameover', () => onSoloOver(g, s));
  }

  showScreen('game');
  let n = Math.max(0, Math.round(countdown / 1000));
  const tick = () => {
    if (session !== s) return;
    if (n > 0) {
      showOverlay(`<div class="count">${n}</div>`);
      n--;
      s.timers.push(setTimeout(tick, 1000));
    } else {
      hideOverlay();
      s.started = true;
    }
  };
  tick();
  lastTime = performance.now();
  rafId = requestAnimationFrame(frame);
}

function frame(now) {
  const dt = Math.min(100, now - lastTime);
  lastTime = now;
  if (game && session) {
    if (session.started && !session.ended && !game.over && !game.paused) {
      handleRepeat(dt);
      game.update(dt);
    }
    render();
    if (session.mode === 'versus' && session.started && !session.ended && game.netDirty && now - session.lastSent > 100) {
      socket.emit('board', { cells: game.snapshot(), score: game.score, lines: game.lines });
      session.lastSent = now;
      game.netDirty = false;
    }
  }
  rafId = requestAnimationFrame(frame);
}

function render() {
  drawBoard(boardCtx, game, CELL);
  drawPreview(holdCtx, game.hold, game.canHold ? 1 : 0.35);
  drawQueue(nextCtx, game.queue.slice(0, 5));
  setText('#stat-score', game.score.toLocaleString());
  setText('#stat-lines', game.lines);
  setText('#stat-level', game.level);
  if (session.mode === 'versus') {
    const pending = game.pendingGarbage.reduce((a, g) => a + g.lines, 0);
    garbageFill.style.height = `${Math.min(100, (pending / 20) * 100)}%`;
    drawBoardString(oppCtx, oppState?.cells, 15);
    setText('#opp-score', (oppState?.score ?? 0).toLocaleString());
    setText('#opp-lines', oppState?.lines ?? 0);
  }
}

async function onSoloOver(g, s) {
  const canSave = g.score > 0;
  showOverlay(`
    <h2>Game over</h2>
    <p class="big">${g.score.toLocaleString()}</p>
    <p class="muted">${g.lines} lines · level ${g.level}</p>
    <p id="submit-msg" class="muted">${canSave ? 'Saving score…' : ''}</p>
    <div class="row">
      <button class="btn primary" data-act="again">Play again</button>
      <button class="btn" data-act="menu">Menu</button>
    </div>`);
  if (!canSave) return;
  let msg;
  try {
    const r = await submitScore({ name: s.name, score: g.score, lines: g.lines, level: g.level });
    msg = `Saved! All-time rank #${r.rank}`;
  } catch (err) {
    msg = err.name === 'AbortError' ? 'Server timed out — score not saved' : `${err.message || 'Could not save score'}`;
  }
  if (session === s) {
    const el = $('#submit-msg');
    if (el) el.textContent = msg;
  }
}

function togglePause() {
  if (!game || !session || session.mode !== 'solo' || !session.started || game.over) return;
  game.paused = !game.paused;
  resetInput();
  if (game.paused) {
    showOverlay(`<h2>Paused</h2><div class="row"><button class="btn primary" data-act="resume">Resume</button><button class="btn" data-act="menu">Menu</button></div>`);
  } else {
    hideOverlay();
    lastTime = performance.now();
  }
}

function goMenu() {
  if (session?.mode === 'versus') socket.emit('room:leave');
  endSession();
  showScreen('menu');
  loadLeaderboard(currentTab);
}

overlay.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === 'again') startGame({ mode: 'solo' });
  else if (act === 'menu') goMenu();
  else if (act === 'resume') togglePause();
  else if (act === 'rematch') {
    socket.emit('rematch');
    btn.disabled = true;
    btn.textContent = 'Waiting for opponent…';
  }
});

$('#btn-quit').addEventListener('click', goMenu);

/* ---------- input ---------- */

const KEYMAP = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowDown: 'soft',
  Space: 'hard',
  ArrowUp: 'cw',
  KeyX: 'cw',
  KeyZ: 'ccw',
  ControlLeft: 'ccw',
  ControlRight: 'ccw',
  KeyC: 'hold',
  ShiftLeft: 'hold',
  ShiftRight: 'hold',
  KeyP: 'pause',
  Escape: 'pause',
};

const held = { left: false, right: false, soft: false };
let dasDir = 0;
let dasTimer = 0;
let arrTimer = 0;
let softTimer = 0;

function resetInput() {
  held.left = held.right = held.soft = false;
  dasDir = dasTimer = arrTimer = softTimer = 0;
}

const canAct = () => game && session && session.started && !session.ended && !game.over && !game.paused;

function press(action) {
  if (action === 'pause') return togglePause();
  if (!canAct()) return;
  switch (action) {
    case 'left':
    case 'right':
      held[action] = true;
      dasDir = action === 'left' ? -1 : 1;
      dasTimer = arrTimer = 0;
      game.move(dasDir);
      break;
    case 'soft':
      held.soft = true;
      softTimer = 0;
      game.softDrop();
      break;
    case 'hard':
      game.hardDrop();
      break;
    case 'cw':
      game.rotate(1);
      break;
    case 'ccw':
      game.rotate(-1);
      break;
    case 'hold':
      game.holdPiece();
      break;
  }
}

function release(action) {
  if (action === 'left' || action === 'right') {
    held[action] = false;
    dasDir = held.left ? -1 : held.right ? 1 : 0;
    dasTimer = arrTimer = 0;
  } else if (action === 'soft') {
    held.soft = false;
  }
}

function handleRepeat(dt) {
  if (dasDir) {
    dasTimer += dt;
    if (dasTimer >= DAS) {
      arrTimer += dt;
      while (arrTimer >= ARR) {
        arrTimer -= ARR;
        if (!game.move(dasDir)) {
          arrTimer = 0;
          break;
        }
      }
    }
  }
  if (held.soft) {
    softTimer += dt;
    while (softTimer >= SOFT_RATE) {
      softTimer -= SOFT_RATE;
      if (!game.softDrop()) {
        softTimer = 0;
        break;
      }
    }
  }
}

document.addEventListener('keydown', (e) => {
  if (!screens.game.classList.contains('active')) return;
  const action = KEYMAP[e.code];
  if (!action) return;
  e.preventDefault();
  if (!e.repeat) press(action);
});
document.addEventListener('keyup', (e) => {
  const action = KEYMAP[e.code];
  if (action) release(action);
});
window.addEventListener('blur', resetInput);

for (const btn of document.querySelectorAll('#touch [data-action]')) {
  const action = btn.dataset.action;
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    btn.setPointerCapture?.(e.pointerId);
    press(action);
  });
  btn.addEventListener('pointerup', () => release(action));
  btn.addEventListener('pointercancel', () => release(action));
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

/* ---------- menu ---------- */

$('#btn-solo').addEventListener('click', () => {
  if (!getName()) return;
  menuMsg('');
  startGame({ mode: 'solo' });
});

$('#btn-quick').addEventListener('click', () => {
  const name = getName();
  if (!name || !requireServer()) return;
  menuMsg('');
  socket.emit('queue:join', { name });
  showModal('<div class="spinner"></div><p>Searching for an opponent…</p>', () => socket.emit('queue:leave'));
});

$('#btn-create').addEventListener('click', () => {
  const name = getName();
  if (!name || !requireServer()) return;
  menuMsg('');
  socket.emit('room:create', { name }, (res) => {
    if (!res?.code) return menuMsg('Could not create a room.', true);
    showModal(
      `<p class="muted">Share this code with a friend</p><div class="code">${escapeHtml(res.code)}</div><div class="spinner"></div><p>Waiting for them to join…</p>`,
      () => socket.emit('room:leave'),
    );
  });
});

function joinRoom() {
  const name = getName();
  if (!name || !requireServer()) return;
  const code = joinInput.value.trim().toUpperCase();
  if (code.length !== 5) return menuMsg('Enter the 5-character room code.', true);
  menuMsg('Joining…');
  socket.emit('room:join', { name, code }, (res) => {
    if (res?.error) menuMsg(res.error, true);
  });
}
$('#btn-join').addEventListener('click', joinRoom);
joinInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinRoom();
});
joinInput.addEventListener('input', () => {
  joinInput.value = joinInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});

/* ---------- leaderboard ---------- */

const fmtDate = (d) => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

async function loadLeaderboard(tab) {
  const body = $('#lb-body');
  body.innerHTML = '<p class="muted">Loading…</p>';
  try {
    const data = await fetchLeaderboard(tab === 'week' ? 'week' : 'all');
    if (tab !== currentTab) return;
    const me = (storageGet('bf-name') || '').toLowerCase();
    const rowClass = (i, name) => [i < 3 ? `top${i + 1}` : '', name.toLowerCase() === me ? 'me' : ''].join(' ');
    if (tab === 'battle') {
      if (!data.players.length) {
        body.innerHTML = '<p class="muted">No battles yet. Win a Quick Match to get on the board!</p>';
        return;
      }
      body.innerHTML = `<table><thead><tr><th>#</th><th>Player</th><th class="num">Rating</th><th class="num">W–L</th></tr></thead><tbody>${data.players
        .map(
          (p, i) =>
            `<tr class="${rowClass(i, p.name)}"><td class="rank">${i + 1}</td><td>${escapeHtml(p.name)}</td><td class="num"><b>${p.rating}</b></td><td class="num">${p.wins}–${p.losses}</td></tr>`,
        )
        .join('')}</tbody></table>`;
    } else {
      if (!data.scores.length) {
        body.innerHTML = '<p class="muted">No scores yet. Play a Solo Marathon and claim #1!</p>';
        return;
      }
      body.innerHTML = `<table><thead><tr><th>#</th><th>Player</th><th class="num">Score</th><th class="num">Lines</th><th class="num">Date</th></tr></thead><tbody>${data.scores
        .map(
          (s, i) =>
            `<tr class="${rowClass(i, s.name)}"><td class="rank">${i + 1}</td><td>${escapeHtml(s.name)}</td><td class="num"><b>${Number(s.score).toLocaleString()}</b></td><td class="num">${s.lines}</td><td class="num muted">${fmtDate(s.created_at)}</td></tr>`,
        )
        .join('')}</tbody></table>`;
    }
  } catch {
    if (tab !== currentTab) return;
    body.innerHTML =
      '<p class="muted">Couldn’t reach the server. Free hosting sleeps when idle and can take up to a minute to wake. <button class="link" id="lb-retry">Retry</button></p>';
    $('#lb-retry').onclick = () => loadLeaderboard(currentTab);
  }
}

$('#lb-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  currentTab = b.dataset.tab;
  for (const t of document.querySelectorAll('#lb-tabs button')) t.classList.toggle('active', t === b);
  loadLeaderboard(currentTab);
});
$('#lb-refresh').addEventListener('click', () => loadLeaderboard(currentTab));

/* ---------- socket events ---------- */

function setStatus(state) {
  const dot = $('#server-dot');
  dot.classList.toggle('on', state === 'on');
  dot.classList.toggle('off', state === 'off');
  $('#server-status').textContent = state === 'on' ? 'Online' : state === 'off' ? 'Reconnecting…' : 'Connecting…';
}

socket.on('connect', () => setStatus('on'));
socket.on('connect_error', () => setStatus('off'));
socket.on('disconnect', () => {
  setStatus('off');
  hideModal();
  if (session?.mode === 'versus' && !session.ended) {
    session.ended = true;
    showOverlay('<h2>Disconnected</h2><p class="muted">Lost connection to the server.</p><div class="row"><button class="btn" data-act="menu">Menu</button></div>');
  }
});
socket.on('online', (n) => setText('#online-count', n));

socket.on('match:start', ({ seed, opponent, countdown }) => {
  hideModal();
  menuMsg('');
  startGame({ mode: 'versus', seed, opponent, countdown });
});

socket.on('opponent:board', (d) => {
  if (session?.mode === 'versus') oppState = d;
});

socket.on('garbage', ({ lines, hole }) => {
  if (game && session?.mode === 'versus' && !session.ended && !game.over) game.addGarbage(lines, hole);
});

socket.on('match:end', ({ winnerId, ratings, forfeit }) => {
  if (!session || session.mode !== 'versus') return;
  session.ended = true;
  resetInput();
  const won = winnerId === socket.id;
  const me = ratings ? (won ? ratings.winner : ratings.loser) : null;
  const rating = me
    ? `<p>Rating <b>${me.rating}</b> <span class="${me.delta >= 0 ? 'up' : 'down'}">(${me.delta >= 0 ? '+' : ''}${me.delta})</span></p>`
    : '';
  showOverlay(`
    <h2 class="${won ? 'win' : 'lose'}">${won ? 'Victory!' : 'Defeat'}</h2>
    ${forfeit && won ? '<p class="muted">Your opponent left the match.</p>' : ''}
    <p class="big">${game.score.toLocaleString()}</p>
    ${rating}
    <div class="row">
      ${forfeit ? '' : '<button class="btn accent" data-act="rematch">Rematch</button>'}
      <button class="btn" data-act="menu">Menu</button>
    </div>
    <p id="rematch-msg" class="muted"></p>`);
});

socket.on('rematch:requested', () => {
  const el = $('#rematch-msg');
  if (el) el.textContent = 'Your opponent wants a rematch!';
});

socket.on('opponent:left', () => {
  if (session?.mode === 'versus') {
    overlay.querySelector('[data-act="rematch"]')?.remove();
    const el = $('#rematch-msg');
    if (el) el.textContent = 'Your opponent left the room.';
  } else {
    hideModal();
    menuMsg('Your opponent left the room.', true);
  }
});

loadLeaderboard(currentTab);
