'use strict';
// Full pipeline: mock League API -> agent -> party server -> a viewer socket.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const WebSocket = require('ws');
const { createServer } = require('../server');
const { createMock } = require('../mock/mock-league');
const { Agent } = require('../agent/agent');

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(30); }
  throw new Error('timed out');
}

test('kills in the mock game turn into drink calls for viewers', async () => {
  const { server } = createServer();
  const serverPort = await listen(server);

  const mock = createMock({ friends: ['Alice#EUW', 'Bob#EUW'], me: 'Alice#EUW', autoSeconds: 0, speed: 1 });
  const mockServer = http.createServer(mock.handler);
  const mockPort = await listen(mockServer);

  const viewer = new WebSocket(`ws://127.0.0.1:${serverPort}/ws`);
  const events = [];
  let state = null;
  viewer.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type === 'event') events.push(m.entry);
    if (m.type === 'state') state = m.state;
  });
  await new Promise((r) => viewer.on('open', r));
  viewer.send(JSON.stringify({ type: 'hello', role: 'viewer', party: 'TEST' }));
  viewer.send(JSON.stringify({ type: 'addMember', riotId: 'Bob#EUW' }));

  // two agents in the same game (Alice's and Bob's PCs) -> events must not double count
  const agentA = new Agent({ server: `http://127.0.0.1:${serverPort}`, party: 'test', leagueUrl: `http://127.0.0.1:${mockPort}`, pollMs: 50, liveEveryMs: 50 }).start();
  const agentB = new Agent({ server: `http://127.0.0.1:${serverPort}`, party: 'test', leagueUrl: `http://127.0.0.1:${mockPort}`, pollMs: 70, liveEveryMs: 50 }).start();

  try {
    await until(() => state && state.members.some((m) => m.riotId === 'Alice#EUW' && m.online));

    mock.kill('Alice', 'enemy:1');
    mock.kill('Alice', 'enemy:2');
    mock.kill('Bob', 'enemy:3');
    await until(() => state.members.find((m) => m.riotId === 'Alice#EUW').streak === 2);
    mock.kill('enemy:4', 'Alice');

    const drink = await until(() => events.find((e) => e.kind === 'drink' && e.who === 'Alice#EUW'));
    assert.equal(drink.shots, 2);
    await wait(300); // let the slower agent report the same events
    const alice = state.members.find((m) => m.riotId === 'Alice#EUW');
    const bob = state.members.find((m) => m.riotId === 'Bob#EUW');
    assert.equal(alice.shots, 2);
    assert.equal(alice.streak, 0);
    assert.equal(bob.streak, 1);
    assert.equal(events.filter((e) => e.kind === 'drink').length, 1);
    assert.ok(alice.live && alice.live.champion, 'live scoreboard data arrives');

    // next game (new opponents) -> streaks reset
    mock.restart();
    await until(() => state.members.find((m) => m.riotId === 'Bob#EUW').streak === 0);
  } finally {
    agentA.stop();
    agentB.stop();
    viewer.close();
    mock.stop();
    mockServer.close();
    server.close();
  }
});
