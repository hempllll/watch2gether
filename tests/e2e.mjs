// End-to-End-Test: echte Browser mit geladener Extension, lokaler PeerJS-Server statt 0.peerjs.com.
//
//   npm test                      Chrome <-> Chrome, und – falls Firefox gefunden wird –
//                                 Firefox <-> Firefox sowie Chrome <-> Firefox
//   FIREFOX_BIN=… GECKODRIVER_BIN=… npm test   Firefox/geckodriver explizit angeben
//   ONLY=chrome npm test          nur Chrome
//
// Chrome wird über Playwright gesteuert, Firefox über Selenium + geckodriver.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { ExpressPeerServer } = require('peer');
const express = require('express');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXT = join(ROOT, 'extension');
const FIXTURE = join(ROOT, 'tests', 'fixture');
const VIDEO = join(FIXTURE, 'video.mp4');
const PEER_PORT = 9123;
const WEB_PORT = 9124;
const PAGE_URL = `http://127.0.0.1:${WEB_PORT}/`;
const PEER_SERVER = { host: '127.0.0.1', port: PEER_PORT, path: '/', secure: false, config: { iceServers: [] } };
const GECKO_ID = 'watch2gether@hempllll.github.io';
const IDLE_TIMEOUT_MS = 10000; // Firefox-Standard: 30 s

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

const tempDirs = [];
const tempDir = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
};

// ---------- Browser-Adapter: gleiche Schnittstelle für Chrome und Firefox ----------
// ext(fn, arg)  -> führt fn(arg) in einer Extension-Seite aus (mit chrome.*-APIs)
// page(fn, arg) -> führt fn(arg) in der Testseite mit dem Video aus

// Wird in einer Extension-Seite ausgeführt: Befehl an den Hintergrund schicken.
const EXT_CALL = async ({ kind, code, pageUrl }) => {
  let tabId;
  if (kind === 'start' || kind === 'join') {
    const tabs = await chrome.tabs.query({});
    tabId = tabs.find((t) => t.url?.startsWith(pageUrl)).id;
  }
  return chrome.runtime.sendMessage({ kind, tabId, code });
};

