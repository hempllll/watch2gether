// Background script (a service worker in Chrome and an event page in Firefox).
// Tracks the current room, saved rooms, and nickname. Routes messages between
// the popup, the content script in the video tab, and the WebRTC layer (rtc.js).

/* global createRtc, generateRoomId, isRoomId, cleanNick, cleanRoomName, videoKey, videoUrl, cleanTitle, DEFAULT_INVITE_BASE */

// The Chrome service worker imports shared.js here. Firefox loads it via background.scripts.
if (typeof importScripts === 'function' && typeof generateRoomId === 'undefined') importScripts('shared.js');

// ---------- State ----------

// The current room lives in chrome.storage.session until the browser closes.
const IDLE = {
  roomId: null,
  roomName: null,
  tabId: null, // Tab associated with the room
  status: 'idle', // 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'
  role: null, // 'host' | 'guest' (for diagnostics only)
  members: [], // [{ id, name, self }]
  error: null,
  video: null // Main video { url, key, title, by, at }
};

async function getState() {
  const { wt } = await chrome.storage.session.get('wt');
  return { ...IDLE, ...wt };
}

// Serialize read-modify-write operations so a stale write cannot overwrite a newer update.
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

// Sync saved rooms and the nickname across the user's devices.
async function getProfile() {
  let { nickname, rooms } = await chrome.storage.sync.get(['nickname', 'rooms']);
  if (!nickname) {
    nickname = `Guest-${Math.floor(1000 + Math.random() * 9000)}`;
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
    else rooms.unshift({ id: roomId, name: `Room ${roomId.slice(0, 5)}`, created: Date.now(), ...patch });
    return rooms.slice(0, 30);
  });
}

async function getInviteBase() {
  const { inviteBase } = await chrome.storage.local.get('inviteBase');
  return inviteBase || DEFAULT_INVITE_BASE;
}

// Users can configure their own PeerJS server (see the README).
async function getPeerServer() {
  const { peerServer } = await chrome.storage.local.get('peerServer');
  return peerServer || null;
}

// ---------- WebRTC transport ----------
// Chrome service workers lack WebRTC, so PeerJS runs in an offscreen document.
// Firefox event pages support WebRTC and run PeerJS directly.

const USE_OFFSCREEN = typeof chrome.offscreen !== 'undefined';
let localRtc = null;

function getLocalRtc() {
  // Match the offscreen message format so fromRtc() handles both browsers the same way.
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
    justification: 'Keep a peer-to-peer connection open to sync video playback with friends.'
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
    // Give "bye" time to reach peers before closing the document and all its connections.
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
  // Omit frameId to reach every frame, including players embedded in iframes.
  return chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

// Tabs open before installation need the content script injected manually.
// content.js guards against loading twice.
async function ensureContentScript(tabId) {
  await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, files: ['shared.js', 'content.js'] })
    .catch(() => {});
}

async function isOnInvitePage(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return Boolean(tab?.url?.startsWith(await getInviteBase()));
}

// Is the tab showing the room's main video?
async function isOnMainVideo(state, tabUrl) {
  if (!state.video) return false;
  const url = tabUrl ?? (await chrome.tabs.get(state.tabId).catch(() => null))?.url;
  return videoKey(url) === state.video.key;
}

// Redirect people who joined via an invite link to the main video.
async function leaveInvitePage(state) {
  if (state.video && state.status === 'connected' && (await isOnInvitePage(state.tabId))) {
    await chrome.tabs.update(state.tabId, { url: state.video.url });
  }
}

// ---------- Actions ----------

