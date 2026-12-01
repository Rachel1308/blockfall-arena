// Real-time 1v1 matchmaking and battle relay over Socket.IO.
import crypto from 'node:crypto';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOARD_RE = /^[.IOTSZJLG]{200}$/;
const COUNTDOWN_MS = 3000;

export function setupGame(io, db, cleanName) {
  const rooms = new Map();
  let waiting = null; // socket waiting in the quick-match queue

  const newCode = () => {
    let code;
    do {
      code = Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
    } while (rooms.has(code));
    return code;
  };

  const createRoom = (isPrivate) => {
    const room = { id: newCode(), isPrivate, players: [], state: 'waiting', alive: new Set(), rematch: new Set() };
    rooms.set(room.id, room);
    return room;
  };

  const addToRoom = (socket, room) => {
    room.players.push(socket);
    socket.join(room.id);
    socket.data.roomId = room.id;
  };

  const roomOf = (socket) => (socket.data.roomId ? rooms.get(socket.data.roomId) : null);
  const otherPlayer = (room, socket) => room.players.find((p) => p !== socket);

  function startMatch(room) {
    room.state = 'playing';
    room.alive = new Set(room.players.map((p) => p.id));
    room.rematch.clear();
    const seed = crypto.randomInt(2 ** 31); // shared seed -> both players get the same piece order
    for (const p of room.players) {
      p.emit('match:start', {
        roomId: room.id,
        seed,
        opponent: otherPlayer(room, p)?.data.name ?? 'Opponent',
        countdown: COUNTDOWN_MS,
      });
    }
  }

  async function endMatch(room, winner, loser, forfeit = false) {
    if (room.state !== 'playing') return;
    room.state = 'ended';
    let ratings = null;
    if (winner.data.name !== loser.data.name) {
      try {
        ratings = await db.recordMatch(winner.data.name, loser.data.name);
      } catch (err) {
        console.error('[match] failed to record result:', err.message);
      }
    }
    io.to(room.id).emit('match:end', { winnerId: winner.id, winner: winner.data.name, ratings, forfeit });
  }

  async function leaveRoom(socket) {
    if (waiting === socket) waiting = null;
    const room = roomOf(socket);
    if (!room) return;
    socket.leave(room.id);
    socket.data.roomId = null;
    room.players = room.players.filter((p) => p !== socket);
    const rest = room.players[0];
    if (rest && room.state === 'playing') await endMatch(room, rest, socket, true);
    if (rest) {
      rest.emit('opponent:left');
      rest.leave(room.id);
      rest.data.roomId = null;
    }
    rooms.delete(room.id);
  }

  const broadcastOnline = () => io.emit('online', io.engine.clientsCount);

  io.on('connection', (socket) => {
    socket.data.name = 'Guest';
    broadcastOnline();

    const setName = (n) => {
      socket.data.name = cleanName(n) || `Guest${crypto.randomInt(1000, 9999)}`;
    };
    const ackFn = (ack) => (typeof ack === 'function' ? ack : () => {});

    socket.on('queue:join', async (payload) => {
      await leaveRoom(socket);
      setName(payload?.name);
      if (waiting && waiting.connected && waiting !== socket) {
        const opponent = waiting;
        waiting = null;
        const room = createRoom(false);
        addToRoom(opponent, room);
        addToRoom(socket, room);
        startMatch(room);
      } else {
        waiting = socket;
        socket.emit('queue:waiting');
      }
    });

    socket.on('queue:leave', () => {
      if (waiting === socket) waiting = null;
    });

    socket.on('room:create', async (payload, ack) => {
      const reply = ackFn(ack);
      await leaveRoom(socket);
      setName(payload?.name);
      const room = createRoom(true);
      addToRoom(socket, room);
      reply({ code: room.id });
    });

    socket.on('room:join', async (payload, ack) => {
      const reply = ackFn(ack);
      const code = String(payload?.code ?? '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room || !room.isPrivate) return reply({ error: 'Room not found' });
      if (room.players.includes(socket)) return reply({ error: 'You created this room - share the code with a friend' });
      if (room.players.length >= 2 || room.state !== 'waiting') return reply({ error: 'Room is full' });
      await leaveRoom(socket);
      if (!rooms.has(code) || room.players.length >= 2) return reply({ error: 'Room is no longer available' });
      setName(payload?.name);
      addToRoom(socket, room);
      reply({ ok: true });
      startMatch(room);
    });

    socket.on('room:leave', () => leaveRoom(socket));

    socket.on('board', (d) => {
      const room = roomOf(socket);
      if (!room || room.state !== 'playing' || !d || typeof d.cells !== 'string' || !BOARD_RE.test(d.cells)) return;
      socket.to(room.id).emit('opponent:board', {
        cells: d.cells,
        score: Math.max(0, Math.floor(Number(d.score) || 0)),
        lines: Math.max(0, Math.floor(Number(d.lines) || 0)),
      });
    });

    socket.on('attack', (n) => {
      const room = roomOf(socket);
      if (!room || room.state !== 'playing' || !room.alive.has(socket.id)) return;
      const lines = Math.floor(Number(n));
      if (!(lines >= 1 && lines <= 4)) return;
      socket.to(room.id).emit('garbage', { lines, hole: crypto.randomInt(10) });
    });

    socket.on('dead', () => {
      const room = roomOf(socket);
      if (!room || room.state !== 'playing' || !room.alive.has(socket.id)) return;
      room.alive.delete(socket.id);
      const winner = otherPlayer(room, socket);
      if (winner) endMatch(room, winner, socket);
    });

    socket.on('rematch', () => {
      const room = roomOf(socket);
      if (!room || room.state !== 'ended' || room.players.length < 2) return;
      room.rematch.add(socket.id);
      if (room.rematch.size === 2) startMatch(room);
      else socket.to(room.id).emit('rematch:requested');
    });

    socket.on('disconnect', async () => {
      await leaveRoom(socket);
      broadcastOnline();
    });
  });
}
