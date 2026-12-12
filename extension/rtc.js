// WebRTC-Verbindungen (PeerJS) – browserunabhängig.
// Chrome: läuft im Offscreen-Dokument (offscreen.js), weil Service Worker kein WebRTC können.
// Firefox: läuft direkt im Hintergrund-Skript (Event Page), dort gibt es WebRTC.
//
// Host = Stern-Mittelpunkt: alle Gäste verbinden sich mit ihm, er leitet Nachrichten weiter.

/* global Peer */

// eslint-disable-next-line no-unused-vars
function createRtc({ onStatus, onRemote, onNeedState }) {
  const ID_PREFIX = 'watchtogether-';
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O/1/I
  const HEARTBEAT_MS = 3000;

  let peer = null;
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

  function leave() {
    clearInterval(heartbeat);
    heartbeat = null;
    conns.forEach((c) => c.close());
    conns = [];
    if (peer && !peer.destroyed) peer.destroy();
    peer = null;
  }

  // ---------- Host ----------

  function host(server, attempt = 0) {
    leave();
    const code = genCode();
    const me = (peer = new Peer(ID_PREFIX + code, peerOptions(server)));

    me.on('open', () => onStatus({ status: 'connected', code, peers: 0, error: null }));

    me.on('connection', (conn) => {
      conn.on('open', () => {
        conns.push(conn);
        onStatus({ peers: conns.length });
        onNeedState('sync'); // neuer Gast bekommt sofort den aktuellen Stand
      });
      conn.on('data', (data) => {
        if (!isValid(data)) return;
        const clean = sanitize(data);
        // an alle anderen Gäste weiterleiten und lokal anwenden
        conns.forEach((c) => c !== conn && c.open && c.send(clean));
        onRemote(clean);
      });
      const drop = () => {
        conns = conns.filter((c) => c !== conn);
        onStatus({ peers: conns.length });
      };
      conn.on('close', drop);
      conn.on('error', drop);
    });

    me.on('disconnected', () => {
      // Nur die Verbindung zum Vermittlungsserver ist weg; bestehende Verbindungen laufen weiter.
      if (peer === me && !me.destroyed) me.reconnect();
    });

    me.on('error', (err) => {
      if (peer !== me) return;
      if (err.type === 'unavailable-id' && attempt < 3) return host(server, attempt + 1);
      onStatus({ status: 'error', error: errorText(err) });
    });

    heartbeat = setInterval(() => {
      if (conns.length) onNeedState('heartbeat');
    }, HEARTBEAT_MS);
  }

  // ---------- Gast ----------

  function join(code, server) {
    leave();
    const me = (peer = new Peer(peerOptions(server)));

    me.on('open', () => {
      const conn = me.connect(ID_PREFIX + code, { reliable: true });
      conn.on('open', () => {
        conns = [conn];
        onStatus({ status: 'connected', peers: 1, error: null });
      });
      conn.on('data', (data) => {
        if (isValid(data)) onRemote(sanitize(data));
      });
      conn.on('close', () => {
        if (peer === me) onStatus({ status: 'error', peers: 0, error: 'Verbindung zum Host getrennt.' });
      });
      conn.on('error', (err) => {
        if (peer === me) onStatus({ status: 'error', peers: 0, error: errorText(err) });
      });
    });

    me.on('error', (err) => {
      if (peer === me) onStatus({ status: 'error', error: errorText(err) });
    });
  }

  // ---------- Lokale Änderungen senden ----------

  function send(msg) {
    if (!isValid(msg)) return;
    const clean = sanitize(msg);
    conns.forEach((c) => c.open && c.send(clean));
  }

  return { host, join, send, leave };
}
