// End-to-End-Test: zwei Chromium-Instanzen mit geladener Extension,
// lokaler PeerJS-Server statt 0.peerjs.com. Start: npm test
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { ExpressPeerServer } = require('peer');
const express = require('express');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXT = join(ROOT, 'extension');
const FIXTURE = join(ROOT, 'tests', 'fixture');
const VIDEO = join(FIXTURE, 'video.mp4');
const PEER_PORT = 9123;
const WEB_PORT = 9124;

// ---------- Testvideo + Webserver + PeerServer ----------

if (!existsSync(VIDEO)) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=120:size=320x180:rate=15',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', VIDEO]);
}

const web = createServer((req, res) => {
  const file = join(FIXTURE, req.url === '/' ? 'index.html' : req.url.split('?')[0].slice(1));
  if (!file.startsWith(FIXTURE) || !existsSync(file)) return res.writeHead(404).end();
  const size = statSync(file).size;
  const type = file.endsWith('.mp4') ? 'video/mp4' : 'text/html';
  const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': size });
  createReadStream(file).pipe(res);
}).listen(WEB_PORT, '127.0.0.1');

const peerApp = express();
const peerServer = peerApp.listen(PEER_PORT, '127.0.0.1');
peerApp.use('/', ExpressPeerServer(peerServer, { path: '/' }));

// ---------- Helfer ----------

const profiles = [];
async function launch() {
  const dir = mkdtempSync(join(tmpdir(), 'wt-profile-'));
  profiles.push(dir);
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required']
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  await sw.evaluate((port) => chrome.storage.local.set({
    peerServer: { host: '127.0.0.1', port, path: '/', secure: false, config: { iceServers: [] } }
  }), PEER_PORT);
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`);
  await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
  return { ctx, sw, page };
}

const tabIdOf = (sw) => sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1/*' }))[0].id);
const stateOf = (sw) => sw.evaluate(() => getState());
const video = (page) => page.evaluate(() => { const v = document.querySelector('video'); return { paused: v.paused, time: v.currentTime }; });

async function until(fn, what, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timeout: ${what}`);
}

async function step(name, fn) {
  process.stdout.write(`• ${name} … `);
  await fn();
  console.log('ok');
}

// ---------- Test ----------

let failed = false;
try {
  const host = await launch();
  const guest = await launch();
  let code;

  await step('Host startet Session', async () => {
    const tabId = await tabIdOf(host.sw);
    await host.sw.evaluate((id) => startSession(id), tabId);
    const s = await until(async () => { const s = await stateOf(host.sw); return s.status === 'connected' && s.code ? s : null; }, 'Host verbunden');
    code = s.code;
    assert.match(code, /^[A-Z2-9]{8}$/);
  });

  await step('Gast tritt mit Code bei (mit Bindestrich, klein geschrieben)', async () => {
    const tabId = await tabIdOf(guest.sw);
    const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
    await guest.sw.evaluate(([id, c]) => joinSession(id, c), [tabId, typed]);
    await until(async () => (await stateOf(guest.sw)).status === 'connected', 'Gast verbunden');
    await until(async () => (await stateOf(host.sw)).peers === 1, 'Host sieht 1 Freund');
  });

  await step('Host: Play -> Gast spielt', async () => {
    await host.page.evaluate(() => document.querySelector('video').play());
    await until(async () => !(await video(guest.page)).paused, 'Gast spielt');
  });

  await step('Host: Pause + Sprung auf 42 s -> Gast pausiert bei ~42 s', async () => {
    await host.page.evaluate(() => { const v = document.querySelector('video'); v.pause(); v.currentTime = 42; });
    await until(async () => { const v = await video(guest.page); return v.paused && Math.abs(v.time - 42) < 0.5; }, 'Gast bei 42 s pausiert');
  });

  await step('Gast: Sprung auf 10 s + Play -> Host folgt', async () => {
    await guest.page.evaluate(async () => { const v = document.querySelector('video'); v.currentTime = 10; await v.play(); });
    await until(async () => { const v = await video(host.page); return !v.paused && Math.abs(v.time - 10) < 1.5; }, 'Host spielt ab ~10 s');
  });

  await step('Gast-URL des Hosts ist bekannt', async () => {
    const s = await stateOf(guest.sw);
    assert.equal(s.hostUrl, `http://127.0.0.1:${WEB_PORT}/`);
  });

  await step('Heartbeat: Positionen bleiben synchron (< 1,5 s)', async () => {
    await new Promise((r) => setTimeout(r, 4000));
    const [a, b] = [await video(host.page), await video(guest.page)];
    assert.ok(!a.paused && !b.paused, 'beide spielen');
    assert.ok(Math.abs(a.time - b.time) < 1.5, `Abweichung ${Math.abs(a.time - b.time).toFixed(2)} s`);
  });

  await step('Falscher Code -> verständliche Fehlermeldung', async () => {
    const tabId = await tabIdOf(guest.sw);
    await guest.sw.evaluate((id) => joinSession(id, 'ZZZZ-ZZZZ'), tabId);
    const s = await until(async () => { const s = await stateOf(guest.sw); return s.status === 'error' ? s : null; }, 'Fehler');
    assert.match(s.error, /nicht gefunden/);
    await until(async () => (await stateOf(host.sw)).peers === 0, 'Host sieht 0 Freunde');
  });

  await step('Verlassen setzt Zustand zurück', async () => {
    await host.sw.evaluate(() => leaveSession());
    assert.equal((await stateOf(host.sw)).role, null);
  });

  await host.ctx.close();
  await guest.ctx.close();
  console.log('\nAlle Tests bestanden.');
} catch (err) {
  failed = true;
  console.log('FEHLGESCHLAGEN');
  console.error(err);
} finally {
  web.close();
  peerServer.close?.();
  profiles.forEach((d) => rmSync(d, { recursive: true, force: true }));
  process.exit(failed ? 1 : 0);
}
