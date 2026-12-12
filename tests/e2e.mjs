// End-to-End-Test: echte Browser mit geladener Extension, lokaler PeerJS-Server statt 0.peerjs.com.
//
//   npm test                 3 Browser im selben Watch Room: Chrome (Anna), Firefox (Ben), Chrome (Cem).
//                            Ohne Firefox übernimmt Chrome Bens Rolle.
//   ONLY=chrome npm test     nur Chrome
//   FIREFOX_BIN=… GECKODRIVER_BIN=… npm test   Firefox/geckodriver explizit angeben
//
// Chrome wird über Playwright gesteuert, Firefox über Selenium + geckodriver.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { ExpressPeerServer } = require('peer');
const express = require('express');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXT = join(ROOT, 'extension');
const FIXTURE = join(ROOT, 'tests', 'fixture');
const DOCS = join(ROOT, 'docs');
const VIDEO = join(FIXTURE, 'video.mp4');
const PEER_PORT = 9123;
const WEB_PORT = 9124;
const ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const PAGE_URL = `${ORIGIN}/`;
const PAGE2_URL = `${ORIGIN}/zwei.html`;
const INVITE_BASE = `${ORIGIN}/invite/`;
const PEER_SERVER = { host: '127.0.0.1', port: PEER_PORT, path: '/', secure: false, config: { iceServers: [] } };
const GECKO_ID = 'watch2gether@hempllll.github.io';
const FIREFOX_IDLE_TIMEOUT_MS = 10000; // Firefox-Standard: 30 s

// ---------- Testvideo + Webserver (Testseite + Einladungsseite) + PeerServer ----------

if (!existsSync(VIDEO)) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=300:size=320x180:rate=15',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', VIDEO]);
}

const web = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split(/[?#]/)[0]);
  const [dir, rel] = path.startsWith('/invite/') ? [DOCS, path.slice('/invite/'.length)] : [FIXTURE, path.slice(1)];
  const file = normalize(join(dir, rel || 'index.html'));
  if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) return res.writeHead(404).end();
  const size = statSync(file).size;
  const type = { mp4: 'video/mp4', png: 'image/png' }[file.split('.').pop()] || 'text/html; charset=utf-8';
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

// ---------- Prozesse einfrieren (simuliert Absturz / plötzlichen Netzausfall) ----------

function processTree(rootPids) {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=']).toString().trim().split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number));
  const all = new Set(rootPids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of rows) if (all.has(ppid) && !all.has(pid)) (all.add(pid), (grew = true));
  }
  return [...all];
}

function pidsMatching(text) {
  try {
    return execFileSync('pgrep', ['-f', '--', text]).toString().trim().split('\n').map(Number).filter(Boolean);
  } catch {
    return [];
  }
}

function signal(pids, sig) {
  for (const pid of pids) {
    try {
      process.kill(pid, sig);
    } catch {
      /* schon weg */
    }
  }
}

// ---------- Browser-Adapter: gleiche Schnittstelle für Chrome und Firefox ----------
// ext(fn, arg)  -> führt fn(arg) in einer Extension-Seite aus (mit chrome.*-APIs)
// page(fn, arg) -> führt fn(arg) im Tab mit dem Video aus
// goto(url)     -> navigiert diesen Tab

