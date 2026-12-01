import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import * as db from './db.js';
import { setupGame } from './rooms.js';

const PORT = Number(process.env.PORT) || 3001;

// Comma-separated list of allowed frontend origins, e.g. "https://blockfall.vercel.app".
// Defaults to "*" so it works out of the box; lock it down in production.
const origins = (process.env.CLIENT_ORIGIN || '*')
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean);
const corsOrigin = origins.includes('*') ? '*' : origins;

export function cleanName(n) {
  const s = String(n ?? '')
    .replace(/[^A-Za-z0-9 _.-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
  return s.length >= 2 ? s : null;
}

const app = express();
app.set('trust proxy', 1);
app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: '4kb' }));

app.get('/', (_req, res) => res.type('text').send('Blockfall Arena server is running.'));
app.get('/health', (_req, res) => res.json({ ok: true, db: db.usingPostgres ? 'postgres' : 'memory' }));

app.get('/api/leaderboard', async (req, res) => {
  try {
    const period = req.query.period === 'week' ? 'week' : 'all';
    const [scores, players] = await Promise.all([db.topScores(20, period), db.topPlayers(20)]);
    res.json({ scores, players });
  } catch (err) {
    console.error('[api] leaderboard:', err);
    res.status(500).json({ error: 'Could not load leaderboard' });
  }
});

// Simple in-memory rate limit: 10 score submissions per IP per minute.
const hits = new Map();
setInterval(() => hits.clear(), 10 * 60 * 1000).unref();
function rateLimit(req, res, next) {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'Too many submissions - slow down' });
  recent.push(now);
  hits.set(req.ip, recent);
  next();
}

// Plausibility check that matches the client's scoring rules:
// line clears = [0,100,300,500,800] x level, soft drop 1/cell, hard drop 2/cell, level = floor(lines/10)+1.
function plausible({ score, lines, level }) {
  if (![score, lines, level].every((v) => Number.isInteger(v) && v >= 0)) return false;
  if (lines > 10000 || level !== Math.floor(lines / 10) + 1) return false;
  const maxPieces = lines * 2.5 + 60;
  const maxScore = lines * 200 * level + maxPieces * 45;
  return score <= maxScore;
}

app.post('/api/scores', rateLimit, async (req, res) => {
  const name = cleanName(req.body?.name);
  const score = Number(req.body?.score);
  const lines = Number(req.body?.lines);
  const level = Number(req.body?.level);
  if (!name) return res.status(400).json({ error: 'Name must be 2-16 letters, numbers, spaces, _ . -' });
  if (!plausible({ score, lines, level })) return res.status(400).json({ error: 'Score rejected' });
  if (score <= 0) return res.status(400).json({ error: 'Score must be above zero' });
  try {
    const { rank } = await db.addScore({ name, score, lines, level });
    res.status(201).json({ ok: true, rank });
  } catch (err) {
    console.error('[api] add score:', err);
    res.status(500).json({ error: 'Could not save score' });
  }
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: corsOrigin },
  pingInterval: 20000,
  pingTimeout: 20000,
});
setupGame(io, db, cleanName);

await db.init();
server.listen(PORT, () => console.log(`Blockfall Arena server listening on :${PORT}`));
