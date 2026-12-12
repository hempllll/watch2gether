// Hintergrund-Skript (Chrome: Service Worker, Firefox: Event Page).
// Hält den Zustand des aktuellen Raums, die gespeicherten Räume und den Spitznamen und leitet
// Nachrichten weiter zwischen Popup, Content-Script (im Video-Tab) und WebRTC-Schicht (rtc.js).

/* global createRtc, generateRoomId, isRoomId, cleanNick, cleanRoomName, videoKey, videoUrl, cleanTitle, DEFAULT_INVITE_BASE */

// Chrome-Service-Worker lädt shared.js hier, Firefox über "background.scripts" im Manifest.
if (typeof importScripts === 'function' && typeof generateRoomId === 'undefined') importScripts('shared.js');

// ---------- Zustand ----------

// Aktueller Raum (flüchtig, chrome.storage.session)
const IDLE = {
  roomId: null,
  roomName: null,
  tabId: null, // Tab, in dem man im Raum ist
  status: 'idle', // 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'
  role: null, // 'host' | 'guest' – nur zur Info, für die Nutzer egal
  members: [], // [{ id, name, self }]
  error: null,
  video: null // Hauptvideo des Raums: { url, key, title, by, at }
};

async function getState() {
  const { wt } = await chrome.storage.session.get('wt');
  return { ...IDLE, ...wt };
}

// Nacheinander ausführen: Lesen-Ändern-Schreiben darf sich nicht überholen,
// sonst überschreibt ein spätes Update ein früheres mit veraltetem Stand.
function serialized() {
  let chain = Promise.resolve();
  return (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
}
const stateLock = serialized();
const roomsLock = serialized();
const rtcQueue = serialized();

function setState(patch) {
  return stateLock(async () => {
    const next = { ...(await getState()), ...patch };
    await chrome.storage.session.set({ wt: next });
    return next;
  });
}

// Gespeicherte Räume und Spitzname (dauerhaft, chrome.storage.sync -> auf allen eigenen Geräten)
async function getProfile() {
  let { nickname, rooms } = await chrome.storage.sync.get(['nickname', 'rooms']);
  if (!nickname) {
    nickname = `Gast-${Math.floor(1000 + Math.random() * 9000)}`;
    await chrome.storage.sync.set({ nickname });
  }
  return { nickname, rooms: Array.isArray(rooms) ? rooms : [] };
}

function updateRooms(fn) {
  return roomsLock(async () => {
    const { rooms } = await getProfile();
    const next = fn(rooms.map((r) => ({ ...r })));
    await chrome.storage.sync.set({ rooms: next });
    return next;
  });
}

async function upsertRoom(roomId, patch) {
  await updateRooms((rooms) => {
    const room = rooms.find((r) => r.id === roomId);
    if (room) Object.assign(room, patch);
    else rooms.unshift({ id: roomId, name: `Raum ${roomId.slice(0, 5)}`, created: Date.now(), ...patch });
    return rooms.slice(0, 30);
  });
}

async function getInviteBase() {
  const { inviteBase } = await chrome.storage.local.get('inviteBase');
  return inviteBase || DEFAULT_INVITE_BASE;
}

// Optional: eigener PeerJS-Server statt des öffentlichen (siehe README).
async function getPeerServer() {
  const { peerServer } = await chrome.storage.local.get('peerServer');
  return peerServer || null;
}

// ---------- WebRTC-Transport ----------
// Chrome: Service Worker ohne WebRTC -> PeerJS läuft in einem Offscreen-Dokument.
// Firefox: Hintergrund-Skript ist eine Event Page mit WebRTC -> PeerJS läuft direkt hier.

const USE_OFFSCREEN = typeof chrome.offscreen !== 'undefined';
let localRtc = null;

function getLocalRtc() {
  // Gleiche Nachrichtenform wie aus dem Offscreen-Dokument, damit fromRtc() beides gleich behandelt.
  localRtc ??= createRtc({
    onStatus: (patch) => fromRtc({ kind: 'status', patch }),
    onRemote: (msg) => fromRtc({ kind: 'remote', msg }),
    onNeedState: (reason) => fromRtc({ kind: 'need-state', reason }),
    onEvent: (text) => fromRtc({ kind: 'event', text }),
    onMeta: (name) => fromRtc({ kind: 'meta', name }),
    onMove: (roomId) => fromRtc({ kind: 'move', roomId }),
    onVideo: (video) => fromRtc({ kind: 'video', video })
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

async function toRtc(message) {
  if (!USE_OFFSCREEN) {
    const rtc = getLocalRtc();
    if (message.cmd === 'join') rtc.join(message.options);
    else if (message.cmd === 'send') rtc.send(message.msg);
    else if (message.cmd === 'broadcast') rtc.broadcast(message.msg);
    else if (message.cmd === 'nick') rtc.setNick(message.nick);
    else if (message.cmd === 'video') rtc.setVideo(message.video);
    else if (message.cmd === 'leave') rtc.leave();
    return;
  }
  if (message.cmd === 'leave') {
    // Offscreen-Dokument schließen beendet alle Verbindungen; vorher "bye" senden lassen.
    const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (!existing.length) return;
    await chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'leave' }).catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    await chrome.offscreen.closeDocument().catch(() => {});
    return;
  }
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: 'offscreen', ...message }).catch(() => {});
}