async function launchChrome() {
  const { chromium } = require('playwright');
  const ctx = await chromium.launchPersistentContext(tempDir('wt-chrome-'), {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebRtcHideLocalIpsWithMdns'
    ]
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const extId = sw.url().split('/')[2];
  await sw.evaluate((s) => chrome.storage.local.set({ peerServer: s }), PEER_SERVER);

  const videoPage = await ctx.newPage();
  await videoPage.goto(PAGE_URL);
  const ctrlPage = await ctx.newPage();
  await ctrlPage.goto(`chrome-extension://${extId}/popup.html`);

  return {
    name: 'Chrome',
    ext: (fn, arg) => ctrlPage.evaluate(fn, arg),
    page: (fn, arg) => videoPage.evaluate(fn, arg),
    close: () => ctx.close()
  };
}

function findFirefox() {
  const fromPath = (bin) => (process.env.PATH || '').split(delimiter).map((d) => join(d, bin)).find(existsSync);
  const firefox = process.env.FIREFOX_BIN || fromPath('firefox');
  const geckodriver = process.env.GECKODRIVER_BIN || fromPath('geckodriver');
  return firefox && geckodriver ? { firefox, geckodriver } : null;
}

let firefoxXpi = null;
function buildXpi() {
  if (!firefoxXpi) {
    firefoxXpi = join(tempDir('wt-xpi-'), 'watch-together.xpi');
    execFileSync('zip', ['-qr', firefoxXpi, '.', '-x', '.*'], { cwd: EXT });
  }
  return firefoxXpi;
}

async function launchFirefox(bins) {
  const { Builder } = require('selenium-webdriver');
  const firefox = require('selenium-webdriver/firefox');
  const uuid = crypto.randomUUID();
  const options = new firefox.Options()
    .setBinary(bins.firefox)
    .addArguments('-headless')
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ [GECKO_ID]: uuid }))
    .setPreference('media.autoplay.default', 0)
    .setPreference('media.autoplay.block-webaudio', false)
    .setPreference('media.block-autoplay-until-in-foreground', false)
    .setPreference('media.peerconnection.ice.obfuscate_host_addresses', false)
    .setPreference('media.peerconnection.ice.loopback', true)
    .setPreference('services.settings.server', 'http://127.0.0.1:1/') // keine Remote-Settings-Abfragen
    .setPreference('extensions.background.idle.timeout', IDLE_TIMEOUT_MS); // Leerlauf-Grenze verkürzen
  // --allow-system-access: erlaubt, per Browser-Kontext einen Tab mit moz-extension:// zu öffnen.
  const service = new firefox.ServiceBuilder(bins.geckodriver).addArguments('--allow-system-access');
  const d = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();

  await d.installAddon(buildXpi(), true);
  await d.get(PAGE_URL);
  const videoHandle = await d.getWindowHandle();
  let ctrlHandle;

  // WebDriver darf nicht direkt auf moz-extension:// navigieren -> Tab über den Browser-Kontext öffnen.
  const openCtrlTab = async () => {
    await d.setContext('chrome');
    await d.executeScript(
      'gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });',
      `moz-extension://${uuid}/popup.html`
    );
    await d.setContext('content');
    await until(async () => (ctrlHandle = (await d.getAllWindowHandles()).find((h) => h !== videoHandle)), 'Firefox-Steuertab');
    await until(() => browser.ext(() => document.readyState === 'complete'), 'Firefox-Steuertab geladen');
  };

  // Funktionen als Quelltext übergeben und asynchron ausführen.
  const run = async (handle, fn, arg) => {
    await d.switchTo().window(handle);
    const res = await d.executeAsyncScript(
      `const done = arguments[arguments.length - 1];
       Promise.resolve((${fn})(arguments[0])).then((v) => done({ ok: v }), (e) => done({ err: String(e) }));`,
      arg
    );
    if (res?.err) throw new Error(res.err);
    return res?.ok;
  };

  const browser = {
    name: 'Firefox',
    ext: (fn, arg) => run(ctrlHandle, fn, arg),
    page: (fn, arg) => run(videoHandle, fn, arg),
    close: () => d.quit(),
    // Offene Extension-Seiten halten das Hintergrund-Skript wach -> für den Leerlauf-Test schließen.
    async withoutExtensionPages(fn) {
      await d.switchTo().window(ctrlHandle);
      await d.close();
      await d.switchTo().window(videoHandle);
      try {
        await fn();
      } finally {
        await openCtrlTab();
      }
    }
  };
  await openCtrlTab();
  await browser.ext((s) => chrome.storage.local.set({ peerServer: s }), PEER_SERVER);
  return browser;
}

// ---------- Helfer ----------

