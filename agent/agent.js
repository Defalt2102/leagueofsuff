'use strict';
// The agent runs on each player's PC. It polls League's official Live Client Data API
// (https://127.0.0.1:2999, only up while you are in a match) and forwards kill events
// to the party server. It never reads game memory.

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const WebSocket = require('ws');

const DEFAULT_LEAGUE_URL = 'https://127.0.0.1:2999';
const FORWARDED = new Set(['ChampionKill', 'Multikill', 'FirstBlood', 'Ace', 'GameEnd']);

// League serves a self-signed cert on localhost; only skip verification for that host.
const insecureLocal = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

function getJson(url, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const local = ['127.0.0.1', 'localhost'].includes(u.hostname);
    const req = lib.get(u, { agent: u.protocol === 'https:' && local ? insecureLocal : undefined, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode }));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function riotIdOf(p) {
  if (p.riotId) return p.riotId;
  if (p.riotIdGameName) return p.riotIdTagLine ? `${p.riotIdGameName}#${p.riotIdTagLine}` : p.riotIdGameName;
  return p.summonerName || '';
}

// Turns one allgamedata response into a compact view the rest of the agent uses.
function parseGame(data) {
  const players = (data.allPlayers || []).map((p) => ({
    riotId: riotIdOf(p),
    names: [p.riotId, p.riotIdGameName, p.summonerName].filter(Boolean),
    champion: p.championName,
    team: p.team,
    kills: p.scores?.kills ?? 0,
    deaths: p.scores?.deaths ?? 0,
    assists: p.scores?.assists ?? 0
  }));
  // Event names are usually the game name without a tag; map every known alias to the riotId.
  const alias = new Map();
  for (const p of players) for (const n of p.names) alias.set(n.toLowerCase(), p.riotId);
  const resolve = (n) => (n ? alias.get(String(n).toLowerCase()) || String(n) : '');

  const ids = players.map((p) => p.riotId).sort();
  const gameKey = crypto.createHash('sha1').update(ids.join('|')).digest('hex').slice(0, 16);
  const me = data.activePlayer ? riotIdOf(data.activePlayer) : '';
  const events = (data.events?.Events || []).map((e) => ({
    id: e.EventID,
    kind: e.EventName,
    time: e.EventTime,
    killer: resolve(e.KillerName || e.Recipient || e.Acer),
    victim: resolve(e.VictimName),
    assisters: (e.Assisters || []).map(resolve),
    streak: e.KillStreak || 0,
    result: e.Result || ''
  }));
  return { gameKey, me: resolve(me) || me, players, events, gameTime: data.gameData?.gameTime ?? 0 };
}

class Agent extends EventEmitter {
  constructor({ server, party, leagueUrl = DEFAULT_LEAGUE_URL, pollMs = 1000, liveEveryMs = 3000 }) {
    super();
    this.serverUrl = server.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
    this.party = party;
    this.leagueUrl = leagueUrl.replace(/\/$/, '');
    this.pollMs = pollMs;
    this.liveEveryMs = liveEveryMs;
    this.ws = null;
    this.stopped = false;
    this.game = null;          // { gameKey, sent: count of events forwarded, lastGameTime }
    this.me = null;
    this.lastLive = 0;
    this.status = 'starting';
    this.backoff = 500;
  }

  start() {
    this.connect();
    this.loop();
    return this;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.pollTimer);
    clearTimeout(this.reconnectTimer);
    if (this.ws) this.ws.close();
  }

  setStatus(s) {
    if (s !== this.status) { this.status = s; this.emit('status', s); }
  }

  // ---- uplink -------------------------------------------------------------------

  connect() {
    if (this.stopped) return;
    const ws = new WebSocket(this.serverUrl);
    this.ws = ws;
    ws.on('open', () => {
      this.backoff = 500;
      this.emit('server', 'connected');
      ws.send(JSON.stringify({ type: 'hello', role: 'agent', party: this.party }));
      if (this.me) ws.send(JSON.stringify({ type: 'player', riotId: this.me }));
      // Instead of flushing stale queued messages, replay the current game; the server dedupes.
      if (this.game) { this.game.sent = 0; this.game.announced = false; }
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'event') this.emit('entry', msg.entry);
      } catch { /* ignore */ }
    });
    ws.on('close', () => {
      this.emit('server', 'disconnected');
      if (this.stopped) return;
      this.reconnectTimer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 10000);
    });
    ws.on('error', () => { /* close follows */ });
  }

  send(msg) {
    const data = JSON.stringify(msg);
    // While disconnected messages are dropped: the game is replayed on reconnect.
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
  }

  // ---- League polling -------------------------------------------------------------

  async loop() {
    if (this.stopped) return;
    try {
      const data = await getJson(`${this.leagueUrl}/liveclientdata/allgamedata`);
      this.onGameData(data);
    } catch (err) {
      // Connection refused = no game running. 404 = loading screen.
      if (this.game) this.endGame();
      this.setStatus(err.status === 404 ? 'loading' : 'waiting for game');
    }
    this.pollTimer = setTimeout(() => this.loop(), this.pollMs);
  }

  onGameData(data) {
    const g = parseGame(data);
    if (!g.players.length) { this.setStatus('loading'); return; }

    if (g.me && g.me !== this.me) {
      this.me = g.me;
      this.send({ type: 'player', riotId: g.me });
      this.emit('me', g.me);
    }

    // New players, the clock went backwards or the event list shrank: it's a new game.
    const newGame = !this.game || this.game.gameKey !== g.gameKey ||
      g.gameTime + 5 < this.game.lastGameTime || g.events.length < this.game.sent;
    if (newGame) {
      if (this.game) this.endGame();
      this.game = { gameKey: g.gameKey, sent: 0, lastGameTime: 0, players: g.players.map((p) => p.riotId), announced: false };
    }
    // The server turns gameTime into a start time with its own clock, so friends' PC clocks don't matter.
    const ref = { gameKey: g.gameKey, gameTime: g.gameTime };
    if (!this.game.announced) {
      this.send({ type: 'gameStart', ...ref, players: this.game.players });
      this.game.announced = true;
    }
    this.game.lastGameTime = g.gameTime;
    this.setStatus('in game');

    // Forward only events we have not sent yet (event list only grows during a game).
    const fresh = g.events.slice(this.game.sent);
    this.game.sent = g.events.length;
    for (const e of fresh) {
      if (!FORWARDED.has(e.kind)) continue;
      this.send({ type: 'gameEvent', ...ref, event: e });
      this.emit('gameEvent', e);
    }

    const now = Date.now();
    if (now - this.lastLive >= this.liveEveryMs) {
      this.lastLive = now;
      this.send({
        type: 'live',
        gameTime: g.gameTime,
        players: g.players.map(({ riotId, champion, team, kills, deaths, assists }) => ({ riotId, champion, team, kills, deaths, assists }))
      });
    }
  }

  endGame() {
    this.send({ type: 'gameOver', players: this.game.players });
    this.game = null;
  }
}

module.exports = { Agent, parseGame, getJson, DEFAULT_LEAGUE_URL };
