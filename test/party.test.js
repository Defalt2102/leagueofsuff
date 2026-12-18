'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Party } = require('../server/party');

const kill = (p, killer, victim, time, key = 'g1') => p.handleEvent(key, { kind: 'ChampionKill', killer, victim, time });

test('shots on the line are drunk on death and reset', () => {
  const p = new Party('T');
  p.addMember('Alice#EUW');
  kill(p, 'Alice#EUW', 'Enemy1#BOT', 10);
  kill(p, 'Alice#EUW', 'Enemy2#BOT', 20);
  kill(p, 'Alice#EUW', 'Enemy3#BOT', 30);
  assert.equal(p.findMember('Alice#EUW').streak, 3);
  const [drink] = kill(p, 'Enemy4#BOT', 'Alice#EUW', 40);
  assert.equal(drink.kind, 'drink');
  assert.equal(drink.shots, 3);
  const a = p.findMember('alice#euw');
  assert.equal(a.streak, 0);
  assert.equal(a.shots, 3);
  assert.equal(a.deaths, 1);
});

test('cap and sip-on-zero', () => {
  const p = new Party('T');
  p.addMember('Bob');
  p.setRules({ maxShots: 2 });
  for (let i = 0; i < 4; i++) kill(p, 'Bob#NA1', `E${i}`, i * 10);
  const [d1] = kill(p, 'E9', 'Bob#NA1', 100);
  assert.equal(d1.shots, 2);
  assert.equal(d1.owed, 4);
  const [d2] = kill(p, 'E9', 'Bob#NA1', 200);
  assert.equal(d2.shots, 0);
  assert.equal(d2.sips, 1);
  p.setRules({ sipOnZero: false });
  const [d3] = kill(p, 'E9', 'Bob#NA1', 300);
  assert.equal(d3.sips, 0);
});

test('same kill reported by two agents counts once; untag member matches tagged id', () => {
  const p = new Party('T');
  p.addMember('Cara');
  kill(p, 'Cara#EUW', 'X#1', 50.0);
  kill(p, 'Cara#EUW', 'X#1', 50.4); // second friend's client
  assert.equal(p.findMember('Cara#EUW').streak, 1);
  kill(p, 'Cara#EUW', 'X#1', 90);   // genuinely later kill on same victim
  assert.equal(p.findMember('Cara#EUW').streak, 2);
});

test('friend killing friend (custom game): killer gains, victim drinks', () => {
  const p = new Party('T');
  p.addMember('A#1');
  p.addMember('B#1');
  kill(p, 'B#1', 'Z', 1);
  const out = kill(p, 'A#1', 'B#1', 5);
  assert.equal(out.length, 2);
  assert.equal(p.findMember('A#1').streak, 1);
  assert.equal(p.findMember('B#1').shots, 1);
});

test('gameStart resets streaks only once per game', () => {
  let now = 0;
  const p = new Party('T', () => now);
  p.addMember('A#1');
  p.gameStart('g1', ['A#1']);
  kill(p, 'A#1', 'Z', 1, 'g1');
  assert.equal(p.gameStart('g1', ['A#1']).length, 0); // second agent, same game
  assert.equal(p.findMember('A#1').streak, 1);
  now += 10 * 60 * 1000;
  p.gameStart('g2', ['A#1']);
  assert.equal(p.findMember('A#1').streak, 0);
});

test('pentakill makes everyone else drink; first blood sip', () => {
  const p = new Party('T');
  p.addMember('A#1');
  p.addMember('B#1');
  p.addMember('C#1');
  kill(p, 'Z', 'C#1', 3, 'g');
  const fb2 = p.handleEvent('g', { kind: 'FirstBlood', killer: 'Z', time: 3 });
  assert.equal(fb2[0].sips, 1);
  const out = p.handleEvent('g', { kind: 'Multikill', killer: 'A#1', streak: 5, time: 60 });
  assert.equal(out[0].kind, 'penta');
  assert.equal(p.findMember('B#1').shots, 1);
  assert.equal(p.findMember('A#1').shots, 0);
  assert.equal(p.handleEvent('g', { kind: 'Multikill', killer: 'A#1', streak: 5, time: 60 }).length, 0);
});
