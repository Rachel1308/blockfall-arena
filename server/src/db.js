// Database layer. Uses PostgreSQL when DATABASE_URL is set (Render),
// otherwise falls back to an in-memory store so local dev works with no setup.
import pg from 'pg';

const url = process.env.DATABASE_URL;
const pool = url
  ? new pg.Pool({
      connectionString: url,
      // Render's *internal* URL needs no SSL; set PGSSL=true when using the external URL.
      ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
      max: 5,
    })
  : null;

const mem = { scores: [], players: new Map() };

export const usingPostgres = Boolean(pool);

export async function init() {
  if (!pool) {
    console.warn('[db] DATABASE_URL not set - using in-memory store (data resets on restart)');
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS scores (
      id         SERIAL PRIMARY KEY,
      name       VARCHAR(16) NOT NULL,
      score      INTEGER NOT NULL,
      lines      INTEGER NOT NULL,
      level      INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS scores_score_idx ON scores (score DESC);
    CREATE INDEX IF NOT EXISTS scores_created_idx ON scores (created_at);
    CREATE TABLE IF NOT EXISTS players (
      name       VARCHAR(16) PRIMARY KEY,
      wins       INTEGER NOT NULL DEFAULT 0,
      losses     INTEGER NOT NULL DEFAULT 0,
      rating     INTEGER NOT NULL DEFAULT 1000,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  console.log('[db] PostgreSQL ready');
}

export async function addScore({ name, score, lines, level }) {
  if (!pool) {
    mem.scores.push({ name, score, lines, level, created_at: new Date().toISOString() });
    const rank = mem.scores.filter((s) => s.score > score).length + 1;
    return { rank };
  }
  await pool.query('INSERT INTO scores (name, score, lines, level) VALUES ($1, $2, $3, $4)', [
    name,
    score,
    lines,
    level,
  ]);
  const { rows } = await pool.query('SELECT COUNT(*)::int + 1 AS rank FROM scores WHERE score > $1', [score]);
  return { rank: rows[0].rank };
}

export async function topScores(limit = 20, period = 'all') {
  if (!pool) {
    const cutoff = period === 'week' ? Date.now() - 7 * 864e5 : 0;
    return mem.scores
      .filter((s) => Date.parse(s.created_at) >= cutoff)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
  const where = period === 'week' ? "WHERE created_at > now() - interval '7 days'" : '';
  const { rows } = await pool.query(
    `SELECT name, score, lines, level, created_at FROM scores ${where} ORDER BY score DESC, created_at ASC LIMIT $1`,
    [limit],
  );
  return rows;
}

export async function topPlayers(limit = 20) {
  if (!pool) {
    return [...mem.players.values()]
      .sort((a, b) => b.rating - a.rating || b.wins - a.wins)
      .slice(0, limit);
  }
  const { rows } = await pool.query(
    'SELECT name, wins, losses, rating FROM players ORDER BY rating DESC, wins DESC LIMIT $1',
    [limit],
  );
  return rows;
}

// Standard Elo, K = 32
function eloDelta(winnerRating, loserRating) {
  const expected = 1 / (1 + 10 ** ((loserRating - winnerRating) / 400));
  return Math.max(1, Math.round(32 * (1 - expected)));
}

export async function recordMatch(winner, loser) {
  if (!pool) {
    for (const n of [winner, loser]) {
      if (!mem.players.has(n)) mem.players.set(n, { name: n, wins: 0, losses: 0, rating: 1000 });
    }
    const w = mem.players.get(winner);
    const l = mem.players.get(loser);
    const d = eloDelta(w.rating, l.rating);
    w.wins++;
    w.rating += d;
    l.losses++;
    l.rating -= d;
    return { winner: { name: winner, rating: w.rating, delta: d }, loser: { name: loser, rating: l.rating, delta: -d } };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO players (name) VALUES ($1), ($2) ON CONFLICT (name) DO NOTHING', [winner, loser]);
    const { rows } = await client.query('SELECT name, rating FROM players WHERE name = ANY($1) FOR UPDATE', [
      [winner, loser],
    ]);
    const rw = rows.find((r) => r.name === winner).rating;
    const rl = rows.find((r) => r.name === loser).rating;
    const d = eloDelta(rw, rl);
    await client.query(
      'UPDATE players SET wins = wins + 1, rating = rating + $2, updated_at = now() WHERE name = $1',
      [winner, d],
    );
    await client.query(
      'UPDATE players SET losses = losses + 1, rating = rating - $2, updated_at = now() WHERE name = $1',
      [loser, d],
    );
    await client.query('COMMIT');
    return { winner: { name: winner, rating: rw + d, delta: d }, loser: { name: loser, rating: rl - d, delta: -d } };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
