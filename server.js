const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const MASCOTS = [
  { id: 'rabbit', emoji: '🐰', name: 'Nyuszi', color: '#ff9ff3' },
  { id: 'deer', emoji: '🦌', name: 'Őz', color: '#feca57' },
  { id: 'fox', emoji: '🦊', name: 'Róka', color: '#ff6b6b' },
  { id: 'bear', emoji: '🐻', name: 'Medve', color: '#c8d6e5' },
  { id: 'duck', emoji: '🦆', name: 'Kacsa', color: '#1dd1a1' },
  { id: 'wolf', emoji: '🐺', name: 'Farkas', color: '#54a0ff' }
];

const MAX_PLAYERS = 6;
const GAME_W = 1280;
const GAME_H = 720;

let state = {
  phase: 'lobby', // lobby | playing | gameover
  mode: 'ships',  // ships | space | snowball
  duration: 60,
  timeLeft: 60,
  speedLevel: 2,  // 1-től 5-ig
  players: {},    // socketId -> playerObj
  enemies: [],
  bullets: []
};

let hostSocketId = null;
let gameLoop = null;
let timerInterval = null;
let spawnTimer = 0;

function resetPlayersForMode() {
  const ids = Object.keys(state.players);
  const count = ids.length;
  ids.forEach((id, idx) => {
    const p = state.players[id];
    p.score = 0;
    p.hp = 10; // hógolyóhoz
    p.fireCooldown = 0;
    if (state.mode === 'ships') {
      p.x = (GAME_W / (count + 1)) * (idx + 1);
      p.y = GAME_H - 70;
      p.angle = -Math.PI / 2; // felfelé
    } else if (state.mode === 'space') {
      p.x = (GAME_W / (count + 1)) * (idx + 1);
      p.y = 85;
      p.angle = Math.PI / 2; // lefelé
    } else if (state.mode === 'snowball') {
      const positions = [
        { x: 90, y: 150, a: 0.4 },
        { x: GAME_W - 90, y: 150, a: Math.PI - 0.4 },
        { x: 90, y: GAME_H - 150, a: -0.4 },
        { x: GAME_W - 90, y: GAME_H - 150, a: Math.PI + 0.4 },
        { x: GAME_W / 2, y: 90, a: Math.PI / 2 },
        { x: GAME_W / 2, y: GAME_H - 90, a: -Math.PI / 2 }
      ];
      p.x = positions[idx].x;
      p.y = positions[idx].y;
      p.angle = positions[idx].a;
    }
  });
}

function spawnEnemy() {
  const speedMult = [0.6, 1.0, 1.45, 1.9, 2.5][Math.max(0, Math.min(4, state.speedLevel - 1))];

  if (state.mode === 'ships') {
    const isBig = Math.random() < 0.35;
    const fromLeft = Math.random() < 0.5;
    const lane = Math.floor(Math.random() * 3); // 3 sáv a tengeren
    state.enemies.push({
      id: Math.random().toString(36).slice(2),
      type: isBig ? 'big' : 'small',
      x: fromLeft ? -80 : GAME_W + 80,
      y: 160 + lane * 120,
      vx: (fromLeft ? 1 : -1) * (isBig ? 1.5 : 2.8) * speedMult,
      vy: 0,
      hp: isBig ? 75 : 25,
      maxHp: isBig ? 75 : 25,
      r: isBig ? 48 : 30
    });
  } else if (state.mode === 'space') {
    const isBig = Math.random() < 0.35;
    state.enemies.push({
      id: Math.random().toString(36).slice(2),
      type: isBig ? 'big' : 'small',
      x: 120 + Math.random() * (GAME_W - 240),
      y: 220 + Math.random() * (GAME_H - 300),
      vx: (Math.random() - 0.5) * 2.2 * speedMult,
      vy: (Math.random() - 0.5) * 1.4 * speedMult,
      hp: isBig ? 75 : 25,
      maxHp: isBig ? 75 : 25,
      r: isBig ? 44 : 28
    });
  }
}

function stopGame() {
  clearInterval(gameLoop);
  clearInterval(timerInterval);
  state.phase = 'gameover';
  io.emit('state', state);
}

