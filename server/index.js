'use strict';
// Party server: serves the dashboard + overlay pages and relays game events between friends.
//   node server/index.js            (PORT env var, default 3000)

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Party } = require('./party');

const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

function cleanCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function createServer() {
  const parties = new Map(); // code -> { party, sockets:Set }

  function room(code) {
    let r = parties.get(code);
    if (!r) {
      r = { party: new Party(code), sockets: new Set() };
      parties.set(code, r);
    }
    return r;
  }

  function broadcast(r, msg) {
    const data = JSON.stringify(msg);
    for (const ws of r.sockets) if (ws.readyState === 1) ws.send(data);
  }

  function publish(r, entries) {
    for (const e of entries) broadcast(r, { type: 'event', entry: e });
    broadcast(r, { type: 'state', state: r.party.snapshot() });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, parties: parties.size }));
    }
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    file = path.normalize(path.join(PUBLIC, file));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(buf);
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });

  wss.on('connection', (ws) => {
    let r = null;
    let role = 'viewer';
    let agentPlayer = null;

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'hello') {
        const code = cleanCode(msg.party);
        if (!code || r) return;
        r = room(code);
        r.sockets.add(ws);
        role = msg.role === 'agent' ? 'agent' : 'viewer';
        ws.send(JSON.stringify({ type: 'state', state: r.party.snapshot() }));
        return;
      }
      if (!r) return;
      const p = r.party;

      switch (msg.type) {
        // ---- from agents ----
        case 'player': { // the agent learned who is playing on its PC
          if (role !== 'agent' || !msg.riotId) return;
          if (agentPlayer && agentPlayer !== p.findMember(msg.riotId)) agentPlayer.agents--;
          const m = p.addMember(msg.riotId);
          if (m && m !== agentPlayer) { m.agents++; agentPlayer = m; }
          return publish(r, []);
        }
        case 'gameStart':
          if (role !== 'agent' || !Array.isArray(msg.players)) return;
          return publish(r, p.gameStart(gameRef(msg), msg.players.map(String)));
        case 'gameEvent':
          if (role !== 'agent' || !msg.event) return;
          return publish(r, p.handleEvent(gameRef(msg), sanitizeEvent(msg.event)));
        case 'live':
          if (role !== 'agent' || !Array.isArray(msg.players)) return;
          p.updateLive(msg.players.slice(0, 10), Number(msg.gameTime) || 0);
          return broadcast(r, { type: 'state', state: p.snapshot() });
        case 'gameOver':
          if (role !== 'agent' || !Array.isArray(msg.players)) return;
          p.clearLive(msg.players.map(String));
          return publish(r, []);

        // ---- from dashboards ----
        case 'addMember':
          p.addMember(msg.riotId);
          return publish(r, []);
        case 'removeMember':
          p.removeMember(msg.riotId);
          return publish(r, []);
        case 'setRules':
          p.setRules(msg.rules || {});
          return publish(r, []);
        case 'resetTally':
          return publish(r, [p.resetTally()]);
      }
    });

    ws.on('close', () => {
      if (!r) return;
      r.sockets.delete(ws);
      if (agentPlayer) { agentPlayer.agents--; agentPlayer.live = null; publish(r, []); }
    });
  });

  const ping = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  server.on('close', () => clearInterval(ping));

  return { server, wss, parties };
}

function gameRef(msg) {
  // start time on the server's clock: now minus the in-game clock the agent just read
  return { key: String(msg.gameKey).slice(0, 64), startedAt: Date.now() / 1000 - (Number(msg.gameTime) || 0) };
}

function sanitizeEvent(e) {
  const s = (v) => (v == null ? '' : String(v).slice(0, 60));
  return {
    kind: s(e.kind),
    time: Number(e.time) || 0,
    killer: s(e.killer),
    victim: s(e.victim),
    assisters: Array.isArray(e.assisters) ? e.assisters.slice(0, 5).map(s) : [],
    streak: Number(e.streak) || 0,
    result: s(e.result)
  };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createServer();
  server.listen(port, () => {
    console.log(`League of Suff server on http://localhost:${port}`);
    console.log(`  dashboard: http://localhost:${port}/?party=CODE`);
    console.log(`  overlay:   http://localhost:${port}/overlay.html?party=CODE`);
  });
}

module.exports = { createServer };