async function until(fn, what, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timeout: ${what}`);
}

const call = (b, kind, extra = {}) => b.ext(EXT_CALL, { kind, pageUrl: PAGE_URL, ...extra });
const stateOf = (b) => call(b, 'get-state');
const video = (b) => b.page(() => { const v = document.querySelector('video'); return { paused: v.paused, time: v.currentTime }; });

async function step(name, fn) {
  process.stdout.write(`  • ${name} … `);
  await fn();
  console.log('ok');
}

// ---------- Szenario ----------

async function scenario(launchHost, launchGuest, { longIdle = false } = {}) {
  const host = await launchHost();
  const guest = await launchGuest();
  console.log(`\n${host.name} (Host) <-> ${guest.name} (Gast)`);
  try {
    await until(() => host.page(() => document.querySelector('video').readyState >= 1), 'Video geladen (Host)');
    await until(() => guest.page(() => document.querySelector('video').readyState >= 1), 'Video geladen (Gast)');
    let code;

    await step('Host startet Session', async () => {
      await call(host, 'start');
      const s = await until(async () => { const s = await stateOf(host); return s.status === 'connected' && s.code ? s : null; }, 'Host verbunden');
      code = s.code;
      assert.match(code, /^[A-Z2-9]{8}$/);
    });

    await step('Gast tritt mit Code bei (mit Bindestrich, klein geschrieben)', async () => {
      await call(guest, 'join', { code: `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase() });
      await until(async () => (await stateOf(guest)).status === 'connected', 'Gast verbunden');
      await until(async () => (await stateOf(host)).peers === 1, 'Host sieht 1 Freund');
    });

    await step('Host: Play -> Gast spielt', async () => {
      await host.page(() => document.querySelector('video').play());
      await until(async () => !(await video(guest)).paused, 'Gast spielt');
    });

    await step('Host: Pause + Sprung auf 42 s -> Gast pausiert bei ~42 s', async () => {
      await host.page(() => { const v = document.querySelector('video'); v.pause(); v.currentTime = 42; });
      await until(async () => { const v = await video(guest); return v.paused && Math.abs(v.time - 42) < 0.5; }, 'Gast bei 42 s pausiert');
    });

    await step('Gast: Sprung auf 10 s + Play -> Host folgt', async () => {
      await guest.page(async () => { const v = document.querySelector('video'); v.currentTime = 10; await v.play(); });
      await until(async () => { const v = await video(host); return !v.paused && Math.abs(v.time - 10) < 1.5; }, 'Host spielt ab ~10 s');
    });

    await step('Gast kennt die URL des Hosts', async () => {
      assert.equal((await stateOf(guest)).hostUrl, PAGE_URL);
    });

    await step('Heartbeat: Positionen bleiben synchron (< 1,5 s)', async () => {
      await new Promise((r) => setTimeout(r, 4000));
      const [a, b] = [await video(host), await video(guest)];
      assert.ok(!a.paused && !b.paused, 'beide spielen');
      assert.ok(Math.abs(a.time - b.time) < 1.5, `Abweichung ${Math.abs(a.time - b.time).toFixed(2)} s`);
    });

    if (longIdle) {
      // Firefox beendet untätige Hintergrund-Skripte (Standard 30 s, hier 10 s) – die Session muss das überleben.
      await step(`Pause ohne Aktion, länger als Firefox' Leerlauf-Grenze -> Verbindung steht noch`, async () => {
        await host.page(() => document.querySelector('video').pause());
        await until(async () => (await video(guest)).paused, 'Gast pausiert');
        const wait = () => new Promise((r) => setTimeout(r, IDLE_TIMEOUT_MS * 2.5));
        await (host.withoutExtensionPages && guest.withoutExtensionPages
          ? host.withoutExtensionPages(() => guest.withoutExtensionPages(wait))
          : wait());
        assert.equal((await stateOf(guest)).status, 'connected');
        assert.equal((await stateOf(host)).peers, 1);
        await guest.page(() => document.querySelector('video').play());
        await until(async () => !(await video(host)).paused, 'Host spielt nach Pause');
      });
    }

    await step('Falscher Code -> verständliche Fehlermeldung', async () => {
      await call(guest, 'join', { code: 'ZZZZ-ZZZZ' });
      const s = await until(async () => { const s = await stateOf(guest); return s.status === 'error' ? s : null; }, 'Fehler');
      assert.match(s.error, /nicht gefunden/);
      await until(async () => (await stateOf(host)).peers === 0, 'Host sieht 0 Freunde');
    });

    await step('Verlassen setzt Zustand zurück', async () => {
      await call(host, 'leave');
      assert.equal((await stateOf(host)).role, null);
    });
  } finally {
    await host.close().catch(() => {});
    await guest.close().catch(() => {});
  }
}

// ---------- Ablauf ----------

let failed = false;
try {
  const ff = process.env.ONLY === 'chrome' ? null : findFirefox();
  const launchFF = () => launchFirefox(ff);

  if (process.env.ONLY !== 'firefox') await scenario(launchChrome, launchChrome);
  if (ff) {
    await scenario(launchFF, launchFF, { longIdle: true });
    await scenario(launchChrome, launchFF);
  } else if (process.env.ONLY !== 'chrome') {
    console.log('\n(Firefox/geckodriver nicht gefunden – Firefox-Tests übersprungen. Siehe README.)');
  }
  console.log('\nAlle Tests bestanden.');
} catch (err) {
  failed = true;
  console.log('FEHLGESCHLAGEN');
  console.error(err);
} finally {
  web.close();
  peerServer.close();
  tempDirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  process.exit(failed ? 1 : 0);
}