async function launchChrome(name) {
  const { chromium } = require('playwright');
  const profile = tempDir('wt-chrome-');
  const ctx = await chromium.launchPersistentContext(profile, {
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

  const videoPage = await ctx.newPage();
  await videoPage.goto(PAGE_URL);
  const ctrlPage = await ctx.newPage();
  await ctrlPage.goto(`chrome-extension://${extId}/popup.html`);

  return setup({
    name,
    browser: 'Chrome',
    ext: (fn, arg) => ctrlPage.evaluate(fn, arg),
    page: (fn, arg) => videoPage.evaluate(fn, arg),
    goto: (url) => videoPage.goto(url),
    pids: () => processTree(pidsMatching(`--user-data-dir=${profile}`)),
    close: () => ctx.close()
  });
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

async function launchFirefox(name, bins) {
  const { Builder } = require('selenium-webdriver');
  const firefox = require('selenium-webdriver/firefox');
  const uuid = crypto.randomUUID();
  const options = new firefox.Options()
    .setBinary(bins.firefox)
    .addArguments('-headless')
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ [GECKO_ID]: uuid }))
    .setPreference('media.autoplay.default', 0)
    .setPreference('media.block-autoplay-until-in-foreground', false)
    .setPreference('media.peerconnection.ice.obfuscate_host_addresses', false)
    .setPreference('media.peerconnection.ice.loopback', true)
    .setPreference('services.settings.server', 'http://127.0.0.1:1/') // keine Remote-Settings-Abfragen
    .setPreference('extensions.background.idle.timeout', FIREFOX_IDLE_TIMEOUT_MS);
  // --allow-system-access: erlaubt, per Browser-Kontext einen Tab mit moz-extension:// zu öffnen.
  const service = new firefox.ServiceBuilder(bins.geckodriver).addArguments('--allow-system-access');
  const d = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();
  const profile = (await d.getCapabilities()).get('moz:profile');

  await d.installAddon(buildXpi(), true);
  await d.get(PAGE_URL);
  const videoHandle = await d.getWindowHandle();
  let ctrlHandle;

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

  // WebDriver darf nicht direkt auf moz-extension:// navigieren -> Tab über den Browser-Kontext öffnen.
  const openCtrlTab = async () => {
    await d.setContext('chrome');
    await d.executeScript(
      'gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });',
      `moz-extension://${uuid}/popup.html`
    );
    await d.setContext('content');
    await until(async () => (ctrlHandle = (await d.getAllWindowHandles()).find((h) => h !== videoHandle)), 'Firefox-Steuertab');
    await until(() => run(ctrlHandle, () => document.readyState === 'complete'), 'Firefox-Steuertab geladen');
  };
  await openCtrlTab();

  return setup({
    name,
    browser: 'Firefox',
    ext: (fn, arg) => run(ctrlHandle, fn, arg),
    page: (fn, arg) => run(videoHandle, fn, arg),
    goto: async (url) => {
      await d.switchTo().window(videoHandle);
      await d.get(url);
    },
    pids: () => processTree(pidsMatching(profile)),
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
  });
}

async function setup(b) {
  await b.ext(
    ({ server, inviteBase }) => chrome.storage.local.set({ peerServer: server, inviteBase }),
    { server: PEER_SERVER, inviteBase: INVITE_BASE }
  );
  await msg(b, { kind: 'set-nickname', nickname: b.name });
  b.label = `${b.name} (${b.browser})`;
  return b;
}

// ---------- Helfer ----------