// ---------- Tabs ----------

function toTab(tabId, message) {
  if (tabId == null) return Promise.resolve();
  // Ohne frameId geht die Nachricht an alle Frames (Player können in iframes stecken).
  return chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

// Tabs, die schon vor der Installation offen waren, haben noch kein Content-Script.
// content.js schützt sich selbst gegen doppeltes Laden.
async function ensureContentScript(tabId) {
  await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, files: ['shared.js', 'content.js'] })
    .catch(() => {});
}

async function isOnInvitePage(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return Boolean(tab?.url?.startsWith(await getInviteBase()));
}

// Ist der Tab gerade auf dem Hauptvideo des Raums?
async function isOnMainVideo(state, tabUrl) {
  if (!state.video) return false;
  const url = tabUrl ?? (await chrome.tabs.get(state.tabId).catch(() => null))?.url;
  return videoKey(url) === state.video.key;
}

// Wer über den Einladungslink kam, landet automatisch beim Hauptvideo.
async function leaveInvitePage(state) {
  if (state.video && state.status === 'connected' && (await isOnInvitePage(state.tabId))) {
    await chrome.tabs.update(state.tabId, { url: state.video.url });
  }
}

// ---------- Aktionen ----------

async function joinRoom(tabId, roomId, nameHint) {
  if (!isRoomId(roomId)) {
    return setState({ ...IDLE, status: 'error', tabId, error: 'Ungültiger Link oder Code.' });
  }
  await leaveRoom();

  const { nickname, rooms } = await getProfile();
  const saved = rooms.find((r) => r.id === roomId);
  const roomName = saved?.name || cleanRoomName(nameHint) || `Raum ${roomId.slice(0, 5)}`;
  await upsertRoom(roomId, { name: roomName, lastJoined: Date.now() });

  const video = saved?.video || null;
  await setState({ ...IDLE, roomId, roomName, tabId, status: 'connecting', video });
  await ensureContentScript(tabId);
  await toTab(tabId, { kind: 'session', active: true });
  await toRtc({ cmd: 'join', options: { roomId, nick: nickname, server: await getPeerServer(), video } });
  return getState();
}

async function createRoom(tabId, name) {
  const roomId = generateRoomId();
  await upsertRoom(roomId, { name: cleanRoomName(name) || 'Mein Raum' });
  return joinRoom(tabId, roomId);
}

async function leaveRoom() {
  const state = await getState();
  await toRtc({ cmd: 'leave' });
  await toTab(state.tabId, { kind: 'session', active: false });
  await stateLock(() => chrome.storage.session.set({ wt: IDLE }));
  return IDLE;
}

async function renameRoom(roomId, rawName) {
  const name = cleanRoomName(rawName);
  if (!name) return getState();
  await upsertRoom(roomId, { name });
  const state = await getState();
  if (state.roomId === roomId) {
    await setState({ roomName: name });
    await toRtc({ cmd: 'broadcast', msg: { type: 'meta', name } });
  }
  return getState();
}

async function removeRoom(roomId) {
  const state = await getState();
  if (state.roomId === roomId) await leaveRoom();
  await updateRooms((rooms) => rooms.filter((r) => r.id !== roomId));
  return getState();
}

// Neuer Link: Raum zieht auf eine neue ID um, alle Anwesenden ziehen automatisch mit.
async function regenerateLink() {
  const state = await getState();
  if (!state.roomId) return state;
  const newId = generateRoomId();
  await toRtc({ cmd: 'broadcast', msg: { type: 'move', roomId: newId } });
  await new Promise((r) => setTimeout(r, 300)); // Nachricht rausgehen lassen
  return moveRoom(newId);
}

async function moveRoom(newId) {
  const state = await getState();
  if (!state.roomId || state.roomId === newId) return state;
  const oldId = state.roomId;
  await updateRooms((rooms) => rooms.map((r) => (r.id === oldId ? { ...r, id: newId } : r)));
  return joinRoom(state.tabId, newId);
}

async function setNickname(rawName) {
  const nickname = cleanNick(rawName);
  if (!nickname) return getState();
  await chrome.storage.sync.set({ nickname });
  const state = await getState();
  if (state.roomId) await toRtc({ cmd: 'nick', nick: nickname });
  return getState();
}

// Aktuelles Video im Raum-Tab zum Hauptvideo machen.
async function chooseVideo(tab, nickname) {
  const key = videoKey(tab.url);
  if (!key) return getState();
  const video = { url: videoUrl(tab.url), key, title: cleanTitle(tab.title), by: nickname, at: Date.now() };
  const state = await setState({ video });
  await upsertRoom(state.roomId, { video });
  await toRtc({ cmd: 'video', video });
  return state;
}

// ---------- Nachrichten aus der WebRTC-Schicht ----------

