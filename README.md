# Blockfall Arena

An online falling-block puzzle game with live 1v1 battles and global leaderboards.

| Part      | Tech                               | Hosted on |
|-----------|------------------------------------|-----------|
| Frontend  | Vite + vanilla JS + Canvas         | Vercel    |
| Backend   | Node.js, Express, Socket.IO        | Render    |
| Database  | PostgreSQL                         | Render    |
| Code      | This repo                          | GitHub    |

## Features

- **Solo Marathon**: speed rises every 10 lines. Your score goes on the global leaderboard (all-time and weekly).
- **Quick Match**: automatic 1v1 matchmaking against whoever else is online.
- **Private rooms**: create a 5-letter code and share it with a friend.
- **Battle rules**: clearing 2/3/4 lines sends 1/2/4 garbage rows. Your clears cancel incoming garbage first. Both players get the same piece order. Last player standing wins.
- **Battle rating**: Elo ranking (starts at 1000), plus a win/loss record.
- 7-bag randomizer, hold, 5-piece preview, ghost piece, wall kicks, lock delay, DAS/ARR.
- Keyboard and touch controls (works on phones).

## Project layout

```
client/   Vite frontend       -> deploy to Vercel (root directory: client)
server/   Express + Socket.IO -> deploy to Render (render.yaml)
render.yaml  Render Blueprint (web service + Postgres)
```

## Run locally

```bash
# terminal 1 - backend (uses an in-memory store when DATABASE_URL is not set)
cd server
npm install
npm run dev          # http://localhost:3001

# terminal 2 - frontend
cd client
npm install
npm run dev          # http://localhost:5173
```

To test multiplayer, open two browser windows and click **Quick Match** in both.

## Deploy

### 1. GitHub
Create an empty repo on GitHub, then:
```bash
git remote add origin https://github.com/<you>/blockfall-arena.git
git push -u origin main
```

### 2. Render (backend + database)
1. Go to https://dashboard.render.com → **New** → **Blueprint** → connect your GitHub repo.
2. Render reads `render.yaml` and creates `blockfall-server` and `blockfall-db`.
3. When asked for `CLIENT_ORIGIN`, enter `*` for now. You'll set the real Vercel URL in step 4.
4. After it deploys, copy the service URL, e.g. `https://blockfall-server.onrender.com`.
   Check that `https://…onrender.com/health` returns `{"ok":true,"db":"postgres"}`.

### 3. Vercel (frontend)
1. Go to https://vercel.com/new → import the same GitHub repo.
2. Set **Root Directory** to `client`. The framework preset is detected as Vite.
3. Add environment variable `VITE_SERVER_URL` = your Render URL (no trailing slash).
4. Deploy.

### 4. Lock down CORS
In Render → `blockfall-server` → **Environment**, set `CLIENT_ORIGIN` to your Vercel URL,
e.g. `https://blockfall-arena.vercel.app`, then save. Render redeploys automatically.

After setup, every `git push` to `main` redeploys both Vercel and Render.

## Free-tier notes
- Render free web services sleep after ~15 min idle. The first visitor waits ~30–60 s while it wakes.
  The UI shows "Connecting…" until then.
- Render free PostgreSQL databases expire after a limited period (check Render's current terms).
  Upgrade the DB plan to keep the leaderboard permanently.

## API

| Method | Path | Description |
|--------|------|-------------|
| GET  | `/health` | Health check |
| GET  | `/api/leaderboard?period=all\|week` | `{ scores: [...], players: [...] }` |
| POST | `/api/scores` | `{ name, score, lines, level }` → `{ rank }` |

Socket.IO events: `queue:join`, `queue:leave`, `room:create`, `room:join`, `room:leave`,
`board`, `attack`, `dead`, `rematch` (client → server); `match:start`, `opponent:board`, `garbage`,
`match:end`, `rematch:requested`, `opponent:left`, `online` (server → client).

## Limitations
- Player names are not password-protected, so anyone can play under any name.
- Scores are sanity-checked on the server but are computed on the client, so a determined cheater could fake one.
  Proper anti-cheat would need the server to replay games from recorded inputs.