async function joinRoom(tabId, roomId, nameHint) {
  if (!isRoomId(roomId)) {
    return setState({ ...IDLE, status: 'error', tabId, error: 'Invalid invite link or code.' });
  }
  await leaveRoom();

  const { nickname, rooms } = await getProfile();
  const saved = rooms.find((r) => r.id === roomId);
  const roomName = saved?.name || cleanRoomName(nameHint) || `Room ${roomId.slice(0, 5)}`;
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
  await upsertRoom(roomId, { name: cleanRoomName(name) || 'My Room' });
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

// Creating a new link moves the room and everyone in it to a new ID.
async function regenerateLink() {
  const state = await getState();
  if (!state.roomId) return state;
  const newId = generateRoomId();
  await toRtc({ cmd: 'broadcast', msg: { type: 'move', roomId: newId } });
  await new Promise((r) => setTimeout(r, 300)); // Let the move message reach the other members.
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

// Set the video in the room tab as the main video.
async function chooseVideo(tab, nickname) {
  const key = videoKey(tab.url);
  if (!key) return getState();
  const video = { url: videoUrl(tab.url), key, title: cleanTitle(tab.title), by: nickname, at: Date.now() };
  const state = await setState({ video });
  await upsertRoom(state.roomId, { video });
  await toRtc({ cmd: 'video', video });
  return state;
}

// ---------- Messages from the WebRTC layer ----------

// Process status updates in order because each one builds on the previous state.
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
    case 'remote': // Only apply remote playback changes to the main video.
      if (await isOnMainVideo(state)) await toTab(state.tabId, { kind: 'apply', msg: msg.msg });
      return;
    case 'video': // Someone chose a new main video.
      await upsertRoom(state.roomId, { video: msg.video });
      await leaveInvitePage(await setState({ video: msg.video }));
      return;
    case 'need-state': // The host needs to send a heartbeat or sync a new guest.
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

// ---------- Messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === 'offscreen') return; // Handled by the offscreen document.

  handle(msg, sender)
    .then(sendResponse)
    .catch((err) => {
      console.error('[watch-together]', err);
      sendResponse({ error: String(err?.message || err) });
    });
  return true; // Keep the channel open for the asynchronous response.
});

async function handle(msg, sender) {
  if (msg.from === 'offscreen') return fromRtc(msg);

  // Content scripts run in tabs. Extension pages such as the popup have an extension URL.
  const fromExtensionPage = sender.url?.startsWith(chrome.runtime.getURL(''));
  if (sender.tab && !fromExtensionPage) {
    const state = await getState();
    const inRoomHere = Boolean(state.roomId) && sender.tab.id === state.tabId;
    switch (msg.kind) {
      case 'hello':
      case 'ping': // Pings also keep the Firefox event page awake.
        return { active: inRoomHere, room: inRoomHere ? roomForTab(state, (await getProfile()).nickname) : null };
      case 'local-state': {
        if (!inRoomHere || state.status !== 'connected') return;
        // The first video played in a new room becomes the main video automatically.
        if (!state.video && msg.state.reason === 'event' && videoKey(sender.tab.url)) {
          await chooseVideo(sender.tab, (await getProfile()).nickname);
          state.video = (await getState()).video;
        }
        // Only sync the main video.
        if (await isOnMainVideo(state, sender.tab.url)) await toRtc({ cmd: 'send', msg: msg.state });
        return;
      }
      case 'set-video': // "Set as main video" in the room bar
        if (inRoomHere) await chooseVideo(sender.tab, (await getProfile()).nickname);
        return;
      case 'goto-video': // "Switch" or "Back to main video"
        if (inRoomHere && state.video) await chrome.tabs.update(sender.tab.id, { url: state.video.url });
        return;
      case 'invite-join': // The user clicked Join on the invite page.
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

  // Messages from the popup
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

// ---------- Live updates for the room bar ----------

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

// Leave the room when its tab closes.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState();
  if (state.roomId && state.tabId === tabId) await leaveRoom();
});

// If Firefox unloads the event page, rejoin the room to restore the connections.
if (!USE_OFFSCREEN) {
  getState().then((state) => {
    if (state.roomId && state.tabId != null) joinRoom(state.tabId, state.roomId);
  });
}
