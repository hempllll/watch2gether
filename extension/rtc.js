// WebRTC for Watch Rooms, built on PeerJS. Chrome runs this code in an offscreen
// document (offscreen.js). Firefox runs it directly in the background script.
//
// A room has no permanent host. The current host claims "watchroom-<room-id>-<n>"
// on the PeerJS signaling server, with n starting at 0. Only one peer can hold each
// address, also called a slot.
//
// To join, try each slot from 0. Claim a free slot to become the host, or join as
// a guest if the current host responds. Skip unresponsive hosts.
//
// When the host leaves or stops responding, guests compete for slot n+1. One
// becomes the new host and the others connect to it. This avoids waiting for
// the server to release the previous host's slot after a crash.
//
// The host also claims free lower slots so newcomers can find it quickly. It
// checks for hosts in higher slots and moves the group there if it finds one.
// This brings the room back together after a network interruption.

/* global Peer */

// eslint-disable-next-line no-unused-vars
function createRtc({ onStatus, onRemote, onNeedState, onEvent, onMeta, onMove, onVideo }) {
  const PREFIX = 'watchroom-';
  const MAX_SLOT = 64;
  const CONNECT_TIMEOUT_MS = 4000; // How long to wait for a host that may have crashed
  const CLAIM_TIMEOUT_MS = 8000;
  const PING_MS = 2000; // Keepalive interval
  const DEAD_MS = 7000; // Treat a silent peer as disconnected after this long.
  const MAINTENANCE_MS = 5000; // Claim lower slots and check for hosts in higher slots.
  const HEARTBEAT_MS = 3000; // The host broadcasts the current playback state.
  const RETRY_MS = 3000; // Retry if the signaling server is unreachable.

  let session = 0; // Increment on join or leave to cancel pending work from the previous session.
  let ctx = null; // { roomId, nick, server, memberId }
  let role = null; // 'host' | 'guest' | null
  let slot = 0;

  let outPeer = null; // Peer with a random ID for outgoing connections and probes
  let hostConn = null; // Guest's connection to the host
  let hostLastSeen = 0;
  const hostPeers = new Map(); // Host's slots (slot number -> Peer)
  const members = new Map(); // Host: memberId -> { conn, name, lastSeen }
  let timers = [];
  let maintenanceRunning = false;

  // ---------- Helpers ----------

  const address = (n) => `${PREFIX}${ctx.roomId}-${n}`;
  const peerOptions = () => (ctx.server ? { debug: 0, ...ctx.server } : { debug: 0 });
  const cleanName = (name) => String(name || '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Guest';
  const cleanRoomName = (name) => String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const isRoomId = (id) => typeof id === 'string' && /^[A-Z2-9]{20}$/.test(id);

  function randomId(length) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  }

  function isValidState(data) {
    return data && data.type === 'state' && typeof data.paused === 'boolean' && Number.isFinite(data.time) && data.time >= 0;
  }

  function sanitizeState(data, by) {
    return {
      type: 'state',
      paused: data.paused,
      time: data.time,
      rate: Number.isFinite(data.rate) && data.rate > 0 && data.rate <= 16 ? data.rate : 1,
      reason: ['event', 'heartbeat', 'sync'].includes(data.reason) ? data.reason : 'event',
      by: cleanName(by)
    };
  }

  // Main video { url, key, title, by, at }
  function sanitizeVideo(v) {
    if (!v || typeof v.url !== 'string' || !/^https?:\/\//.test(v.url) || typeof v.key !== 'string') return null;
    return {
      url: v.url.slice(0, 2000),
      key: v.key.slice(0, 300),
      title: String(v.title || '').slice(0, 120),
      by: cleanName(v.by),
      at: Number.isFinite(v.at) ? v.at : 0
    };
  }

  function errorText(err) {
    switch (err?.type) {
      case 'network':
      case 'server-error':
      case 'socket-error':
      case 'socket-closed':
        return 'Could not connect to the signaling server.';
      case 'browser-incompatible':
        return 'This browser does not support WebRTC.';
      default:
        return `Connection error (${err?.type || err?.message || 'unknown'}).`;
    }
  }

  function safeSend(conn, msg) {
    try {
      if (conn?.open) conn.send(msg);
    } catch {
      /* The close event or a missed ping will detect the lost connection. */
    }
  }

  function every(ms, fn) {
    timers.push(setInterval(fn, ms));
  }

  // ---------- Peers ----------

  function ensureOutPeer(mySession) {
    if (outPeer && !outPeer.destroyed && outPeer.open) return Promise.resolve();
    outPeer?.destroy();
    return new Promise((resolve, reject) => {
      const p = (outPeer = new Peer(peerOptions()));
      const t = setTimeout(() => fail({ type: 'network' }), CLAIM_TIMEOUT_MS);
      const ok = () => {
        clearTimeout(t);
        p.off('error', fail);
        resolve();
      };
      function fail(err) {
        clearTimeout(t);
        p.off('open', ok);
        p.destroy();
        reject(err);
      }
      p.once('open', ok);
      p.once('error', fail);
      p.on('disconnected', () => {
        if (mySession === session && !p.destroyed) p.reconnect();
      });
    });
  }

  // Try to claim slot n. The result is 'ok' with a peer, 'taken', or 'error' with an error.
  function claim(n) {
    return new Promise((resolve) => {
      const p = new Peer(address(n), peerOptions());
      const t = setTimeout(() => fail({ type: 'network' }), CLAIM_TIMEOUT_MS);
      const ok = () => {
        clearTimeout(t);
        p.off('error', fail);
        resolve({ result: 'ok', peer: p });
      };
      function fail(err) {
        clearTimeout(t);
        p.off('open', ok);
        p.destroy();
        resolve({ result: err?.type === 'unavailable-id' ? 'taken' : 'error', err });
      }
      p.once('open', ok);
      p.once('error', fail);
    });
  }

  // Connect to the host in slot n. The result is 'ok' with a connection, 'unavailable', or 'timeout'.
  function connectTo(n) {
    return new Promise((resolve) => {
      const target = address(n);
      const conn = outPeer.connect(target, {
        reliable: true,
        metadata: { memberId: ctx.memberId, name: ctx.nick, video: ctx.video }
      });
      const done = (r) => {
        clearTimeout(t);
        outPeer.off('error', onError);
        conn.off('open', onOpen);
        resolve(r);
      };
      const onOpen = () => done({ result: 'ok', conn });
      // Buffer messages that arrive before becomeGuest() takes over.
      conn.wtBuffer = [];
      conn.wtBufferFn = (data) => conn.wtBuffer.push(data);
      conn.on('data', conn.wtBufferFn);
      const onError = (err) => {
        if (err?.type === 'peer-unavailable' && String(err.message).includes(target)) {
          conn.close();
          done({ result: 'unavailable' });
        }
      };
      const t = setTimeout(() => {
        conn.close();
        done({ result: 'timeout' });
      }, CONNECT_TIMEOUT_MS);
      conn.on('open', onOpen);
      outPeer.on('error', onError);
    });
  }

  function dropHostPeers() {
    hostPeers.forEach((p) => p.destroy());
    hostPeers.clear();
    members.forEach((m) => m.conn.close());
    members.clear();
  }

  // ---------- Find the room on join or host change ----------

  async function findRoom(startSlot, mySession) {
    // Claim a slot before trying to connect. The server answers claims immediately,
    // but a connection attempt to an empty slot can take about five seconds to fail.
    for (let n = startSlot; n < MAX_SLOT; n++) {
      if (mySession !== session) return;
      const cl = await claim(n);
      if (mySession !== session) return cl.peer?.destroy();
      if (cl.result === 'ok') return becomeHost(n, cl.peer, mySession);
      if (cl.result === 'error') return retryLater(startSlot, mySession, cl.err);

      // The slot is taken. Check whether the host is still reachable.
      try {
        await ensureOutPeer(mySession);
      } catch (err) {
        return retryLater(startSlot, mySession, err);
      }
      if (mySession !== session) return;
      const c = await connectTo(n);
      if (mySession !== session) return c.conn?.close();
      if (c.result === 'ok') return becomeGuest(n, c.conn, mySession);
      // A crashed host may still hold this slot. Try the next one.
    }
    onStatus({ status: 'error', error: 'Could not reach the room. Please try again later.' });
  }

  function retryLater(startSlot, mySession, err) {
    if (mySession !== session) return;
    onStatus({ status: 'reconnecting', error: errorText(err) });
    setTimeout(() => findRoom(startSlot, mySession), RETRY_MS);
  }

  // ---------- Guest ----------

  function becomeGuest(n, conn, mySession) {
    dropHostPeers();
    role = 'guest';
    slot = n;
    hostConn = conn;
    hostLastSeen = Date.now();

    conn.off('data', conn.wtBufferFn);
    conn.on('data', (data) => {
      if (hostConn !== conn) return;
      hostLastSeen = Date.now();
      fromHost(data);
    });
    conn.on('close', () => {
      if (hostConn === conn && mySession === session) hostLost(mySession);
    });

    onStatus({ status: 'connected', role, slot, error: null });
    (conn.wtBuffer || []).splice(0).forEach(fromHost);
  }

  function fromHost(data) {
    switch (data?.type) {
      case 'members':
        if (Array.isArray(data.members)) {
          onStatus({
            members: data.members.slice(0, 50).map((m) => ({
              id: String(m.id).slice(0, 40),
              name: cleanName(m.name),
              self: m.id === ctx.memberId
            }))
          });
        }
        break;
      case 'state':
        if (isValidState(data)) onRemote(sanitizeState(data, data.by));
        break;
      case 'event':
        if (typeof data.text === 'string') onEvent(data.text.slice(0, 120));
        break;
      case 'meta':
        if (cleanRoomName(data.name)) onMeta(cleanRoomName(data.name));
        break;
      case 'video': {
        const video = sanitizeVideo(data.video);
        if (video && video.key !== ctx.video?.key) {
          ctx.video = video;
          onVideo(video);
        }
        break;
      }
      case 'move':
        if (isRoomId(data.roomId)) onMove(data.roomId);
        break;
      case 'bye':
        hostConn?.close();
        break;
    }
  }

  function hostLost(mySession) {
    if (role !== 'guest' || mySession !== session) return;
    const lastSlot = slot;
    hostConn = null;
    role = null;
    onStatus({ status: 'reconnecting', role: null, error: null });
    // Stagger the guests' attempts to claim the next slot.
    setTimeout(() => findRoom(lastSlot + 1, mySession), Math.random() * 400);
  }

  // ---------- Host ----------

  function becomeHost(n, peer, mySession) {
    hostConn?.close();
    hostConn = null;
    role = 'host';
    slot = n;
    hostPeers.set(n, peer);
    attachHostPeer(peer, mySession);
    onStatus({ status: 'connected', role, slot, error: null, members: memberList() });
    maintenance(mySession); // Check for a host in a higher slot right away.
  }

  function attachHostPeer(peer, mySession) {
    peer.on('connection', (conn) => {
      const memberId = String(conn.metadata?.memberId || '').slice(0, 40);
      if (!memberId) return conn.close();

      conn.on('open', () => {
        if (mySession !== session || role !== 'host') return conn.close();
        const existing = members.get(memberId);
        if (existing) existing.conn.close();
        const name = cleanName(conn.metadata?.name);
        members.set(memberId, { conn, name, lastSeen: Date.now() });
        broadcastMembers();
        if (!existing) broadcastEvent(`${name} joined the room`, memberId);
        // A new host or an empty room can recover the guest's saved main video.
        // If the host already has one, send it to the guest.
        const guestVideo = sanitizeVideo(conn.metadata?.video);
        if (!ctx.video && guestVideo) setVideo(guestVideo, memberId);
        else if (ctx.video) safeSend(conn, { type: 'video', video: ctx.video });
        onNeedState('sync'); // Send the new guest the current playback state immediately.
      });
      conn.on('data', (data) => {
        const m = members.get(memberId);
        if (!m || m.conn !== conn) return;
        m.lastSeen = Date.now();
        fromGuest(data, memberId, m);
      });
      const drop = () => removeMember(memberId, conn);
      conn.on('close', drop);
      conn.on('error', drop);
    });
    peer.on('disconnected', () => {
      // Existing peer connections survive a signaling server disconnect.
      if (mySession === session && !peer.destroyed) peer.reconnect();
    });
    peer.on('error', () => {
      /* Reconnection handles temporary failures such as a brief server outage. */
    });
  }

  function fromGuest(data, memberId, m) {
    switch (data?.type) {
      case 'hello': {
        const name = cleanName(data.name);
        if (name !== m.name) {
          m.name = name;
          broadcastMembers();
        }
        break;
      }
      case 'state':
        if (isValidState(data)) {
          const clean = sanitizeState(data, m.name);
          relay(clean, memberId);
          onRemote(clean);
        }
        break;
      case 'video': {
        const video = sanitizeVideo(data.video);
        if (video) setVideo({ ...video, by: m.name }, memberId);
        break;
      }
      case 'meta': {
        const name = cleanRoomName(data.name);
        if (name) {
          relay({ type: 'meta', name }, memberId);
          onMeta(name);
        }
        break;
      }
      case 'move':
        if (isRoomId(data.roomId)) {
          relay({ type: 'move', roomId: data.roomId }, memberId);
          onMove(data.roomId);
        }
        break;
      case 'bye':
        m.conn.close();
        break;
    }
  }

  function removeMember(memberId, conn) {
    const m = members.get(memberId);
    if (!m || m.conn !== conn) return;
    members.delete(memberId);
    conn.close();
    if (role === 'host') {
      broadcastMembers();
      broadcastEvent(`${m.name} left the room`);
    }
  }

  function memberList() {
    return [
      { id: ctx.memberId, name: ctx.nick, self: true },
      ...[...members].map(([id, m]) => ({ id, name: m.name, self: false }))
    ];
  }

  function relay(msg, exceptMemberId) {
    members.forEach((m, id) => id !== exceptMemberId && safeSend(m.conn, msg));
  }

  function broadcastMembers() {
    const list = memberList();
    relay({ type: 'members', members: list.map(({ id, name }) => ({ id, name })) });
    onStatus({ members: list });
  }

  function broadcastEvent(text, exceptMemberId) {
    relay({ type: 'event', text }, exceptMemberId);
    onEvent(text);
  }

  // Probe the next slots in parallel and use the first host to respond.
  // Waiting for empty slots would add several seconds.
  function probeHigher() {
    return new Promise((resolve) => {
      let pending = 3;
      let winner = null;
      for (const n of [slot + 1, slot + 2, slot + 3]) {
        connectTo(n).then((r) => {
          if (r.result === 'ok') {
            if (winner) r.conn.close();
            else resolve((winner = { n, conn: r.conn }));
          }
          if (--pending === 0 && !winner) resolve(null);
        });
      }
    });
  }

  // Keep the room reachable by claiming lower slots and checking higher ones.
  async function maintenance(mySession) {
    if (maintenanceRunning || role !== 'host' || mySession !== session) return;
    maintenanceRunning = true;
    try {
      // 1) Join a host in a higher slot if one exists.
      await ensureOutPeer(mySession);
      const found = await probeHigher();
      if (mySession !== session || role !== 'host') return found?.conn.close();
      if (found) {
        relay({ type: 'bye' }); // Prompt our guests to find the new host too.
        return becomeGuest(found.n, found.conn, mySession);
      }

      // 2) Claim free lower slots so new members reach this host directly.
      for (let n = 0; n < slot; n++) {
        if (hostPeers.has(n)) continue;
        const cl = await claim(n);
        if (mySession !== session || role !== 'host') return cl.peer?.destroy();
        if (cl.result === 'ok') {
          hostPeers.set(n, cl.peer);
          attachHostPeer(cl.peer, mySession);
        }
      }
    } catch {
      /* Try again on the next maintenance cycle. */
    } finally {
      maintenanceRunning = false;
    }
  }

  // ---------- Public API ----------

  function join({ roomId, nick, server, video }) {
    leave();
    const mySession = session;
    ctx = { roomId, nick: cleanName(nick), server, memberId: randomId(16), video: sanitizeVideo(video) };

    every(PING_MS, () => {
      if (role === 'host') {
        const now = Date.now();
        members.forEach((m, id) => {
          if (now - m.lastSeen > DEAD_MS) removeMember(id, m.conn);
          else safeSend(m.conn, { type: 'ping' });
        });
      } else if (role === 'guest' && hostConn) {
        if (Date.now() - hostLastSeen > DEAD_MS) {
          const conn = hostConn;
          hostLost(mySession);
          conn.close();
        } else {
          safeSend(hostConn, { type: 'ping' });
        }
      }
    });
    every(HEARTBEAT_MS, () => {
      if (role === 'host' && members.size) onNeedState('heartbeat');
    });
    every(MAINTENANCE_MS, () => maintenance(mySession));

    onStatus({ status: 'connecting', role: null, members: [], error: null });
    findRoom(0, mySession);
  }

  function leave() {
    session++;
    timers.forEach(clearInterval);
    timers = [];
    if (role === 'host') relay({ type: 'bye' });
    if (role === 'guest') safeSend(hostConn, { type: 'bye' });
    // Give "bye" time to reach peers before closing the connections.
    const peers = [...hostPeers.values(), outPeer].filter(Boolean);
    const conns = [hostConn, ...[...members.values()].map((m) => m.conn)].filter(Boolean);
    setTimeout(() => {
      conns.forEach((c) => c.close());
      peers.forEach((p) => p.destroy());
    }, 100);
    hostPeers.clear();
    members.clear();
    hostConn = null;
    outPeer = null;
    role = null;
  }

  // Share the local playback state with everyone.
  function send(msg) {
    if (!ctx || !isValidState(msg)) return;
    const clean = sanitizeState(msg, ctx.nick);
    if (role === 'host') relay(clean);
    else if (role === 'guest') safeSend(hostConn, clean);
  }

  // Broadcast a room rename or move. The sender applies the change locally.
  function broadcast(msg) {
    if (role === 'host') relay(msg);
    else if (role === 'guest') safeSend(hostConn, msg);
  }

  function setNick(nick) {
    if (!ctx) return;
    ctx.nick = cleanName(nick);
    if (role === 'host') broadcastMembers();
    else if (role === 'guest') safeSend(hostConn, { type: 'hello', name: ctx.nick });
  }

  // Guests send their choice of main video to the host, who shares it with the room.
  // The host uses fromMemberId to avoid echoing the choice back to the sender.
  function setVideo(video, fromMemberId) {
    if (!ctx) return;
    const clean = sanitizeVideo(video);
    if (!clean) return;
    const changed = clean.key !== ctx.video?.key;
    ctx.video = clean;
    if (role === 'host') {
      relay({ type: 'video', video: clean }, fromMemberId);
      if (fromMemberId && changed) onVideo(clean);
    } else if (role === 'guest' && !fromMemberId) {
      safeSend(hostConn, { type: 'video', video: clean });
    }
  }

  return { join, leave, send, broadcast, setNick, setVideo: (video) => setVideo(video) };
}
