'use strict';
// Pure game logic for one drinking party. No networking in here, so it is easy to test.
//
// Core rule: every kill a tracked player gets adds one shot "on the line".
// When that player dies, they drink everything on the line and the counter resets.

const DEFAULT_RULES = {
  maxShots: 5,        // cap per death (0 = no cap). Please keep a cap.
  sipOnZero: true,    // dying with nothing on the line still costs a sip
  pentaParty: true,   // a tracked player's pentakill makes every other friend drink one
  firstBloodSip: true // giving up first blood costs an extra sip
};

const GAME_IDLE_MS = 2 * 60 * 60 * 1000; // forget games after this long
const SAME_START_S = 60;                  // start-time estimates this close = the same game
const DUP_WINDOW_S = 1.5;           // same kill reported by two friends within this game time = one kill
const LOG_LIMIT = 100;

function norm(id) {
  return String(id || '').trim().toLowerCase();
}

function gameNameOf(id) {
  return norm(id).split('#')[0];
}

class Party {
  constructor(code, now = Date.now) {
    this.code = code;
    this.now = now;
    this.rules = { ...DEFAULT_RULES };
    this.members = new Map(); // norm(riotId) -> member
    this.games = [];          // { key, startedAt, lastSeen, kills: [{killer, victim, time}], seen:Set }
    this.log = [];
  }

  // ---- members -------------------------------------------------------------

  addMember(riotId) {
    const display = String(riotId || '').trim().slice(0, 40);
    if (!display) return null;
    const existing = this.findMember(display);
    if (existing) {
      // upgrade "Bob" to "Bob#EUW" when we learn the tag
      if (!existing.riotId.includes('#') && display.includes('#')) {
        this.members.delete(norm(existing.riotId));
        existing.riotId = display;
        this.members.set(norm(display), existing);
      }
      return existing;
    }
    const m = {
      riotId: display,
      streak: 0,     // kills since last death = shots on the line
      shots: 0,      // total shots drunk
      sips: 0,       // total sips drunk
      kills: 0,
      deaths: 0,
      agents: 0,     // connected agents for this player
      live: null     // { champion, kills, deaths, assists, team, gameTime } from the scoreboard
    };
    this.members.set(norm(display), m);
    return m;
  }

  removeMember(riotId) {
    const m = this.findMember(riotId);
    if (m) this.members.delete(norm(m.riotId));
    return !!m;
  }

  // Matches "Bob#EUW" exactly, or a member added without a tag ("Bob") by game name.
  findMember(riotId) {
    const n = norm(riotId);
    if (!n) return null;
    if (this.members.has(n)) return this.members.get(n);
    const name = gameNameOf(n);
    for (const m of this.members.values()) {
      const mn = norm(m.riotId);
      if (!mn.includes('#') && mn === name) return m;
      if (!n.includes('#') && gameNameOf(mn) === n) return m;
    }
    return null;
  }

  setRules(rules) {
    const r = this.rules;
    if (rules.maxShots !== undefined) {
      const v = Math.floor(Number(rules.maxShots));
      if (Number.isFinite(v) && v >= 0 && v <= 50) r.maxShots = v;
    }
    for (const k of ['sipOnZero', 'pentaParty', 'firstBloodSip']) {
      if (rules[k] !== undefined) r[k] = !!rules[k];
    }
  }

  resetTally() {
    for (const m of this.members.values()) {
      m.streak = m.shots = m.sips = m.kills = m.deaths = 0;
    }
    this.log = [];
    return this.push({ kind: 'reset', text: 'Tally reset. Fresh start, fresh liver.' });
  }

  // ---- games -----------------------------------------------------------------

  // A game is identified by its players (key) plus its rough start time (unix seconds),
  // so a rematch with the same ten players is still a new game.
  touchGame(ref) {
    const { key, startedAt = 0 } = typeof ref === 'string' ? { key: ref } : ref;
    const t = this.now();
    this.games = this.games.filter((g) => t - g.lastSeen < GAME_IDLE_MS);
    let g = this.games.find((x) => x.key === key && Math.abs(x.startedAt - startedAt) <= SAME_START_S);
    const fresh = !g;
    if (fresh) {
      g = { key, startedAt, lastSeen: t, kills: [], seen: new Set() };
      this.games.push(g);
    }
    g.lastSeen = t;
    return { game: g, fresh };
  }

  // gameRef: { key, startedAt } or a plain key string. players: riotIds of everyone in the match. Resets streaks of tracked players in it.
  gameStart(gameRef, players) {
    const { fresh } = this.touchGame(gameRef);
    if (!fresh) return [];
    const tracked = players.map((p) => this.findMember(p)).filter(Boolean);
    for (const m of tracked) m.streak = 0;
    if (!tracked.length) return [];
    return [this.push({
      kind: 'gameStart',
      text: `New game: ${tracked.map((m) => m.riotId).join(', ')}. Streaks reset.`
    })];
  }