function startGame(mode, duration, speedLevel) {
  state.mode = mode || 'ships';
  state.duration = Math.max(15, Math.min(300, Number(duration) || 60));
  state.speedLevel = Math.max(1, Math.min(5, Number(speedLevel) || 2));
  state.timeLeft = state.duration;
  state.phase = 'playing';
  state.enemies = [];
  state.bullets = [];
  spawnTimer = 0;

  resetPlayersForMode();
  if (state.mode !== 'snowball') {
    for (let i = 0; i < 4; i++) spawnEnemy();
  }

  clearInterval(gameLoop);
  clearInterval(timerInterval);

  timerInterval = setInterval(() => {
    state.timeLeft -= 1;
    if (state.timeLeft <= 0) {
      stopGame();
    }
  }, 1000);

  gameLoop = setInterval(() => {
    // Játékosok forgása és lövése
    Object.values(state.players).forEach((p) => {
      if (p.fireCooldown > 0) p.fireCooldown--;
      if (state.mode === 'snowball' && p.hp <= 0) return;

      if (p.inputLeft) {
        p.angle -= 0.055;
      }
      if (p.inputRight) {
        p.angle += 0.055;
      }

      // Hajósnál korlátozzuk a szöget, hogy felfelé lőjön
      if (state.mode === 'ships') {
        if (p.angle < -Math.PI + 0.25) p.angle = -Math.PI + 0.25;
        if (p.angle > -0.25) p.angle = -0.25;
      }

      if (p.inputFire && p.fireCooldown <= 0) {
        p.fireCooldown = state.mode === 'snowball' ? 18 : 10;
        const speed = state.mode === 'snowball' ? 11 : 14;
        state.bullets.push({
          ownerId: p.id,
          color: p.mascot.color,
          x: p.x + Math.cos(p.angle) * 42,
          y: p.y + Math.sin(p.angle) * 42,
          vx: Math.cos(p.angle) * speed,
          vy: Math.sin(p.angle) * speed,
          r: state.mode === 'snowball' ? 10 : 8
        });
      }
    });

    // Ellenségek mozgása / spawn
    if (state.mode !== 'snowball') {
      spawnTimer++;
      const spawnDelay = Math.max(25, 65 - state.speedLevel * 8);
      if (spawnTimer > spawnDelay && state.enemies.length < 7) {
        spawnEnemy();
        spawnTimer = 0;
      }
      state.enemies.forEach((e) => {
        e.x += e.vx;
        e.y += e.vy;
        if (state.mode === 'space') {
          if (e.x < 80 || e.x > GAME_W - 80) e.vx *= -1;
          if (e.y < 190 || e.y > GAME_H - 70) e.vy *= -1;
        }
      });
      state.enemies = state.enemies.filter((e) => e.x > -150 && e.x < GAME_W + 150);
    }

    // Lövedékek mozgása és ütközés
    for (let i = state.bullets.length - 1; i >= 0; i--) {
      const b = state.bullets[i];
      b.x += b.vx;
      b.y += b.vy;

      let hit = false;

      if (state.mode === 'snowball') {
        Object.values(state.players).forEach((p) => {
          if (p.id === b.ownerId || p.hp <= 0) return;
          const dist = Math.hypot(b.x - p.x, b.y - p.y);
          if (dist < 42 + b.r) {
            p.hp -= 1;
            hit = true;
          }
        });
      } else {
        // Nincs friendly fire sem hajónál, sem űrhajónál
        for (let j = state.enemies.length - 1; j >= 0; j--) {
          const e = state.enemies[j];
          const dist = Math.hypot(b.x - e.x, b.y - e.y);
          if (dist < e.r + b.r) {
            e.hp -= 5;
            const shooter = state.players[b.ownerId];
            if (shooter) {
              if (e.hp <= 0) {
                shooter.score += 15; // Utolsó 5 pontos lövés 15 pontot ér!
                state.enemies.splice(j, 1);
              } else {
                shooter.score += 5;
              }
            }
            hit = true;
            break;
          }
        }
      }

      if (hit || b.x < -30 || b.x > GAME_W + 30 || b.y < -30 || b.y > GAME_H + 30) {
        state.bullets.splice(i, 1);
      }
    }

    // Hógolyónál vége, ha max 1 ember maradt talpon
    if (state.mode === 'snowball') {
      const alive = Object.values(state.players).filter((p) => p.hp > 0);
      if (Object.keys(state.players).length > 1 && alive.length <= 1) {
        stopGame();
        return;
      }
    }

    io.emit('state', state);
  }, 1000 / 30);
}

io.on('connection', (socket) => {
  socket.emit('init', { mascots: MASCOTS, state });

  socket.on('joinHost', () => {
    hostSocketId = socket.id;
    socket.emit('state', state);
  });

  socket.on('pickMascot', (mascotId) => {
    if (Object.keys(state.players).length >= MAX_PLAYERS && !state.players[socket.id]) return;
    const taken = Object.values(state.players).some((p) => p.mascot.id === mascotId && p.id !== socket.id);
    if (taken) return;

    const mascot = MASCOTS.find((m) => m.id === mascotId);
    if (!mascot) return;

    state.players[socket.id] = {
      id: socket.id,
      mascot,
      score: 0,
      hp: 10,
      x: 100,
      y: 100,
      angle: -Math.PI / 2,
      inputLeft: false,
      inputRight: false,
      inputFire: false,
      fireCooldown: 0
    };
    io.emit('state', state);
  });

  socket.on('input', (data) => {
    const p = state.players[socket.id];
    if (!p) return;
    if (typeof data.left === 'boolean') p.inputLeft = data.left;
    if (typeof data.right === 'boolean') p.inputRight = data.right;
    if (typeof data.fire === 'boolean') p.inputFire = data.fire;
  });

  socket.on('startGame', ({ mode, duration, speedLevel }) => {
    if (Object.keys(state.players).length === 0) return;
    startGame(mode, duration, speedLevel);
  });

  socket.on('backToLobby', () => {
    clearInterval(gameLoop);
    clearInterval(timerInterval);
    state.phase = 'lobby';
    state.enemies = [];
    state.bullets = [];
    io.emit('state', state);
  });

  socket.on('disconnect', () => {
    if (state.players[socket.id]) {
      delete state.players[socket.id];
      io.emit('state', state);
    }
    if (socket.id === hostSocketId) hostSocketId = null;
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Szerver fut: http://localhost:${PORT}`);
});
