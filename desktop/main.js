'use strict';
// League of Suff desktop app: runs the agent and shows a transparent, click-through overlay
// on top of the game. League must be in Borderless (or Windowed) mode for overlays to show.

const { app, BrowserWindow, ipcMain, globalShortcut, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { Agent } = require('../agent/agent');

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const defaults = { server: 'http://localhost:3000', party: '', leagueUrl: 'https://127.0.0.1:2999', overlay: true, sound: true };

let settings = { ...defaults };
let control = null;
let overlay = null;
let agent = null;
const status = { running: false, server: 'off', league: 'off', me: '' };

function loadSettings() {
  try { settings = { ...defaults, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { /* first run */ }
}
function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

function pushStatus(extra) {
  if (process.env.SUFF_DEBUG) console.log('status', JSON.stringify({ ...status, ...extra }));
  if (control && !control.isDestroyed()) control.webContents.send('status', { ...status, ...extra });
}

function overlayUrl() {
  const q = new URLSearchParams({ party: settings.party, me: status.me, sound: settings.sound ? '1' : '0' });
  return `${settings.server.replace(/\/$/, '')}/overlay.html?${q}`;
}

function openOverlay() {
  if (overlay && !overlay.isDestroyed()) return overlay.loadURL(overlayUrl());
  const { bounds } = screen.getPrimaryDisplay();
  overlay = new BrowserWindow({
    ...bounds,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: { backgroundThrottling: false }
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.setIgnoreMouseEvents(true); // clicks go straight through to the game
  overlay.loadURL(overlayUrl());
  overlay.on('closed', () => { overlay = null; });
}

function closeOverlay() {
  if (overlay && !overlay.isDestroyed()) overlay.close();
  overlay = null;
}

function start(next) {
  settings = { ...settings, ...next, party: String(next.party || '').toUpperCase().replace(/[^A-Z0-9]/g, '') };
  if (!settings.party) return { ok: false, error: 'Enter a party code.' };
  saveSettings();
  stop();
  agent = new Agent({ server: settings.server, party: settings.party, leagueUrl: settings.leagueUrl }).start();
  status.running = true;
  agent.on('server', (s) => { status.server = s; pushStatus(); });
  agent.on('status', (s) => { status.league = s; pushStatus(); });
  agent.on('me', (me) => { status.me = me; pushStatus(); if (overlay) overlay.loadURL(overlayUrl()); });
  agent.on('entry', (e) => pushStatus({ entry: e }));
  if (settings.overlay) openOverlay();
  pushStatus();
  return { ok: true };
}

function stop() {
  if (agent) agent.stop();
  agent = null;
  closeOverlay();
  Object.assign(status, { running: false, server: 'off', league: 'off' });
  pushStatus();
}

app.whenReady().then(() => {
  loadSettings();
  control = new BrowserWindow({
    width: 460,
    height: 640,
    title: 'League of Suff',
    backgroundColor: '#0b0f17',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') }
  });
  control.loadFile(path.join(__dirname, 'control.html'));
  control.on('closed', () => { control = null; app.quit(); });

  ipcMain.handle('get', () => ({ settings, status }));
  ipcMain.handle('start', (_e, next) => start(next));
  ipcMain.handle('stop', () => { stop(); return { ok: true }; });
  ipcMain.handle('toggleOverlay', () => {
    if (overlay) closeOverlay(); else if (agent) openOverlay();
    return !!overlay;
  });

  globalShortcut.register('CommandOrControl+Shift+O', () => {
    if (overlay) closeOverlay(); else if (agent) openOverlay();
  });

  // Smoke test hook: SUFF_SMOKE=party,outfile starts the agent and screenshots the control window.
  if (process.env.SUFF_SMOKE) {
    const [party, out] = process.env.SUFF_SMOKE.split(',');
    control.webContents.once('did-finish-load', () => {
      control.webContents.executeJavaScript(`document.getElementById('party').value=${JSON.stringify(party)};document.getElementById('server').value=${JSON.stringify(process.env.SUFF_SERVER || defaults.server)};document.getElementById('start').click();`);
      setTimeout(async () => {
        console.log('control window says:', await control.webContents.executeJavaScript("document.querySelector('.status').innerText.replace(/\\n/g,' | ')"));
        if (overlay) overlay.hide(); // the fullscreen overlay covers the control window; reveal it for the screenshot
        await new Promise((r) => setTimeout(r, 500));
        const img = await control.webContents.capturePage();
        fs.writeFileSync(out, img.toPNG());
        if (overlay) { overlay.show(); fs.writeFileSync(out.replace(/\.png$/, '-overlay.png'), (await overlay.webContents.capturePage()).toPNG()); }
        app.quit();
      }, Number(process.env.SUFF_SMOKE_MS) || 8000);
    });
  }
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); if (agent) agent.stop(); });
