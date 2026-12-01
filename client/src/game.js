// Pure game engine: no DOM access, so it can be unit-tested in Node.
export const COLS = 10;
export const ROWS = 20;
export const HIDDEN = 2; // spawn rows above the visible field
const TOTAL = ROWS + HIDDEN;

export const SHAPES = {
  I: [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ],
  O: [
    [1, 1],
    [1, 1],
  ],
  T: [
    [0, 1, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  S: [
    [0, 1, 1],
    [1, 1, 0],
    [0, 0, 0],
  ],
  Z: [
    [1, 1, 0],
    [0, 1, 1],
    [0, 0, 0],
  ],
  J: [
    [1, 0, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  L: [
    [0, 0, 1],
    [1, 1, 1],
    [0, 0, 0],
  ],
};

export const ATTACK_TABLE = [0, 0, 1, 2, 4]; // garbage sent for 0..4 lines cleared
const LINE_POINTS = [0, 100, 300, 500, 800];
const LOCK_DELAY = 500;
const MAX_LOCK_RESETS = 15;

// Wall-kick offsets (x, y-up) keyed by "from-rotation to-rotation".
const KICKS = {
  '01': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '10': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '12': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '21': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '23': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '32': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '30': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '03': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
const KICKS_I = {
  '01': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '10': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '12': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  '21': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '23': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '32': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '30': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '03': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};

export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rotateMatrix(m, dir) {
  const n = m.length;
  const out = Array.from({ length: n }, () => Array(n).fill(0));
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (dir > 0) out[c][n - 1 - r] = m[r][c];
      else out[n - 1 - c][r] = m[r][c];
    }
  }
  return out;
}

export function forEachCell(matrix, fn) {
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix[r].length; c++) if (matrix[r][c]) fn(r, c);
  }
}

export class Game {
  constructor({ seed = Date.now() } = {}) {
    this.rng = mulberry32(seed >>> 0);
    this.grid = Array.from({ length: TOTAL }, () => Array(COLS).fill(null));
    this.queue = [];
    this.fillQueue();
    this.hold = null;
    this.canHold = true;
    this.score = 0;
    this.lines = 0;
    this.level = 1;
    this.pendingGarbage = [];
    this.over = false;
    this.paused = false;
    this.netDirty = true;
    this.dropTimer = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.listeners = {};
    this.piece = null;
    this.spawn();
  }

  on(evt, fn) {
    (this.listeners[evt] ||= []).push(fn);
  }

  emit(evt, data) {
    for (const fn of this.listeners[evt] || []) fn(data);
  }

  changed() {
    this.netDirty = true;
  }

  fillQueue() {
    while (this.queue.length < 7) {
      const bag = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      this.queue.push(...bag);
    }
  }

  spawn(type) {
    if (!type) {
      type = this.queue.shift();
      this.fillQueue();
    }
    const matrix = SHAPES[type].map((r) => r.slice());
    this.piece = { type, matrix, rot: 0, x: Math.floor((COLS - matrix[0].length) / 2), y: HIDDEN - 1 };
    this.dropTimer = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.changed();
    if (this.collides(matrix, this.piece.x, this.piece.y)) this.gameOver();
  }

  collides(matrix, x, y) {
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix[r].length; c++) {
        if (!matrix[r][c]) continue;
        const gx = x + c;
        const gy = y + r;
        if (gx < 0 || gx >= COLS || gy >= TOTAL) return true;
        if (gy >= 0 && this.grid[gy][gx]) return true;
      }
    }
    return false;
  }

  active() {
    return this.piece && !this.over && !this.paused;
  }

  isGrounded() {
    const p = this.piece;
    return this.collides(p.matrix, p.x, p.y + 1);
  }

  afterMove() {
    if (this.isGrounded() && this.lockResets < MAX_LOCK_RESETS) {
      this.lockTimer = 0;
      this.lockResets++;
    }
    this.changed();
  }

  move(dx) {
    if (!this.active()) return false;
    const p = this.piece;
    if (this.collides(p.matrix, p.x + dx, p.y)) return false;
    p.x += dx;
    this.afterMove();
    return true;
  }

  rotate(dir) {
    if (!this.active()) return false;
    const p = this.piece;
    if (p.type === 'O') return false;
    const m = rotateMatrix(p.matrix, dir);
    const to = (p.rot + dir + 4) % 4;
    const kicks = (p.type === 'I' ? KICKS_I : KICKS)[`${p.rot}${to}`];
    for (const [kx, ky] of kicks) {
      if (!this.collides(m, p.x + kx, p.y - ky)) {
        p.matrix = m;
        p.x += kx;
        p.y -= ky;
        p.rot = to;
        this.afterMove();
        return true;
      }
    }
    return false;
  }

  softDrop() {
    if (!this.active()) return false;
    const p = this.piece;
    if (this.collides(p.matrix, p.x, p.y + 1)) return false;
    p.y++;
    this.score += 1;
    this.dropTimer = 0;
    this.lockTimer = 0;
    this.changed();
    return true;
  }

  hardDrop() {
    if (!this.active()) return;
    const p = this.piece;
    let d = 0;
    while (!this.collides(p.matrix, p.x, p.y + 1)) {
      p.y++;
      d++;
    }
    this.score += 2 * d;
    this.lock();
  }

  holdPiece() {
    if (!this.active() || !this.canHold) return;
    const current = this.piece.type;
    const held = this.hold;
    this.hold = current;
    this.canHold = false;
    this.spawn(held || undefined);
  }

  ghostY() {
    const p = this.piece;
    let y = p.y;
    while (!this.collides(p.matrix, p.x, y + 1)) y++;
    return y;
  }

  gravityInterval() {
    const lv = Math.min(this.level, 20);
    return Math.max(16, Math.pow(0.8 - (lv - 1) * 0.007, lv - 1) * 1000);
  }

  lock() {
    const { matrix, x, y, type } = this.piece;
    let allHidden = true;
    forEachCell(matrix, (r, c) => {
      const gy = y + r;
      if (gy >= 0) this.grid[gy][x + c] = type;
      if (gy >= HIDDEN) allHidden = false;
    });
    this.piece = null;
    if (allHidden) return this.gameOver();

    let cleared = 0;
    for (let r = TOTAL - 1; r >= 0; r--) {
      if (this.grid[r].every(Boolean)) {
        this.grid.splice(r, 1);
        this.grid.unshift(Array(COLS).fill(null));
        cleared++;
        r++;
      }
    }

    if (cleared) {
      this.score += LINE_POINTS[cleared] * this.level;
      this.lines += cleared;
      this.level = Math.floor(this.lines / 10) + 1;
      this.emit('clear', cleared);
    }

    // Clearing lines first cancels incoming garbage, the rest is sent to the opponent.
    let attack = ATTACK_TABLE[cleared];
    while (attack > 0 && this.pendingGarbage.length) {
      const g = this.pendingGarbage[0];
      const c = Math.min(g.lines, attack);
      g.lines -= c;
      attack -= c;
      if (!g.lines) this.pendingGarbage.shift();
    }
    if (attack > 0) this.emit('attack', attack);
    if (!cleared && this.applyGarbage()) return;

    this.canHold = true;
    this.spawn();
  }

  addGarbage(lines, hole) {
    if (this.over) return;
    this.pendingGarbage.push({ lines, hole: Math.max(0, Math.min(COLS - 1, hole | 0)) });
    this.changed();
  }

  // Returns true if the garbage pushed blocks off the top (game over).
  applyGarbage() {
    let toppedOut = false;
    for (const g of this.pendingGarbage) {
      for (let i = 0; i < g.lines; i++) {
        const top = this.grid.shift();
        if (top.some(Boolean)) toppedOut = true;
        const row = Array(COLS).fill('G');
        row[g.hole] = null;
        this.grid.push(row);
      }
    }
    this.pendingGarbage = [];
    if (toppedOut) {
      this.gameOver();
      return true;
    }
    return false;
  }

  update(dt) {
    if (!this.active()) return;
    const p = this.piece;
    if (this.isGrounded()) {
      this.lockTimer += dt;
      if (this.lockTimer >= LOCK_DELAY) this.lock();
      return;
    }
    this.dropTimer += dt;
    const interval = this.gravityInterval();
    while (this.dropTimer >= interval) {
      this.dropTimer -= interval;
      if (this.collides(p.matrix, p.x, p.y + 1)) {
        this.dropTimer = 0;
        break;
      }
      p.y++;
      this.lockTimer = 0;
      this.changed();
    }
  }

  gameOver() {
    if (this.over) return;
    this.over = true;
    this.changed();
    this.emit('gameover');
  }

  // 200-char string of the visible field (with the active piece) for the opponent's view.
  snapshot() {
    const rows = this.grid.slice(HIDDEN).map((r) => r.map((c) => c || '.'));
    const p = this.piece;
    if (p && !this.over) {
      forEachCell(p.matrix, (r, c) => {
        const gy = p.y + r - HIDDEN;
        if (gy >= 0 && gy < ROWS) rows[gy][p.x + c] = p.type;
      });
    }
    return rows.map((r) => r.join('')).join('');
  }
}
