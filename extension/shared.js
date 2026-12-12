// Gemeinsame Hilfsfunktionen für Hintergrund-Skript, Popup und Content-Scripts.
// "var" statt "const": Die Datei darf mehrfach in dieselbe Seite geladen werden
// (z. B. wenn das Content-Script nachträglich in einen offenen Tab eingefügt wird).

/* eslint-disable no-unused-vars, no-var */

// Hier liegt die Einladungsseite (GitHub Pages, Ordner docs/ im Repo).
// Für Tests oder Forks überschreibbar: chrome.storage.local.set({ inviteBase: '…' })
var DEFAULT_INVITE_BASE = 'https://hempllll.github.io/watch2gether/';

var ROOM_ID_LENGTH = 20; // 20 Zeichen aus 32 = 100 Bit -> nicht zu erraten
var ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O/1/I

function generateRoomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(ROOM_ID_LENGTH));
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');
}

function isRoomId(id) {
  return typeof id === 'string' && new RegExp(`^[${ROOM_ALPHABET}]{${ROOM_ID_LENGTH}}$`).test(id);
}

// "K7QF2M9XAB…" -> "K7QF2-M9XAB-…"
function formatRoomCode(id) {
  return id ? id.replace(/(.{5})(?=.)/g, '$1-') : '';
}

function inviteLink(base, roomId, name) {
  const params = new URLSearchParams({ r: roomId });
  if (name) params.set('n', name);
  return `${base}#${params}`;
}

// Akzeptiert Einladungslink oder Code (mit/ohne Bindestriche, klein/groß).
// Gibt { roomId, name } zurück oder null.
function parseInvite(input) {
  const text = String(input || '').trim();
  const hash = text.includes('#') ? text.slice(text.indexOf('#') + 1) : '';
  const params = new URLSearchParams(hash);
  if (params.get('r')) {
    const roomId = params.get('r').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return isRoomId(roomId) ? { roomId, name: params.get('n') || null } : null;
  }
  const roomId = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return isRoomId(roomId) ? { roomId, name: null } : null;
}

function cleanNick(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

function cleanRoomName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

// ---------- Hauptvideo ----------

// Schlüssel, unter dem zwei Adressen als "dasselbe Video" gelten.
// YouTube: Video-ID (egal ob watch?v=, youtu.be/, /shorts/, /embed/, /live/ und mit/ohne &t=…).
// Andere Seiten: Adresse ohne Query und Anker (z. B. netflix.com/watch/81234567).
function videoKey(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const id = u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/)?.[1];
    return id ? `youtube:${id}` : null;
  }
  if (host === 'youtu.be') {
    const id = u.pathname.slice(1).split('/')[0];
    return id ? `youtube:${id}` : null;
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, '') || '/'}`;
}

// Adresse, die beim Wechseln aufs Hauptvideo geöffnet wird (ohne Zeitmarke).
function videoUrl(url) {
  const key = videoKey(url);
  if (key?.startsWith('youtube:')) return `https://www.youtube.com/watch?v=${key.slice(8)}`;
  return url;
}

// "Titel - YouTube" -> "Titel", "(3) Titel - YouTube" -> "Titel"
function cleanTitle(title) {
  return String(title || '')
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s+[-–|]\s+YouTube$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}
