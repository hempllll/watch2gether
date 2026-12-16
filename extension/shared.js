// Helpers shared by the background script, popup, and content scripts.
// Use var so the same page can load this file more than once, for example
// when injecting the content script into an existing tab.

/* eslint-disable no-unused-vars, no-var */

// GitHub Pages serves the invite page from docs/ in this repository.
// Tests and forks can override it with chrome.storage.local.set({ inviteBase: '…' }).
var DEFAULT_INVITE_BASE = 'https://hempllll.github.io/watch2gether/';

var ROOM_ID_LENGTH = 20; // 20 characters from a 32-character alphabet give 100 bits of randomness.
var ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Exclude 0, O, 1, and I.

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

// Accept an invite link or a case-insensitive code with optional hyphens.
// Return { roomId, name } or null.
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

// ---------- Main video ----------

// URLs with the same key identify the same video.
// Use the YouTube ID for watch, youtu.be, shorts, embed, and live URLs, ignoring timestamps.
// On other sites, use the origin and path without the query or fragment (e.g. netflix.com/watch/81234567).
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

// Open the main video at its canonical YouTube URL without a timestamp.
function videoUrl(url) {
  const key = videoKey(url);
  if (key?.startsWith('youtube:')) return `https://www.youtube.com/watch?v=${key.slice(8)}`;
  return url;
}

// "Title - YouTube" -> "Title", "(3) Title - YouTube" -> "Title"
function cleanTitle(title) {
  return String(title || '')
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s+[-–|]\s+YouTube$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}
