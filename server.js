const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const os = require('os');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  pingInterval: 10000,
  pingTimeout: 10000
});

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

app.get('/health', (req, res) => {
  res.status(200).json({ ok: true, ts: Date.now() });
});

app.get('/*splat', (req, res) => {
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  const rootIndex = path.join(__dirname, 'index.html');
  res.sendFile(publicIndex, (err) => {
    if (err) {
      res.sendFile(rootIndex, (err2) => {
        if (err2) {
          res.status(404).send('index.html not found');
        }
      });
    }
  });
});

let worldSeed = 777123;
const STEP_Y = 3.0;
const BLOCK_H = 0.7;
const MAX_STEP_DIST_PER_SEC = 26.0;

function createInitialPlayers() {
  return {
    teuzin: {
      active: false,
      uid: null,
      socketId: null,
      x: -1.1,
      y: 0.35,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      facing: 1,
      squashY: 1,
      scaleX: 1,
      scaleZ: 1,
      onGround: true,
      currentBlock: 0,
      checkpointBlock: 0,
      ts: Date.now()
    },
    niella: {
      active: false,
      uid: null,
      socketId: null,
      x: 1.1,
      y: 0.35,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      facing: 1,
      squashY: 1,
      scaleX: 1,
      scaleZ: 1,
      onGround: true,
      currentBlock: 0,
      checkpointBlock: 0,
      ts: Date.now()
    }
  };
}

let playersState = createInitialPlayers();

