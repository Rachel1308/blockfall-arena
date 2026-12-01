import { io } from 'socket.io-client';

// Set VITE_SERVER_URL in Vercel to your Render URL, e.g. https://blockfall-server.onrender.com
export const SERVER_URL = (import.meta.env.VITE_SERVER_URL || 'http://localhost:3001').replace(/\/$/, '');

export const socket = io(SERVER_URL, {
  transports: ['websocket', 'polling'],
  reconnectionDelayMax: 5000,
});

async function request(path, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000); // free Render instances can take ~50s to wake
  try {
    const res = await fetch(`${SERVER_URL}${path}`, { ...options, signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export const fetchLeaderboard = (period = 'all') => request(`/api/leaderboard?period=${period}`);

export const submitScore = (body) =>
  request('/api/scores', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
