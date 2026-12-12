// Gemeinsame Hilfsfunktionen für Hintergrund-Skript und Popup.

/* eslint-disable no-unused-vars */

// Hier liegt die Einladungsseite (GitHub Pages, Ordner docs/ im Repo).
// Für Tests oder Forks überschreibbar: chrome.storage.local.set({ inviteBase: '…' })
const DEFAULT_INVITE_BASE = 'https://hempllll.github.io/watch2gether/';

const ROOM_ID_LENGTH = 20; // 20 Zeichen aus 32 = 100 Bit -> nicht zu erraten
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O/1/I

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
