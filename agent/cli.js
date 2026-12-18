#!/usr/bin/env node
'use strict';
// Headless agent: node agent/cli.js --server http://host:3000 --party CODE [--league https://127.0.0.1:2999]

const { Agent, DEFAULT_LEAGUE_URL } = require('./agent');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : process.env[name.toUpperCase()] || fallback;
}

const server = arg('server', 'http://localhost:3000');
const party = arg('party');
const leagueUrl = arg('league', DEFAULT_LEAGUE_URL);

if (!party) {
  console.error('usage: node agent/cli.js --server http://localhost:3000 --party CODE [--league https://127.0.0.1:2999]');
  process.exit(1);
}

const t = () => new Date().toLocaleTimeString();
const agent = new Agent({ server, party, leagueUrl }).start();
agent.on('server', (s) => console.log(`[${t()}] server ${s} (${server}, party ${party})`));
agent.on('status', (s) => console.log(`[${t()}] league: ${s}`));
agent.on('me', (me) => console.log(`[${t()}] you are ${me}`));
agent.on('entry', (e) => { if (['drink', 'penta', 'multikill', 'gameStart'].includes(e.kind)) console.log(`[${t()}] ${e.text}`); });

process.on('SIGINT', () => { agent.stop(); process.exit(0); });