// In Eingangsreihenfolge abarbeiten (Status-Updates bauen aufeinander auf).
function fromRtc(msg) {
  return rtcQueue(() => handleRtc(msg));
}

async function handleRtc(msg) {
  const state = await getState();
  if (!state.roomId) return;
  switch (msg.kind) {
    case 'status':
      await leaveInvitePage(await setState(msg.patch));
      return;
    case 'remote': // Videostand von einem Freund -> nur auf dem Hauptvideo anwenden
      if (await isOnMainVideo(state)) await toTab(state.tabId, { kind: 'apply', msg: msg.msg });
      return;
    case 'video': // jemand hat ein neues Hauptvideo festgelegt
      await upsertRoom(state.roomId, { video: msg.video });
      await leaveInvitePage(await setState({ video: msg.video }));
      return;
    case 'need-state': // Host soll aktuellen Stand schicken (Heartbeat / neuer Gast)
      await toTab(state.tabId, { kind: 'report-state', reason: msg.reason });
      return;
    case 'event':
      await toTab(state.tabId, { kind: 'toast', text: msg.text });
      return;
    case 'meta':
      await setState({ roomName: msg.name });
      await upsertRoom(state.roomId, { name: msg.name });
      return;
    case 'move':
      await moveRoom(msg.roomId);
      return;
  }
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
  if (msg.from === 'offscreen') return fromRtc(msg);

  // Vom Content-Script (Erweiterungsseiten wie das Popup haben eine Extension-URL)
  const fromExtensionPage = sender.url?.startsWith(chrome.runtime.getURL(''));
  if (sender.tab && !fromExtensionPage) {
    const state = await getState();
    const inRoomHere = Boolean(state.roomId) && sender.tab.id === state.tabId;
    switch (msg.kind) {
      case 'hello':
      case 'ping': // ping hält zusätzlich die Firefox-Event-Page wach
        return { active: inRoomHere, room: inRoomHere ? roomForTab(state, (await getProfile()).nickname) : null };
      case 'local-state': {
        if (!inRoomHere || state.status !== 'connected') return;
        // Noch kein Hauptvideo im Raum -> das erste gestartete Video wird es automatisch.
        if (!state.video && msg.state.reason === 'event' && videoKey(sender.tab.url)) {
          await chooseVideo(sender.tab, (await getProfile()).nickname);
          state.video = (await getState()).video;
        }
        // Synchronisiert wird nur das Hauptvideo.
        if (await isOnMainVideo(state, sender.tab.url)) await toRtc({ cmd: 'send', msg: msg.state });
        return;
      }
      case 'set-video': // Button "Zum Hauptvideo machen" auf der Seite
        if (inRoomHere) await chooseVideo(sender.tab, (await getProfile()).nickname);
        return;
      case 'goto-video': // Button "Wechseln" / "Zurück zum Hauptvideo"
        if (inRoomHere && state.video) await chrome.tabs.update(sender.tab.id, { url: state.video.url });
        return;
      case 'invite-join': // Klick auf "Beitreten" auf der Einladungsseite
        return joinRoom(sender.tab.id, msg.roomId, msg.name);
      case 'invite-status':
        return {
          inRoom: inRoomHere && state.roomId === msg.roomId,
          status: state.status,
          members: state.members.length,
          roomName: state.roomName,
          hasVideo: Boolean(state.video)
        };
    }
    return;
  }

  // Vom Popup
  switch (msg.kind) {
    case 'get-state': {
      const [state, profile, inviteBase] = await Promise.all([getState(), getProfile(), getInviteBase()]);
      return { ...state, nickname: profile.nickname, rooms: profile.rooms, inviteBase };
    }
    case 'create-room':
      return createRoom(msg.tabId, msg.name);
    case 'join-room':
      return joinRoom(msg.tabId, msg.roomId, msg.name);
    case 'leave':
      return leaveRoom();
    case 'rename-room':
      return renameRoom(msg.roomId, msg.name);
    case 'remove-room':
      return removeRoom(msg.roomId);
    case 'regenerate-link':
      return regenerateLink();
    case 'set-nickname':
      return setNickname(msg.nickname);
  }
}

// ---------- Leiste auf der Seite live aktualisieren ----------

function roomForTab(state, nickname) {
  return {
    roomName: state.roomName,
    status: state.status,
    members: state.members.map((m) => m.name),
    video: state.video,
    nickname
  };
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'session' || !changes.wt) return;
  const state = changes.wt.newValue;
  if (!state?.roomId || state.tabId == null) return;
  const { nickname } = await getProfile();
  await toTab(state.tabId, { kind: 'room', room: roomForTab(state, nickname) });
});

// Raum verlassen, wenn sein Tab geschlossen wird.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState();
  if (state.roomId && state.tabId === tabId) await leaveRoom();
});

// Firefox: Wurde die Event Page trotz allem beendet, sind die Verbindungen weg -> neu beitreten.
if (!USE_OFFSCREEN) {
  getState().then((state) => {
    if (state.roomId && state.tabId != null) joinRoom(state.tabId, state.roomId);
  });
}
