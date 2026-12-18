#!/usr/bin/env node
'use strict';
// Fake League Live Client Data API for testing without the game.
// Serves the same shape as https://127.0.0.1:2999/liveclientdata/allgamedata and simulates a match.
//
//   node mock/mock-league.js --players "Alice#EUW,Bob#EUW,Cara#EUW" [--me Alice#EUW]
//        [--port 2999] [--http] [--speed 1] [--auto 4] [--seed 42]
//
// Control endpoints (for tests / manual chaos):
//   POST /mock/kill?killer=Alice&victim=enemy:2  (game names without the tag; enemy:N = Nth opponent)
//   POST /mock/restart                            start a fresh game
//   POST /mock/end                                stop serving (like the game closing)

const https = require('https');
const http = require('http');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

const CHAMPS = ['Ahri', 'Garen', 'Jinx', 'Thresh', 'Lee Sin', 'Lux', 'Darius', 'Ezreal', 'Leona', 'Yasuo', 'Annie', 'Vi'];

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function createMock({ friends, me, speed = 1, autoSeconds = 4, seed = Date.now() }) {
  const rand = rng(seed);
  let game;

  function newGame() {
    // fresh opponents every game, like matchmaking
    const pool = ['Feeder', 'Tilted', 'JungleDiff', 'NoFlash', 'Inting', 'AfkAndy', 'Baron', 'Cannon', 'Wardless', 'OneTrick', 'TowerHug', 'Smurf'];
    const shuffled = pool.map((n) => [rand(), n]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const enemies = shuffled.slice(0, 5).map((n, i) => `${n}${Math.floor(rand() * 90) + 10}`);
    const allies = friends.slice(0, 5);
    let b = 1;
    while (allies.length < 5) allies.push(`Ally${b++}#BOT`);
    const players = [...allies.map((id) => ({ id, team: 'ORDER' })), ...enemies.map((n) => ({ id: `${n}#BOT`, team: 'CHAOS' }))]
      .map((p, i) => {
        const [gameName, tag] = p.id.split('#');
        return { ...p, gameName, tag: tag || 'BOT', champion: CHAMPS[i % CHAMPS.length], kills: 0, deaths: 0, assists: 0, deadUntil: 0, recent: [] };
      });
    game = { started: Date.now(), players, events: [{ EventID: 0, EventName: 'GameStart', EventTime: 0.03 }], ended: false, aced: { ORDER: 0, CHAOS: 0 } };
  }

  const gameTime = () => ((Date.now() - game.started) / 1000) * speed;
  const byName = (n) => {
    const m = /^enemy:(\d)$/i.exec(String(n));
    if (m) return game.players.filter((p) => p.team === 'CHAOS')[Number(m[1]) - 1];
    return game.players.find((p) => p.gameName.toLowerCase() === String(n).split('#')[0].toLowerCase());
  };
  const push = (e) => game.events.push({ EventID: game.events.length, EventTime: +gameTime().toFixed(2), ...e });

  function kill(killer, victim) {
    const t = gameTime();
    if (!killer || !victim || killer.team === victim.team) return false;
    killer.kills++;
    victim.deaths++;
    victim.deadUntil = t + 10 + victim.deaths * 3;
    const mates = game.players.filter((p) => p.team === killer.team && p !== killer);
    const assisters = mates.filter(() => rand() < 0.35);
    assisters.forEach((a) => a.assists++);
    push({ EventName: 'ChampionKill', KillerName: killer.gameName, VictimName: victim.gameName, Assisters: assisters.map((a) => a.gameName) });
    if (game.events.filter((e) => e.EventName === 'ChampionKill').length === 1) push({ EventName: 'FirstBlood', Recipient: killer.gameName });
    killer.recent = killer.recent.filter((x) => t - x < 10);
    killer.recent.push(t);
    if (killer.recent.length >= 2) push({ EventName: 'Multikill', KillerName: killer.gameName, KillStreak: Math.min(killer.recent.length, 5) });
    const enemiesAlive = game.players.filter((p) => p.team === victim.team && p.deadUntil <= t);
    if (!enemiesAlive.length && t - game.aced[victim.team] > 30) {
      game.aced[victim.team] = t;
      push({ EventName: 'Ace', Acer: killer.gameName, AcingTeam: killer.team });
    }
    return true;
  }

  function randomKill() {
    const t = gameTime();
    const alive = game.players.filter((p) => p.deadUntil <= t);
    const killer = alive[Math.floor(rand() * alive.length)];
    if (!killer) return;
    const targets = alive.filter((p) => p.team !== killer.team);
    kill(killer, targets[Math.floor(rand() * targets.length)]);
  }

  function snapshot() {
    const t = gameTime();
    const toPlayer = (p) => ({
      championName: p.champion,
      rawChampionName: `game_character_displayname_${p.champion}`,
      isBot: false,
      isDead: p.deadUntil > t,
      respawnTimer: Math.max(0, p.deadUntil - t),
      level: Math.min(18, 1 + Math.floor(t / 90)),
      position: '',
      items: [],
      riotId: `${p.gameName}#${p.tag}`,
      riotIdGameName: p.gameName,
      riotIdTagLine: p.tag,
      summonerName: `${p.gameName}#${p.tag}`,
      scores: { kills: p.kills, deaths: p.deaths, assists: p.assists, creepScore: Math.floor(t / 10), wardScore: 0 },
      team: p.team
    });
    const active = byName(me) || game.players[0];
    return {
      activePlayer: { riotId: `${active.gameName}#${active.tag}`, riotIdGameName: active.gameName, riotIdTagLine: active.tag, summonerName: `${active.gameName}#${active.tag}`, level: 1, currentGold: 500 },
      allPlayers: game.players.map(toPlayer),
      events: { Events: game.events },
      gameData: { gameMode: 'CLASSIC', gameTime: t, mapName: 'Map11', mapNumber: 11, mapTerrain: 'Default' }
    };
  }

  newGame();
  let timer = null;
  if (autoSeconds > 0) timer = setInterval(() => { if (!game.ended) randomKill(); }, autoSeconds * 1000);

  function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/mock/kill' && req.method === 'POST') {
      const ok = kill(byName(url.searchParams.get('killer')), byName(url.searchParams.get('victim')));
      return json(ok ? 200 : 400, { ok });
    }
    if (url.pathname === '/mock/restart' && req.method === 'POST') { newGame(); return json(200, { ok: true }); }
    if (url.pathname === '/mock/end' && req.method === 'POST') { game.ended = true; return json(200, { ok: true }); }
    if (game.ended) { req.socket.destroy(); return; } // behave like the API being gone
    const snap = snapshot();
    if (url.pathname === '/liveclientdata/allgamedata') return json(200, snap);
    if (url.pathname === '/liveclientdata/eventdata') return json(200, snap.events);
    if (url.pathname === '/liveclientdata/playerlist') return json(200, snap.allPlayers);
    if (url.pathname === '/liveclientdata/activeplayer') return json(200, snap.activePlayer);
    return json(404, { errorCode: 'RESOURCE_NOT_FOUND' });
  }

  return { handler, kill: (a, b) => kill(byName(a), byName(b)), restart: newGame, stop: () => clearInterval(timer), get game() { return game; } };
}

async function main() {
  const friends = (arg('players', 'Alice#EUW,Bob#EUW,Cara#EUW')).split(',').map((s) => s.trim()).filter(Boolean);
  const mock = createMock({
    friends,
    me: arg('me', friends[0]),
    speed: Number(arg('speed', 1)),
    autoSeconds: Number(arg('auto', 4)),
    seed: Number(arg('seed', Date.now()))
  });
  const port = Number(arg('port', 2999));
  let server;
  if (flag('http')) {
    server = http.createServer(mock.handler);
  } else {
    const selfsigned = require('selfsigned');
    const pems = await selfsigned.generate([{ name: 'commonName', value: '127.0.0.1' }], { days: 30, keySize: 2048 });
    server = https.createServer({ key: pems.private, cert: pems.cert }, mock.handler);
  }
  server.listen(port, '127.0.0.1', () => {
    console.log(`Mock League API on ${flag('http') ? 'http' : 'https'}://127.0.0.1:${port}/liveclientdata/allgamedata`);
    console.log(`Friends in this game: ${friends.join(', ')} (active player: ${arg('me', friends[0])})`);
  });
}

if (require.main === module) main();

module.exports = { createMock };