  // ev: { kind, time, killer, victim, assisters, streak, acingTeam }
  // Names are riotIds (or raw names for minions/turrets). Returns the log entries created.
  handleEvent(gameRef, ev) {
    const { game } = this.touchGame(gameRef);
    const out = [];

    if (ev.kind === 'ChampionKill') {
      const dup = game.kills.some((k) =>
        norm(k.killer) === norm(ev.killer) &&
        norm(k.victim) === norm(ev.victim) &&
        Math.abs(k.time - ev.time) <= DUP_WINDOW_S);
      if (dup) return out;
      game.kills.push({ killer: ev.killer, victim: ev.victim, time: ev.time });
      if (game.kills.length > 500) game.kills.shift();

      const killer = this.findMember(ev.killer);
      const victim = this.findMember(ev.victim);

      if (killer) {
        killer.kills++;
        killer.streak++;
        out.push(this.push({
          kind: 'kill', who: killer.riotId, streak: killer.streak,
          text: `${killer.riotId} killed ${ev.victim}. ${killer.streak} on the line.`
        }));
      }
      if (victim) {
        victim.deaths++;
        out.push(this.drinkForDeath(victim, ev.killer));
      }
      return out;
    }

    // One-off events: dedupe by kind + rough time.
    const key = `${ev.kind}|${norm(ev.killer)}|${norm(ev.victim)}|${Math.round(ev.time)}`;
    if (game.seen.has(key)) return out;
    game.seen.add(key);

    if (ev.kind === 'FirstBlood' && this.rules.firstBloodSip) {
      // FirstBlood only names the recipient; the victim is the first kill we saw.
      const first = game.kills[0];
      const victim = first && this.findMember(first.victim);
      if (victim) {
        victim.sips++;
        out.push(this.push({
          kind: 'drink', who: victim.riotId, shots: 0, sips: 1,
          text: `${victim.riotId} gave up first blood: +1 sip.`
        }));
      }
    } else if (ev.kind === 'Multikill' && ev.streak >= 5 && this.rules.pentaParty) {
      const hero = this.findMember(ev.killer);
      if (hero) {
        const others = [...this.members.values()].filter((m) => m !== hero);
        for (const m of others) m.shots++;
        out.push(this.push({
          kind: 'penta', who: hero.riotId,
          text: `PENTAKILL by ${hero.riotId}! Everyone else drinks one.`
        }));
      }
    } else if (ev.kind === 'Multikill' && ev.streak >= 2) {
      const hero = this.findMember(ev.killer);
      const names = { 2: 'Double', 3: 'Triple', 4: 'Quadra' };
      if (hero) {
        out.push(this.push({
          kind: 'multikill', who: hero.riotId,
          text: `${names[ev.streak] || 'Multi'} kill by ${hero.riotId}!`
        }));
      }
    } else if (ev.kind === 'GameEnd') {
      out.push(this.push({ kind: 'gameEnd', text: `Game over (${ev.result || 'ended'}).` }));
    }
    return out;
  }

  drinkForDeath(m, killerName) {
    const owed = m.streak;
    m.streak = 0;
    const cap = this.rules.maxShots;
    const shots = cap > 0 ? Math.min(owed, cap) : owed;
    const sips = shots === 0 && this.rules.sipOnZero ? 1 : 0;
    m.shots += shots;
    m.sips += sips;
    let text;
    if (shots > 0) {
      text = `${m.riotId} died to ${killerName}: DRINK ${shots} SHOT${shots > 1 ? 'S' : ''}!`;
      if (owed > shots) text += ` (capped from ${owed})`;
    } else if (sips) {
      text = `${m.riotId} died with nothing on the line: 1 sip.`;
    } else {
      text = `${m.riotId} died with nothing on the line. Lucky.`;
    }
    return this.push({ kind: 'drink', who: m.riotId, shots, sips, owed, text });
  }

  // live scoreboard info from an agent
  updateLive(players, gameTime) {
    for (const p of players) {
      const m = this.findMember(p.riotId);
      if (m) m.live = { champion: p.champion, kills: p.kills, deaths: p.deaths, assists: p.assists, team: p.team, gameTime };
    }
  }

  clearLive(riotIds) {
    for (const id of riotIds) {
      const m = this.findMember(id);
      if (m) m.live = null;
    }
  }

  push(entry) {
    entry.at = this.now();
    this.log.push(entry);
    if (this.log.length > LOG_LIMIT) this.log.shift();
    return entry;
  }

  snapshot() {
    return {
      code: this.code,
      rules: this.rules,
      members: [...this.members.values()].map((m) => ({ ...m, online: m.agents > 0 })),
      log: this.log.slice(-40)
    };
  }
}

module.exports = { Party, DEFAULT_RULES, norm };
