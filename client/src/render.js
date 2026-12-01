import { COLS, ROWS, HIDDEN, SHAPES, forEachCell } from './game.js';

export const COLORS = {
  I: '#2dd4bf',
  O: '#facc15',
  T: '#c084fc',
  S: '#a3e635',
  Z: '#fb7185',
  J: '#60a5fa',
  L: '#fb923c',
  G: '#5b6478',
};
const BG = '#0d1220';
const DOT = 'rgba(148, 163, 184, 0.16)';

export function setupCanvas(canvas, w, h) {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.w = w;
  ctx.h = h;
  return ctx;
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function drawCell(ctx, x, y, s, color, alpha = 1) {
  const p = s * 0.06;
  const r = s * 0.2;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  rr(ctx, x + p, y + p, s - 2 * p, s - 2 * p, r);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.3)';
  rr(ctx, x + p * 2.5, y + p * 2.5, s - 5 * p, s * 0.16, r * 0.6);
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.2)';
  rr(ctx, x + p * 2.5, y + s - p * 2.5 - s * 0.12, s - 5 * p, s * 0.12, r * 0.5);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawGhost(ctx, x, y, s, color) {
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, s * 0.07);
  rr(ctx, x + s * 0.12, y + s * 0.12, s * 0.76, s * 0.76, s * 0.18);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawField(ctx, s) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, COLS * s, ROWS * s);
  ctx.fillStyle = DOT;
  const d = Math.max(1, s * 0.07);
  for (let r = 1; r < ROWS; r++) {
    for (let c = 1; c < COLS; c++) ctx.fillRect(c * s - d / 2, r * s - d / 2, d, d);
  }
}

export function drawBoard(ctx, game, s) {
  drawField(ctx, s);
  for (let r = HIDDEN; r < ROWS + HIDDEN; r++) {
    for (let c = 0; c < COLS; c++) {
      const t = game.grid[r][c];
      if (t) drawCell(ctx, c * s, (r - HIDDEN) * s, s, COLORS[t], game.over ? 0.45 : 1);
    }
  }
  const p = game.piece;
  if (p && !game.over) {
    const gy = game.ghostY();
    forEachCell(p.matrix, (r, c) => {
      const y = gy + r - HIDDEN;
      if (y >= 0) drawGhost(ctx, (p.x + c) * s, y * s, s, COLORS[p.type]);
    });
    forEachCell(p.matrix, (r, c) => {
      const y = p.y + r - HIDDEN;
      if (y >= 0) drawCell(ctx, (p.x + c) * s, y * s, s, COLORS[p.type]);
    });
  }
}

export function drawBoardString(ctx, str, s) {
  drawField(ctx, s);
  if (!str) return;
  for (let i = 0; i < COLS * ROWS; i++) {
    const ch = str[i];
    if (ch && ch !== '.' && COLORS[ch]) drawCell(ctx, (i % COLS) * s, Math.floor(i / COLS) * s, s, COLORS[ch]);
  }
}

function drawShapeCentered(ctx, type, cx, cy, s, alpha = 1) {
  const m = SHAPES[type];
  let minR = 9, maxR = -1, minC = 9, maxC = -1;
  forEachCell(m, (r, c) => {
    minR = Math.min(minR, r);
    maxR = Math.max(maxR, r);
    minC = Math.min(minC, c);
    maxC = Math.max(maxC, c);
  });
  const w = (maxC - minC + 1) * s;
  const h = (maxR - minR + 1) * s;
  forEachCell(m, (r, c) => {
    drawCell(ctx, cx - w / 2 + (c - minC) * s, cy - h / 2 + (r - minR) * s, s, COLORS[type], alpha);
  });
}

export function drawPreview(ctx, type, alpha = 1) {
  ctx.clearRect(0, 0, ctx.w, ctx.h);
  if (type) drawShapeCentered(ctx, type, ctx.w / 2, ctx.h / 2, 22, alpha);
}

export function drawQueue(ctx, types) {
  ctx.clearRect(0, 0, ctx.w, ctx.h);
  const slot = ctx.h / types.length;
  types.forEach((t, i) => drawShapeCentered(ctx, t, ctx.w / 2, slot * i + slot / 2, i === 0 ? 22 : 17, i === 0 ? 1 : 0.8));
}