async function until(fn, what, timeout = 10000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastError = err; // z. B. während einer Navigation
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timeout: ${what}${lastError ? ` (zuletzt: ${lastError.message})` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Nachricht an das Hintergrund-Skript; tabId: 'main' = der Tab mit Video/Einladungsseite.
const msg = (b, message) =>
  b.ext(
    async ({ message, origin }) => {
      if (message.tabId === 'main') {
        const tabs = await chrome.tabs.query({});
        message.tabId = tabs.find((t) => t.url?.startsWith(origin)).id;
      }
      return chrome.runtime.sendMessage(message);
    },
    { message, origin: ORIGIN }
  );

const stateOf = (b) => msg(b, { kind: 'get-state' });
const video = (b) => b.page(() => { const v = document.querySelector('video'); return v && { paused: v.paused, time: v.currentTime, ready: v.readyState >= 1 }; });
const toasts = (b) => b.page(() => [...document.querySelectorAll('[data-wt-toast]')].map((t) => t.textContent));
const names = (s) => s.members.map((m) => m.name).sort().join(',');
const barText = (b) => b.page(() => document.querySelector('[data-wt-bar]')?.shadowRoot.querySelector('.wt').textContent.replace(/\s+/g, ' ') || '');
const clickBar = (b, action) =>
  b.page((a) => {
    const button = document.querySelector('[data-wt-bar]')?.shadowRoot.querySelector(`button[data-action="${a}"]`);
    return button ? (button.click(), true) : false;
  }, action);
const keyOf = (url) => { const u = new URL(url); return u.origin + (u.pathname.replace(/\/+$/, '') || '/'); }; // wie videoKey() außerhalb von YouTube
async function onPage(b, url) {
  await until(async () => (await b.page(() => location.href)) === url, `${b.label} ist auf ${url}`);
  await videoReady(b);
}

async function connected(b, count, timeout) {
  let last;
  try {
    return await until(async () => {
      const s = (last = await stateOf(b));
      return s.status === 'connected' && s.members.length === count ? s : null;
    }, `${b.label}: verbunden mit ${count} im Raum`, timeout);
  } catch (err) {
    const { rooms, ...rest } = last || {};
    err.message += `\n    letzter Zustand: ${JSON.stringify(rest)}`;
    throw err;
  }
}

async function videoReady(b) {
  await until(async () => (await video(b))?.ready, `${b.label}: Video geladen`);
}

async function step(name, fn) {
  process.stdout.write(`  • ${name} … `);
  const t = Date.now();
  await fn();
  console.log(`ok (${((Date.now() - t) / 1000).toFixed(1)} s)`);
}

// Prüft, dass a und b synchron spielen/pausieren.
async function checkSync(from, to) {
  await from.page(() => document.querySelector('video').play());
  await until(async () => !(await video(to)).paused, `${to.label} spielt, nachdem ${from.label} Play drückt`);
  await from.page(() => { const v = document.querySelector('video'); v.pause(); v.currentTime = 100; });
  await until(async () => { const v = await video(to); return v.paused && Math.abs(v.time - 100) < 0.5; }, `${to.label} pausiert bei 100 s`);
}

// ---------- Szenario ----------

async function scenario(anna, ben, cem) {
  console.log(`\nWatch Room mit ${anna.label}, ${ben.label}, ${cem.label}`);
  const everyone = [anna, ben, cem];
  await Promise.all(everyone.map(videoReady));
  let roomId;
  let frozen = null;

  try {
    await step('Anna erstellt den Raum „Filmabend“', async () => {
      await msg(anna, { kind: 'create-room', name: 'Filmabend', tabId: 'main' });
      const s = await connected(anna, 1);
      roomId = s.roomId;
      assert.match(roomId, /^[A-Z2-9]{20}$/);
      assert.equal(s.roomName, 'Filmabend');
      assert.equal(s.rooms[0].id, roomId, 'Raum ist gespeichert');
      assert.equal(s.video, null);
      await until(async () => (await barText(anna)).includes('Noch kein Hauptvideo'), 'Leiste: noch kein Hauptvideo');
    });

    await step('Anna startet das Video -> wird automatisch Hauptvideo, Leiste zeigt es', async () => {
      await anna.page(async () => { const v = document.querySelector('video'); await v.play(); v.pause(); });
      const s = await until(async () => { const s = await stateOf(anna); return s.video ? s : null; }, 'Hauptvideo gesetzt');
      assert.equal(s.video.key, keyOf(PAGE_URL));
      assert.equal(s.video.title, 'Erstes Video');
      await until(async () => (await stateOf(anna)).rooms[0].video?.key === s.video.key, 'Hauptvideo ist im Raum gespeichert');
      await until(async () => (await barText(anna)).includes('Hauptvideo von Filmabend'), 'Leiste: Hauptvideo');
    });

    await step('Ben öffnet den Einladungslink, klickt „Beitreten“ und landet beim Video', async () => {
      const link = await anna.ext(({ base, id }) => inviteLink(base, id, 'Filmabend'), { base: INVITE_BASE, id: roomId });
      await ben.goto(link);
      await until(() => ben.page(() => {
        const b = document.querySelector('#wt-join');
        return b && b.textContent.includes('Filmabend') && (b.click(), true);
      }), 'Beitreten-Button auf der Einladungsseite');
      await onPage(ben, PAGE_URL); // automatisch zum Hauptvideo weitergeleitet
      const s = await connected(ben, 2);
      assert.equal(names(s), 'Anna,Ben');
      assert.equal(s.roomName, 'Filmabend');
      await connected(anna, 2);
    });

    await step('Sync: Anna drückt Play/Pause, Ben folgt (und umgekehrt)', async () => {
      await checkSync(anna, ben);
      await checkSync(ben, anna);
    });

    await step('Hinweis im Video: „Ben hat pausiert“ bei Anna', async () => {
      await ben.page(() => document.querySelector('video').play());
      await until(async () => !(await video(anna)).paused, 'Anna spielt');
      await ben.page(() => document.querySelector('video').pause());
      await until(async () => (await toasts(anna)).some((t) => t === 'Ben hat pausiert'), 'Toast bei Anna');
    });

    await step('Cem tritt per Code bei (klein geschrieben, mit Bindestrichen)', async () => {
      const typed = await cem.ext((id) => formatRoomCode(id).toLowerCase(), roomId);
      const invite = await cem.ext((t) => parseInvite(t), typed);
      assert.equal(invite.roomId, roomId);
      await msg(cem, { kind: 'join-room', roomId: invite.roomId, tabId: 'main' });
      for (const b of everyone) assert.equal(names(await connected(b, 3)), 'Anna,Ben,Cem');
      await until(async () => (await toasts(anna)).some((t) => t === 'Cem ist beigetreten'), 'Toast „Cem ist beigetreten“');
    });

    await step('Ben benennt den Raum um -> bei allen „Kinoabend“, auch gespeichert', async () => {
      await msg(ben, { kind: 'rename-room', roomId, name: 'Kinoabend' });
      for (const b of everyone) {
        await until(async () => {
          const s = await stateOf(b);
          return s.roomName === 'Kinoabend' && s.rooms.find((r) => r.id === roomId)?.name === 'Kinoabend';
        }, `${b.label}: neuer Name`);
      }
    });

    await step('Ben ändert seinen Spitznamen -> „Benny“ bei allen', async () => {
      await msg(ben, { kind: 'set-nickname', nickname: 'Benny' });
      for (const b of everyone) await until(async () => names(await stateOf(b)) === 'Anna,Benny,Cem', `${b.label}: Benny`);
    });

    await step('Ben öffnet ein anderes Video -> Leiste „Nicht das Hauptvideo“, kein Sync', async () => {
      await ben.goto(PAGE2_URL);
      await videoReady(ben);
      await until(async () => (await barText(ben)).includes('Nicht das Hauptvideo'), 'Leiste bei Ben');
      await anna.page(() => document.querySelector('video').play());
      await until(async () => !(await video(cem)).paused, 'Cem (auf dem Hauptvideo) spielt mit');
      await sleep(1500);
      assert.ok((await video(ben)).paused, 'Bens anderes Video wird nicht ferngesteuert');
      await anna.page(() => document.querySelector('video').pause());
      await until(async () => (await video(cem)).paused, 'Cem pausiert');
    });

    await step('Ben klickt „Zum Hauptvideo machen“ -> Anna und Cem bekommen die Anfrage und wechseln', async () => {
      assert.ok(await clickBar(ben, 'set-video'));
      for (const b of everyone) {
        await until(async () => (await stateOf(b)).video?.key === keyOf(PAGE2_URL), `${b.label}: neues Hauptvideo`);
      }
      const s = await stateOf(cem);
      assert.equal(s.video.title, 'Zweites Video');
      assert.equal(s.video.by, 'Benny');
      await until(async () => (await stateOf(cem)).rooms.find((r) => r.id === roomId).video?.key === keyOf(PAGE2_URL), 'bei Cem gespeichert');
      await until(async () => (await barText(anna)).includes('Benny hat „Zweites Video“ als Hauptvideo'), 'Leiste bei Anna');
      await until(async () => (await toasts(anna)).some((t) => t.startsWith('Benny hat ein neues Hauptvideo gewählt')), 'Hinweis bei Anna');
      await until(async () => (await barText(ben)).includes('Hauptvideo von Kinoabend'), 'Leiste bei Ben');
      for (const b of [anna, cem]) {
        assert.ok(await clickBar(b, 'goto-video'), `${b.label}: Wechseln-Button`);
        await onPage(b, PAGE2_URL);
        await until(async () => (await barText(b)).includes('Hauptvideo von Kinoabend'), `${b.label}: Leiste nach dem Wechsel`);
      }
      await checkSync(ben, anna);
      await checkSync(cem, ben);
    });

    const firefoxPeers = everyone.filter((b) => b.withoutExtensionPages);
    if (firefoxPeers.length) {
      await step('Firefox: Raum übersteht die Leerlauf-Grenze des Hintergrund-Skripts', async () => {
        let wrap = () => sleep(FIREFOX_IDLE_TIMEOUT_MS * 2.5);
        for (const b of firefoxPeers) {
          const inner = wrap;
          wrap = () => b.withoutExtensionPages(inner);
        }
        await wrap();
        for (const b of everyone) await connected(b, 3);
        await checkSync(anna, firefoxPeers[0]);
      });
    }

    await step('Host Anna verlässt den Raum -> automatisch neuer Host, Rest bleibt verbunden', async () => {
      assert.equal((await stateOf(anna)).role, 'host');
      await msg(anna, { kind: 'leave' });
      for (const b of [ben, cem]) assert.equal(names(await connected(b, 2, 15000)), 'Benny,Cem');
      const roles = [(await stateOf(ben)).role, (await stateOf(cem)).role].sort();
      assert.deepEqual(roles, ['guest', 'host']);
      for (const b of [ben, cem]) assert.equal((await stateOf(b)).video.key, keyOf(PAGE2_URL), 'Hauptvideo bleibt');
      await checkSync(ben, cem);
    });

    await step('Anna tritt dem gespeicherten Raum wieder bei', async () => {
      const s = await stateOf(anna);
      assert.equal(s.roomId, null);
      assert.equal(s.rooms.find((r) => r.id === roomId)?.name, 'Kinoabend');
      assert.equal(s.rooms.find((r) => r.id === roomId)?.video.key, keyOf(PAGE2_URL), 'Hauptvideo gespeichert');
      await msg(anna, { kind: 'join-room', roomId, tabId: 'main' });
      for (const b of everyone) await connected(b, 3, 15000);
      await checkSync(anna, ben);
    });

    let survivors;
    await step('Host stürzt ab (Prozess eingefroren) -> neuer Host in wenigen Sekunden', async () => {
      const host = (await Promise.all(everyone.map(async (b) => [(await stateOf(b)).role, b]))).find(([r]) => r === 'host')[1];
      survivors = everyone.filter((b) => b !== host);
      frozen = host.pids();
      assert.ok(frozen.length, 'Prozesse des Hosts gefunden');
      signal(frozen, 'SIGSTOP');
      const t = Date.now();
      for (const b of survivors) await connected(b, 2, 20000);
      console.log(`[${host.name} eingefroren, nach ${((Date.now() - t) / 1000).toFixed(1)} s neu verbunden] `);
      for (const b of survivors) assert.equal((await stateOf(b)).video.key, keyOf(PAGE2_URL), 'Hauptvideo bleibt');
      await checkSync(survivors[0], survivors[1]);
    });

    await step('Neu beitreten, während der abgestürzte Host noch seine Adresse blockiert', async () => {
      const [stay, rejoin] = survivors;
      await msg(rejoin, { kind: 'leave' });
      await connected(stay, 1, 15000);
      await msg(rejoin, { kind: 'join-room', roomId, tabId: 'main' });
      await connected(rejoin, 2, 25000);
      await connected(stay, 2, 5000);
      await checkSync(rejoin, stay);
    });

    await step('Neuen Link erzeugen -> alle ziehen mit, alter Code ist ersetzt', async () => {
      const [a, b] = survivors;
      await msg(a, { kind: 'regenerate-link' });
      const sa = await until(async () => { const s = await stateOf(a); return s.roomId !== roomId && s.status === 'connected' && s.members.length === 2 ? s : null; }, 'a im neuen Raum', 20000);
      const sb = await until(async () => { const s = await stateOf(b); return s.roomId === sa.roomId && s.status === 'connected' && s.members.length === 2 ? s : null; }, 'b zieht mit', 20000);
      assert.equal(sb.roomName, 'Kinoabend');
      assert.equal(sb.video.key, keyOf(PAGE2_URL), 'Hauptvideo zieht mit um');
      assert.ok(!sb.rooms.some((r) => r.id === roomId), 'alter Raum ersetzt');
      assert.ok(sb.rooms.some((r) => r.id === sa.roomId), 'neuer Raum gespeichert');
      await checkSync(a, b);
    });

    await step('Raum verlassen und gespeicherten Raum entfernen', async () => {
      const [a] = survivors;
      const id = (await stateOf(a)).roomId;
      await msg(a, { kind: 'leave' });
      assert.equal((await stateOf(a)).status, 'idle');
      await msg(a, { kind: 'remove-room', roomId: id });
      assert.ok(!(await stateOf(a)).rooms.some((r) => r.id === id));
    });

    await step('YouTube-Adressen werden als dasselbe Video erkannt', async () => {
      const keys = await cem.ext((urls) => urls.map(videoKey), [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
        'https://youtu.be/dQw4w9WgXcQ?si=abc',
        'https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1',
        'https://www.youtube.com/shorts/dQw4w9WgXcQ',
        'https://www.youtube.com/watch?v=OTHERvideo1'
      ]);
      assert.deepEqual(keys.slice(0, 4), Array(4).fill('youtube:dQw4w9WgXcQ'));
      assert.equal(keys[4], 'youtube:OTHERvideo1');
    });

    await step('Ungültiger Code wird abgelehnt', async () => {
      assert.equal(await cem.ext((t) => parseInvite(t), 'ABCD-1234'), null);
      assert.equal(await cem.ext((t) => parseInvite(t), 'https://example.org/#x=1'), null);
    });
  } finally {
    if (frozen) signal(frozen, 'SIGKILL');
    // Browser schließen, aber nie daran hängen bleiben (z. B. beim eingefrorenen Host).
    await Promise.all(everyone.map((b) => Promise.race([b.close().catch(() => {}), sleep(10000)])));
  }
}

// ---------- Ablauf ----------

// Notbremse: Der Test soll nie endlos hängen.
setTimeout(() => {
  console.error('\nFEHLGESCHLAGEN: Test hat länger als 8 Minuten gedauert.');
  process.exit(1);
}, 8 * 60 * 1000).unref();

let failed = false;
try {
  const ff = process.env.ONLY === 'chrome' ? null : findFirefox();
  if (!ff && process.env.ONLY !== 'chrome') {
    console.log('(Firefox/geckodriver nicht gefunden – Ben läuft in Chrome. Siehe README.)');
  }
  const [anna, ben, cem] = await Promise.all([
    launchChrome('Anna'),
    ff ? launchFirefox('Ben', ff) : launchChrome('Ben'),
    launchChrome('Cem')
  ]);
  await scenario(anna, ben, cem);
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
