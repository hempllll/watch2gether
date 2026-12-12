// Offscreen-Dokument: hält die WebRTC-Verbindungen (PeerJS).
// Host = Stern-Mittelpunkt: alle Gäste verbinden sich mit ihm, er leitet Nachrichten weiter.

/* global Peer */

const ID_PREFIX = 'watchtogether-';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O/1/I
const HEARTBEAT_MS = 3000;

let peer = null;
let role = null;
let conns = [];
let heartbeat = null;

function genCode(length = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function peerOptions(server) {
  // Ohne Angabe nutzt PeerJS seinen kostenlosen öffentlichen Server (0.peerjs.com).
  return server ? { debug: 1, ...server } : { debug: 1 };
}

function report(patch) {
  chrome.runtime.sendMessage({ from: 'offscreen', kind: 'status', ...patch }).catch(() => {});
}

function deliver(data) {
  chrome.runtime.sendMessage({ from: 'offscreen', kind: 'remote', msg: data }).catch(() => {});
}

function requestState(reason) {
  chrome.runtime.sendMessage({ from: 'offscreen', kind: 'need-state', reason }).catch(() => {});
}

function isValid(data) {
  return (
    data &&
    data.type === 'state' &&
    typeof data.paused === 'boolean' &&
    Number.isFinite(data.time) &&
    data.time >= 0
  );
}

function sanitize(data) {
  return {
    type: 'state',
    paused: data.paused,
    time: data.time,
    rate: Number.isFinite(data.rate) && data.rate > 0 && data.rate <= 16 ? data.rate : 1,
    reason: ['event', 'heartbeat', 'sync'].includes(data.reason) ? data.reason : 'event',
    url: typeof data.url === 'string' && /^https?:\/\//.test(data.url) ? data.url.slice(0, 2000) : null
  };
}

function errorText(err) {
  switch (err?.type) {
    case 'peer-unavailable':
      return 'Session nicht gefunden. Stimmt der Code?';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Keine Verbindung zum Vermittlungsserver.';
    case 'browser-incompatible':
      return 'Dieser Browser unterstützt WebRTC nicht.';
    default:
      return `Verbindungsfehler (${err?.type || err?.message || 'unbekannt'}).`;
  }
}

function reset() {
  clearInterval(heartbeat);
  heartbeat = null;
  conns.forEach((c) => c.close());
  conns = [];
  if (peer && !peer.destroyed) peer.destroy();
  peer = null;
  role = null;
}

// ---------- Host ----------

function startHost(server, attempt = 0) {
  reset();
  role = 'host';
  const code = genCode();
  peer = new Peer(ID_PREFIX + code, peerOptions(server));

  peer.on('open', () => report({ status: 'connected', code, peers: 0, error: null }));

  peer.on('connection', (conn) => {
    conn.on('open', () => {
      conns.push(conn);
      report({ peers: conns.length });
      requestState('sync'); // neuer Gast bekommt sofort den aktuellen Stand
    });
    conn.on('data', (data) => {
      if (!isValid(data)) return;
      const clean = sanitize(data);
      // an alle anderen Gäste weiterleiten und lokal anwenden
      conns.forEach((c) => c !== conn && c.open && c.send(clean));
      deliver(clean);
    });
    const drop = () => {
      conns = conns.filter((c) => c !== conn);
      report({ peers: conns.length });
    };
    conn.on('close', drop);
    conn.on('error', drop);
  });

  peer.on('disconnected', () => {
    // Nur die Verbindung zum Vermittlungsserver ist weg; bestehende Verbindungen laufen weiter.
    if (peer && !peer.destroyed) peer.reconnect();
  });

  peer.on('error', (err) => {
    if (err.type === 'unavailable-id' && attempt < 3) return startHost(server, attempt + 1);
    report({ status: 'error', error: errorText(err) });
  });

  heartbeat = setInterval(() => {
    if (conns.length) requestState('heartbeat');
  }, HEARTBEAT_MS);
}

// ---------- Gast ----------

function joinHost(code, server) {
  reset();
  role = 'guest';
  peer = new Peer(peerOptions(server));

  peer.on('open', () => {
    const conn = peer.connect(ID_PREFIX + code, { reliable: true });
    conn.on('open', () => {
      conns = [conn];
      report({ status: 'connected', peers: 1, error: null });
    });
    conn.on('data', (data) => {
      if (isValid(data)) deliver(sanitize(data));
    });
    conn.on('close', () => report({ status: 'error', peers: 0, error: 'Verbindung zum Host getrennt.' }));
    conn.on('error', (err) => report({ status: 'error', peers: 0, error: errorText(err) }));
  });

  peer.on('error', (err) => report({ status: 'error', error: errorText(err) }));
}

// ---------- Lokale Änderungen senden ----------

function send(msg) {
  if (!isValid(msg)) return;
  const clean = sanitize(msg);
  conns.forEach((c) => c.open && c.send(clean));
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'offscreen') return;
  switch (msg.cmd) {
    case 'host':
      startHost(msg.server);
      break;
    case 'join':
      joinHost(msg.code, msg.server);
      break;
    case 'send':
      send(msg.msg);
      break;
    case 'leave':
      reset();
      break;
  }
});