function hashSeed(n) {
  let x = (n ^ worldSeed) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

const serverBlockCache = new Map();

function getServerBlockAt(idx) {
  if (idx <= 0) {
    return { idx: 0, x: 0, y: 0, z: 0, w: 6.6, h: BLOCK_H, d: 5.4, kind: 'start' };
  }
  if (serverBlockCache.has(idx)) {
    return serverBlockCache.get(idx);
  }
  const r1 = hashSeed(idx * 31 + 7);
  const r2 = hashSeed(idx * 53 + 19);
  const r3 = hashSeed(idx * 97 + 41);

  const prev = getServerBlockAt(idx - 1);
  const dir = r1 < 0.5 ? -1 : 1;
  const spanX = 2.0 + r2 * 2.3;
  let nx = prev.x + dir * spanX;
  if (nx > 8.5) nx = prev.x - spanX * 0.85;
  if (nx < -8.5) nx = prev.x + spanX * 0.85;
  nx = Math.max(-9.5, Math.min(9.5, nx));

  const nz = (r3 - 0.5) * 4.0;
  const ny = idx * STEP_Y;
  const w = Math.max(2.7, 4.0 - (idx % 25) * 0.02 + r1 * 0.65);
  const d = Math.max(2.6, 3.5 - (idx % 20) * 0.015 + r2 * 0.55);
  const kind = idx % 10 === 0 ? 'milestone' : 'normal';

  const data = { idx, x: nx, y: ny, z: nz, w, h: BLOCK_H, d, kind };
  serverBlockCache.set(idx, data);
  return data;
}

function serializePlayerSlot(slot) {
  const p = playersState[slot];
  return {
    active: p.active,
    uid: p.uid,
    x: p.x,
    y: p.y,
    z: p.z,
    vx: p.vx,
    vy: p.vy,
    vz: p.vz,
    facing: p.facing,
    squashY: p.squashY,
    scaleX: p.scaleX,
    scaleZ: p.scaleZ,
    onGround: p.onGround,
    currentBlock: p.currentBlock,
    checkpointBlock: p.checkpointBlock,
    ts: p.ts
  };
}

function getPublicPlayersPayload() {
  return {
    teuzin: serializePlayerSlot('teuzin'),
    niella: serializePlayerSlot('niella')
  };
}

function broadcastPlayers() {
  io.emit('players', getPublicPlayersPayload());
}

function releaseSlot(slot) {
  if (!playersState[slot]) return;
  const defaults = createInitialPlayers()[slot];
  playersState[slot] = {
    ...defaults,
    ts: Date.now()
  };
}

function clampNumber(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function normalizeAngle(val, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  let a = val;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function getLocalLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function findSocketIdByUid(uid) {
  if (!uid || typeof uid !== 'string') return null;
  for (const slot of ['teuzin', 'niella']) {
    if (playersState[slot].active && playersState[slot].uid === uid && playersState[slot].socketId) {
      return playersState[slot].socketId;
    }
  }
  return null;
}

io.on('connection', (socket) => {
  socket.emit('seed', worldSeed);
  socket.emit('players', getPublicPlayersPayload());

  socket.on('select_player', (payload, ack) => {
    const slot = payload && (payload.slot === 'teuzin' || payload.slot === 'niella') ? payload.slot : null;
    const uid = payload && typeof payload.uid === 'string' && payload.uid.length > 0 && payload.uid.length <= 80
      ? payload.uid
      : null;

    if (!slot || !uid) {
      if (typeof ack === 'function') ack({ committed: false });
      return;
    }

    const current = playersState[slot];
    const isTakenByOther = current.active && current.uid && current.uid !== uid && current.socketId !== socket.id;

    if (isTakenByOther) {
      if (typeof ack === 'function') ack({ committed: false });
      return;
    }

    if (playersState.teuzin.socketId === socket.id && slot !== 'teuzin') {
      releaseSlot('teuzin');
    }
    if (playersState.niella.socketId === socket.id && slot !== 'niella') {
      releaseSlot('niella');
    }

    const startBlock = getServerBlockAt(0);
    const ox = slot === 'teuzin' ? -1.1 : 1.1;

    playersState[slot] = {
      active: true,
      uid,
      socketId: socket.id,
      x: startBlock.x + ox,
      y: startBlock.y + startBlock.h * 0.5,
      z: startBlock.z,
      vx: 0,
      vy: 0,
      vz: 0,
      facing: 1,
      squashY: 1,
      scaleX: 1,
      scaleZ: 1,
      onGround: true,
      currentBlock: 0,
      checkpointBlock: 0,
      ts: Date.now()
    };

    if (typeof ack === 'function') ack({ committed: true, seed: worldSeed });
    broadcastPlayers();
  });

  socket.on('player_state', (data) => {
    if (!data || typeof data !== 'object') return;
    const slot = data.slot === 'teuzin' || data.slot === 'niella' ? data.slot : null;
    const uid = typeof data.uid === 'string' ? data.uid : null;
    if (!slot || !uid) return;

    const p = playersState[slot];
    if (!p.active || p.uid !== uid) return;

    const now = Date.now();
    const dtSec = Math.max(0.01, Math.min(1.0, (now - (p.ts || now)) / 1000));

    const candX = clampNumber(data.x, -14, 14, p.x);
    const candY = clampNumber(data.y, -50, 5000, p.y);
    const candZ = clampNumber(data.z, -11, 11, p.z);

    const dx = candX - p.x;
    const dy = candY - p.y;
    const dz = candZ - p.z;
    const dist = Math.hypot(dx, dy, dz);
    const maxAllowedDist = MAX_STEP_DIST_PER_SEC * dtSec + 2.5;

    if (dist <= maxAllowedDist) {
      p.x = candX;
      p.y = candY;
      p.z = candZ;
    } else {
      const ratio = maxAllowedDist / dist;
      p.x += dx * ratio;
      p.y += dy * ratio;
      p.z += dz * ratio;
    }

    p.socketId = socket.id;
    p.vx = clampNumber(data.vx, -20, 20, 0);
    p.vy = clampNumber(data.vy, -35, 35, 0);
    p.vz = clampNumber(data.vz, -20, 20, 0);
    p.facing = normalizeAngle(data.facing, p.facing);
    p.squashY = clampNumber(data.squashY, 0.5, 1.6, 1);
    p.scaleX = clampNumber(data.scaleX, 0.6, 1.5, 1);
    p.scaleZ = clampNumber(data.scaleZ, 0.6, 1.5, 1);
    p.onGround = typeof data.onGround === 'boolean' ? data.onGround : p.onGround;

    const computedBlock = Math.max(0, Math.round(p.y / STEP_Y));
    const reqBlock = typeof data.currentBlock === 'number' && Number.isFinite(data.currentBlock)
      ? Math.max(0, Math.floor(data.currentBlock))
      : computedBlock;
    p.currentBlock = Math.min(computedBlock + 1, reqBlock);

    const reqCp = typeof data.checkpointBlock === 'number' && Number.isFinite(data.checkpointBlock)
      ? Math.max(0, Math.floor(data.checkpointBlock))
      : p.checkpointBlock;
    const clampedCp = Math.max(p.checkpointBlock, Math.min(p.currentBlock, reqCp));
    const cpBlockData = getServerBlockAt(clampedCp);
    if (cpBlockData && cpBlockData.kind === 'milestone') {
      p.checkpointBlock = clampedCp;
    }

    p.ts = now;

    socket.broadcast.emit('players', {
      [slot]: serializePlayerSlot(slot)
    });
  });

  socket.on('voice_signal', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.from !== 'string' || !msg.from) return;
    const targetSocketId = findSocketIdByUid(msg.to);
    if (targetSocketId) {
      io.to(targetSocketId).emit('voice_signal', msg);
    } else if (typeof msg.to === 'string' && msg.to) {
      socket.broadcast.emit('voice_signal', msg);
    }
  });

  socket.on('voice_chunk', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.from !== 'string' || !msg.from || !msg.chunk) return;
    const targetSocketId = findSocketIdByUid(msg.to);
    if (targetSocketId) {
      io.to(targetSocketId).emit('voice_chunk', msg);
    } else if (typeof msg.to === 'string' && msg.to) {
      socket.broadcast.emit('voice_chunk', msg);
    }
  });

  socket.on('disconnect', () => {
    let changed = false;
    ['teuzin', 'niella'].forEach((slot) => {
      if (playersState[slot].socketId === socket.id) {
        releaseSlot(slot);
        changed = true;
      }
    });
    if (changed) {
      broadcastPlayers();
    }
  });
});

setInterval(() => {
  const now = Date.now();
  let changed = false;
  ['teuzin', 'niella'].forEach((slot) => {
    const p = playersState[slot];
    if (p.active && p.ts && now - p.ts > 20000) {
      releaseSlot(slot);
      changed = true;
    }
  });
  if (changed) {
    broadcastPlayers();
  }
}, 5000);

server.listen(PORT, '0.0.0.0', () => {
  const lanIp = getLocalLanIp();
  console.log(`Sky Hop Online em http://localhost:${PORT} ou http://${lanIp}:${PORT}`);
});