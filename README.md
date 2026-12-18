# League of Suff 🍻

A synced drinking game for League of Legends, with an in-game overlay.

**The rule:** every kill puts a shot *on the line*. When you die, you drink everything on the line, and your count resets.

House rules you can toggle from the dashboard:

- max shots per death (default 5)
- a sip for dying with nothing on the line
- a sip for giving up first blood
- a pentakill makes everyone else drink

## How it works

```
 your PC                                   party server              everyone
┌──────────────────────────┐   websocket  ┌──────────────┐  websocket  ┌──────────────────┐
│ League game client       │              │ rooms + rules│             │ dashboard (web)  │
│  127.0.0.1:2999 (local)  │──► agent ───►│ dedupe kills │────────────►│ overlay (desktop │
│  Live Client Data API    │              │ count shots  │             │  app / OBS)      │
└──────────────────────────┘              └──────────────┘             └──────────────────┘
```

- **Agent** (`agent/`): polls League's official [Live Client Data API](https://developer.riotgames.com/docs/lol#game-client-api) once a second. It needs no API key, reads no game memory, and works fine alongside Vanguard. It forwards kill, multikill, first-blood and game-end events.
- **Server** (`server/`): holds party rooms and applies the rules. Each game is identified by its 10 players plus its start time. The server dedupes kills, so several friends in the same match can all run the agent without double counting.
- **Dashboard** (`public/index.html`): lets you manage friends and rules, and shows the live feed, the shots on the line, and the totals.
- **Overlay** (`public/overlay.html`): a transparent page that shows drink calls and a small tally.
- **Desktop app** (`desktop/`): an Electron app that runs the agent and shows the overlay as a click-through, always-on-top window over the game.
- **Mock League** (`mock/`): a fake Live Client API that simulates a match, so you can try everything without launching League.

One agent can see every player in its match. So if all your friends are in the same game, one running agent is enough. Friends playing in *other* games need their own agent.

## Quick start (try it without League)

```bash
npm install
```

```bash
npm start
```

```bash
npm run mock -- --players "Alice#EUW,Bob#EUW,Cara#EUW" --auto 2
```

```bash
npm run agent -- --server http://localhost:3000 --party DEMO
```

Then open http://localhost:3000/?party=DEMO. Add `Bob#EUW` and `Cara#EUW` as drinkers and watch the shots roll in. The overlay preview, with a fake game backdrop, is at http://localhost:3000/overlay.html?party=DEMO&preview=1.

The mock serves HTTPS on port 2999 with a self-signed certificate, exactly like the real client, so the agent runs with its default settings.

## Playing for real

1. **Host the server** somewhere all friends can reach. Any Node 18+ host works (Render, Fly.io, Railway, a VPS, or your PC through Tailscale or port forwarding). Run `npm start`; it listens on `PORT`, defaulting to 3000.
2. **Everyone runs the desktop app** on the PC they play League on:
   ```bash
   npm install
   ```
   ```bash
   cd desktop && npm install && npm start
   ```
   Enter the server URL and party code, then click Start. Your Riot ID is detected once you load into a match.
3. **Set League to Borderless** (Settings → Video → Window Mode). Overlays can't draw over exclusive fullscreen. Press `Ctrl+Shift+O` to toggle the overlay.
4. Open the dashboard on a phone or second screen to add friends who aren't running an agent, and to tweak the rules.

If you'd rather not use Electron, run the headless agent (`npm run agent -- --server … --party …`) and add the overlay URL as an OBS browser source, or just keep the dashboard open on a second screen.

## Tests

```bash
npm test
```

Unit tests cover the rules, the cap, sips, dedupe, game resets and pentakills. An end-to-end test runs the mock game, two agents, the server and a viewer.

## Known limitations

- Party state lives in memory, so restarting the server wipes the tally. A running agent replays the current game when it reconnects.
- Tracking starts when someone is added. Kills from before they joined the party aren't counted.
- The desktop app has been smoke-tested on Linux only. Behaviour on Windows over a real League client still needs a try.
- Event names from the Live Client API are mapped to Riot IDs using the player list, which handles both old summoner names and `GameName#TAG`.

Drink responsibly. Keep the shot cap on, use water as a valid "shot", and don't drive.
