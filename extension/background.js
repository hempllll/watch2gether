// Hintergrund-Skript (Chrome: Service Worker, Firefox: Event Page).
// Hält den Session-Zustand und leitet Nachrichten weiter zwischen Popup,
// Content-Script (im Video-Tab) und der WebRTC-Schicht (rtc.js).

const IDLE = {
  role: null, // 'host' | 'guest' | null
  code: null, // Session-Code, z. B. "K7QF2M9X"
  tabId: null, // Tab, in dem die Session läuft
  status: 'idle', // 'idle' | 'connecting' | 'connected' | 'error'
  peers: 0, // Host: Anzahl verbundener Freunde
  error: null,
  hostUrl: null // Gast: Seite, die der Host gerade schaut
};

async function getState() {
  const { wt } = await chrome.storage.session.get('wt');
  return { ...IDLE, ...wt };
}

async function setState(patch) {
  const next = { ...(await getState()), ...patch };
  await chrome.storage.session.set({ wt: next });
  return next;
}

// ---------- WebRTC-Transport ----------
// Chrome: Service Worker ohne WebRTC -> PeerJS läuft in einem Offscreen-Dokument.
// Firefox: Hintergrund-Skript ist eine Event Page mit WebRTC -> PeerJS läuft direkt hier
//          (rtc.js und PeerJS werden über "background.scripts" im Manifest mitgeladen).

const USE_OFFSCREEN = typeof chrome.offscreen !== 'undefined';
let localRtc = null;

function getLocalRtc() {
  // Gleiche Nachrichtenform wie aus dem Offscreen-Dokument, damit handle() beides gleich behandelt.
  localRtc ??= createRtc({
    onStatus: (patch) => handle({ from: 'offscreen', kind: 'status', ...patch }, {}),
    onRemote: (msg) => handle({ from: 'offscreen', kind: 'remote', msg }, {}),
    onNeedState: (reason) => handle({ from: 'offscreen', kind: 'need-state', reason }, {})
  });
  return localRtc;
}

let creatingOffscreen = null;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) return;
  creatingOffscreen ??= chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['WEB_RTC'],
    justification: 'Peer-to-Peer-Verbindung zu Freunden, um Play/Pause/Position zu synchronisieren.'
  });
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function stopRtc() {
  if (!USE_OFFSCREEN) {
    localRtc?.leave();
    return;
  }
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) await chrome.offscreen.closeDocument();
}

async function toRtc(message) {
  if (!USE_OFFSCREEN) {
    const rtc = getLocalRtc();
    if (message.cmd === 'host') rtc.host(message.server);
    else if (message.cmd === 'join') rtc.join(message.code, message.server);
    else if (message.cmd === 'send') rtc.send(message.msg);
    return;
  }
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: 'offscreen', ...message }).catch(() => {});
}

// Optional: eigener PeerJS-Server statt des öffentlichen (siehe README).
async function getPeerServer() {
  const { peerServer } = await chrome.storage.local.get('peerServer');
  return peerServer || null;
}

// ---------- Tab-Kommunikation ----------

function toTab(tabId, message) {
  if (tabId == null) return Promise.resolve();
  // Ohne frameId geht die Nachricht an alle Frames (Player können in iframes stecken).
  return chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

// Tabs, die schon vor der Installation offen waren, haben noch kein Content-Script.
// content.js schützt sich selbst gegen doppeltes Laden.
async function ensureContentScript(tabId) {
  await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] })
    .catch(() => {});
}

// ---------- Aktionen ----------

async function startSession(tabId) {
  await leaveSession();
  await setState({ ...IDLE, role: 'host', tabId, status: 'connecting' });
  await ensureContentScript(tabId);
  await toTab(tabId, { kind: 'session', active: true });
  await toRtc({ cmd: 'host', server: await getPeerServer() });
  return getState();
}

async function joinSession(tabId, rawCode) {
  const code = normalizeCode(rawCode);
  if (code.length < 4) {
    return setState({ ...IDLE, role: 'guest', tabId, status: 'error', error: 'Bitte einen gültigen Code eingeben.' });
  }
  await leaveSession();
  await setState({ ...IDLE, role: 'guest', code, tabId, status: 'connecting' });
  await ensureContentScript(tabId);
  await toTab(tabId, { kind: 'session', active: true });
  await toRtc({ cmd: 'join', code, server: await getPeerServer() });
  return getState();
}

async function leaveSession() {
  const state = await getState();
  await stopRtc();
  await toTab(state.tabId, { kind: 'session', active: false });
  await chrome.storage.session.set({ wt: IDLE });
  return IDLE;
}

function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ---------- Nachrichten ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === 'offscreen') return; // nicht für uns

  handle(msg, sender)
    .then(sendResponse)
    .catch((err) => {
      console.error('[watch-together]', err);
      sendResponse({ error: String(err?.message || err) });
    });
  return true; // asynchrone Antwort
});

async function handle(msg, sender) {
  // Vom Offscreen-Dokument
  if (msg.from === 'offscreen') {
    const state = await getState();
    switch (msg.kind) {
      case 'status': {
        const { from, kind, ...patch } = msg;
        if (state.role) await setState(patch);
        return;
      }
      case 'remote': // Zustand von einem Freund -> im Video anwenden
        if (state.role === 'guest' && msg.msg?.url) await setState({ hostUrl: msg.msg.url });
        await toTab(state.tabId, { kind: 'apply', msg: msg.msg });
        return;
      case 'need-state': // Host soll aktuellen Zustand schicken (Heartbeat / neuer Gast)
        await toTab(state.tabId, { kind: 'report-state', reason: msg.reason });
        return;
    }
    return;
  }

  // Vom Content-Script (Erweiterungsseiten wie das Popup haben eine chrome-extension://-URL)
  const fromExtensionPage = sender.url?.startsWith(chrome.runtime.getURL(''));
  if (sender.tab && !fromExtensionPage) {
    const state = await getState();
    const isSessionTab = state.role && sender.tab.id === state.tabId;
    switch (msg.kind) {
      case 'hello':
        return { active: Boolean(isSessionTab) };
      case 'ping': // hält die Firefox-Event-Page während einer Session wach
        return { active: Boolean(isSessionTab) };
      case 'local-state':
        if (isSessionTab && state.status === 'connected') {
          await toRtc({ cmd: 'send', msg: { ...msg.state, url: sender.tab.url } });
        }
        return;
    }
    return;
  }

  // Vom Popup
  switch (msg.kind) {
    case 'get-state':
      return getState();
    case 'start':
      return startSession(msg.tabId);
    case 'join':
      return joinSession(msg.tabId, msg.code);
    case 'leave':
      return leaveSession();
  }
}

// Session beenden, wenn ihr Tab geschlossen wird.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState();
  if (state.role && state.tabId === tabId) await leaveSession();
});

// Firefox: Wurde die Event Page trotz allem beendet, sind die Verbindungen weg.
// Dann nicht weiter "verbunden" anzeigen.
if (!USE_OFFSCREEN) {
  getState().then((state) => {
    if (state.role && state.status !== 'error') {
      setState({ status: 'error', peers: 0, error: 'Verbindung unterbrochen. Bitte neu beitreten.' });
    }
  });
}
