// Content-Script: läuft in jeder Seite (und jedem iframe), wird aber erst aktiv,
// wenn dieser Tab zu einer Watch-Together-Session gehört.

/* global videoKey */

(() => {
  if (window.__watchTogetherLoaded) return;
  window.__watchTogetherLoaded = true;

  const SCAN_MS = 1000; // wie oft nach dem (neuen) Haupt-Video gesucht wird
  const PING_MS = 20000; // Sicherheitsnetz: Firefox beendet untätige Hintergrund-Skripte nach 30 s
  const ECHO_MS = 1500; // so lange gelten Events, die zum angewendeten Remote-Zustand passen, als Echo
  const DRIFT_EVENT = 0.4; // Sekunden Abweichung, ab der bei Play/Pause/Seek nachgezogen wird
  const DRIFT_HEARTBEAT = 1.5; // großzügiger beim regelmäßigen Abgleich

  let active = false;
  let room = null; // Raum-Zustand vom Hintergrund-Skript (Name, Mitglieder, Hauptvideo, …)
  let lastHref = location.href;
  let video = null;
  let scanTimer = null;
  let pingTimer = null;
  let lastApplied = null; // { paused, time, rate, at } – zuletzt von Freunden übernommener Zustand

  // ---------- Video finden ----------

  // Seiten-spezifische Selektoren zuerst, danach: größtes <video> auf der Seite.
  const SITE_SELECTORS = ['#movie_player video', 'ytd-player video'];

  function findVideo() {
    for (const sel of SITE_SELECTORS) {
      const v = document.querySelector(sel);
      if (v) return v;
    }
    let best = null;
    let bestArea = -1;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        best = v;
        bestArea = area;
      }
    }
    return best;
  }

  function isAdPlaying() {
    return Boolean(document.querySelector('#movie_player.ad-showing'));
  }

  const EVENTS = ['play', 'pause', 'seeked', 'ratechange'];

  function bind(v) {
    if (video === v) return;
    if (video) EVENTS.forEach((e) => video.removeEventListener(e, onLocalEvent));
    video = v;
    if (video) EVENTS.forEach((e) => video.addEventListener(e, onLocalEvent));
  }

  function scan() {
    bind(findVideo());
    // YouTube wechselt Videos ohne Neuladen der Seite -> Adresse beobachten.
    if (location.href !== lastHref) {
      lastHref = location.href;
      renderBar();
    } else if (bar && room && window === window.top) {
      placeBar(); // YouTube baut Teile der Seite nachträglich (neu) auf
    }
  }

  // ---------- Aktivieren / Deaktivieren ----------

  function setActive(on) {
    if (on === active) return;
    active = on;
    if (on) {
      scan();
      scanTimer = setInterval(scan, SCAN_MS);
      pingTimer = setInterval(ping, PING_MS);
    } else {
      clearInterval(scanTimer);
      clearInterval(pingTimer);
      bind(null);
      hidePlayPrompt();
      room = null;
    }
    renderBar();
  }

  function ping() {
    // Nur der Top-Frame pingt, das reicht für den ganzen Tab.
    if (window !== window.top) return;
    chrome.runtime
      .sendMessage({ kind: 'ping' })
      .then((res) => {
        if (res && !res.active) setActive(false);
        else if (res?.room) setRoom(res.room);
      })
      .catch(() => {});
  }

  // ---------- Lokale Änderungen -> Freunde ----------

  function currentState(reason) {
    return {
      type: 'state',
      paused: video.paused,
      time: video.currentTime,
      rate: video.playbackRate,
      reason
    };
  }

  function sendState(reason) {
    if (!active || !video || isAdPlaying()) return;
    chrome.runtime.sendMessage({ kind: 'local-state', state: currentState(reason) }).catch(() => {});
  }

  // Ist dieses Event nur die Folge davon, dass wir gerade Remote-Zustand angewendet haben?
  function isEcho() {
    if (!lastApplied) return false;
    const age = Date.now() - lastApplied.at;
    if (age > ECHO_MS) return false;
    const expected = lastApplied.time + (lastApplied.paused ? 0 : (age / 1000) * lastApplied.rate);
    return video.paused === lastApplied.paused && Math.abs(video.currentTime - expected) < 0.5;
  }

  function onLocalEvent() {
    if (isEcho()) return;
    lastApplied = null; // eigene Aktion -> spätere Events sind kein Echo des letzten Syncs mehr
    hidePlayPrompt();
    sendState('event');
  }

  // ---------- Freunde -> lokales Video ----------

  function applyRemote(msg) {
    if (!video || isAdPlaying()) return;

    const drift = Math.abs(video.currentTime - msg.time);
    const limit = msg.reason === 'heartbeat' ? DRIFT_HEARTBEAT : DRIFT_EVENT;
    const needSeek = drift > limit;
    const needPlayPause = video.paused !== msg.paused;
    const needRate = msg.rate && video.playbackRate !== msg.rate;
    if (!needSeek && !needPlayPause && !needRate) return;

    lastApplied = {
      paused: msg.paused,
      time: needSeek ? msg.time : video.currentTime,
      rate: msg.rate || video.playbackRate,
      at: Date.now()
    };
    if (needRate) video.playbackRate = msg.rate;
    if (needSeek) video.currentTime = msg.time;
    if (needPlayPause) {
      if (msg.paused) {
        video.pause();
      } else {
        video.play().catch(() => showPlayPrompt());
      }
    }

    // Wer hat was gemacht? Nur bei echten Aktionen, nicht beim regelmäßigen Abgleich.
    if (msg.reason === 'event' && msg.by) {
      if (needPlayPause) showToast(`${msg.by} hat ${msg.paused ? 'pausiert' : 'abgespielt'}`);
      else if (needSeek) showToast(`${msg.by} hat zu ${formatTime(msg.time)} gespult`);
    }
  }

  function formatTime(seconds) {
    const s = Math.floor(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
  }

  // ---------- Kurze Hinweise im Video ("Lisa hat pausiert") ----------

  let toastBox = null;

  function showToast(text, action) {
    // Im Vollbild ist nur das Vollbild-Element sichtbar -> Hinweise dort anzeigen.
    const parent = document.fullscreenElement || document.documentElement;
    if (!toastBox || toastBox.parentNode !== parent) {
      toastBox?.remove();
      toastBox = document.createElement('div');
      toastBox.setAttribute('data-wt-toasts', '');
      Object.assign(toastBox.style, {
        position: 'fixed',
        top: '16px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 2147483647,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '6px',
        pointerEvents: 'none'
      });
      parent.appendChild(toastBox);
    }
    const toast = document.createElement('div');
    toast.setAttribute('data-wt-toast', '');
    toast.textContent = text;
    Object.assign(toast.style, {
      padding: '8px 14px',
      borderRadius: '999px',
      background: 'rgba(20, 20, 24, 0.85)',
      color: '#fff',
      font: '500 14px system-ui, sans-serif',
      boxShadow: '0 2px 10px rgba(0,0,0,.3)',
      transition: 'opacity .3s',
      opacity: '1'
    });
    if (action) {
      const button = document.createElement('button');
      button.textContent = action.label;
      Object.assign(button.style, {
        marginLeft: '10px',
        padding: '3px 10px',
        border: 'none',
        borderRadius: '999px',
        background: '#e5484d',
        color: '#fff',
        font: '600 13px system-ui, sans-serif',
        cursor: 'pointer',
        pointerEvents: 'auto'
      });
      button.addEventListener('click', () => {
        action.onClick();
        toast.remove();
      });
      toast.append(button);
    }
    toastBox.appendChild(toast);
    const visibleMs = action ? 8000 : 3000;
    setTimeout(() => (toast.style.opacity = '0'), visibleMs);
    setTimeout(() => toast.remove(), visibleMs + 400);
  }

  // ---------- Raum-Leiste auf der Seite ----------
  // YouTube: unter dem Player (über dem Titel). Andere Seiten: kleine schwebende Leiste unten links.
  // Shadow DOM, damit sich Seiten-CSS und unsere Styles nicht gegenseitig stören.

  let bar = null;
  let changedByOther = null; // Schlüssel eines Hauptvideos, das jemand anderes gerade neu gewählt hat

  const BAR_CSS = `
    :host { all: initial; display: block; }
    :host(.floating) { position: fixed; left: 16px; bottom: 16px; z-index: 2147483646; max-width: min(560px, calc(100vw - 32px)); }
    .wt {
      display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
      font: 400 14px/1.4 Roboto, system-ui, -apple-system, 'Segoe UI', sans-serif;
      color: var(--yt-spec-text-primary, #0f0f0f);
      background: var(--yt-spec-badge-chip-background, rgba(0, 0, 0, 0.05));
      border-radius: 12px; padding: 8px 12px; margin: 12px 0 0;
    }
    :host(.floating) .wt {
      margin: 0; color: #fff; background: rgba(24, 24, 27, 0.92);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
    }
    .logo { width: 20px; height: 20px; flex: none; }
    .text { flex: 1; min-width: 180px; }
    .text b { font-weight: 600; }
    .sub { opacity: 0.7; }
    .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; }
    .ok { background: #30a46c; } .warn { background: #f5a524; }
    .actions { display: flex; gap: 6px; flex-wrap: wrap; }
    button {
      font: 500 13px/1 Roboto, system-ui, sans-serif; padding: 8px 12px; border-radius: 18px; border: none; cursor: pointer;
      color: var(--yt-spec-text-primary, #0f0f0f); background: var(--yt-spec-10-percent-layer, rgba(0, 0, 0, 0.1));
    }
    :host(.floating) button { color: #fff; background: rgba(255, 255, 255, 0.15); }
    button.primary, :host(.floating) button.primary { background: #e5484d; color: #fff; }
    button:hover { filter: brightness(1.1); }
  `;

  // Logo direkt eingebettet (Bilder der Extension dürfte die Seite nicht laden).
  const LOGO_SVG = `<svg class="logo" viewBox="0 0 20 20" aria-hidden="true"><rect width="20" height="20" rx="4.4" fill="#e5484d"/><path d="M7.2 5.2v8l6.8-4z" fill="#fff"/><circle cx="7.6" cy="16" r="1.4" fill="#fff"/><circle cx="12.4" cy="16" r="1.4" fill="#fff"/></svg>`;

  function ensureBar() {
    if (bar) return bar;
    const host = document.createElement('watch-together-bar');
    host.setAttribute('data-wt-bar', '');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${BAR_CSS}</style><div class="wt"></div>`;
    root.addEventListener('click', (e) => {
      const action = e.target.closest('button')?.dataset.action;
      if (action) chrome.runtime.sendMessage({ kind: action }).catch(() => {});
    });
    bar = { host, root, box: root.querySelector('.wt') };
    return bar;
  }

  function placeBar() {
    // YouTube-Videoseite: unter dem Player einhängen. Sonst schwebend.
    const below = document.querySelector('ytd-watch-flexy:not([hidden]) #below');
    if (below && location.pathname === '/watch') {
      if (bar.host.parentNode !== below || below.firstElementChild !== bar.host) below.prepend(bar.host);
      bar.host.classList.remove('floating');
    } else {
      if (bar.host.parentNode !== document.documentElement) document.documentElement.append(bar.host);
      bar.host.classList.add('floating');
    }
  }

  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  function renderBar() {
    if (window !== window.top) return;
    if (!active || !room) {
      bar?.host.remove();
      return;
    }
    ensureBar();
    placeBar();

    const name = `<b>${esc(room.roomName)}</b>`;
    const title = room.video ? `„${esc(room.video.title || room.video.url)}“` : '';
    const hereKey = videoKey(location.href);
    const pageHasVideo = Boolean(hereKey && document.querySelector('video'));
    const btn = (action, label, primary) => `<button data-action="${action}"${primary ? ' class="primary"' : ''}>${label}</button>`;
    let text;
    let actions = '';

    if (room.status !== 'connected') {
      text = `<span class="dot warn"></span>${name} · ${room.status === 'reconnecting' ? 'Verbindung wird wiederhergestellt …' : 'Verbinde …'}`;
    } else if (!room.video) {
      text = `<span class="dot warn"></span>${name} · <span class="sub">Noch kein Hauptvideo – starte ein Video, dann wird es das Hauptvideo.</span>`;
      if (pageHasVideo) actions = btn('set-video', 'Zum Hauptvideo machen', true);
    } else if (hereKey === room.video.key) {
      changedByOther = null;
      text = `<span class="dot ok"></span><b>Hauptvideo</b> von ${name} · <span class="sub">${esc(room.members.join(', '))}</span>`;
    } else {
      const byOther = changedByOther === room.video.key;
      text = byOther
        ? `<span class="dot warn"></span><b>${esc(room.video.by)}</b> hat ${title} als Hauptvideo von ${name} gewählt.`
        : `<span class="dot warn"></span>Nicht das Hauptvideo von ${name} – Sync pausiert. <span class="sub">Hauptvideo: ${title}</span>`;
      actions = btn('goto-video', byOther ? 'Wechseln' : 'Zurück zum Hauptvideo', true);
      if (pageHasVideo) actions += btn('set-video', 'Dieses zum Hauptvideo machen');
    }

    bar.box.innerHTML = `${LOGO_SVG}<span class="text">${text}</span><span class="actions">${actions}</span>`;
  }

  function setRoom(next) {
    const prev = room;
    room = next;
    // Jemand anderes hat ein neues Hauptvideo gewählt -> Hinweis mit "Wechseln" (sichtbar auch im Vollbild).
    const changed = prev?.video && next?.video && prev.video.key !== next.video.key;
    if (changed && next.video.by !== next.nickname && videoKey(location.href) !== next.video.key) {
      changedByOther = next.video.key;
      showToast(`${next.video.by} hat ein neues Hauptvideo gewählt`, {
        label: 'Wechseln',
        onClick: () => chrome.runtime.sendMessage({ kind: 'goto-video' }).catch(() => {})
      });
    }
    renderBar();
  }

  // Browser blockieren Autoplay mit Ton ohne vorherigen Klick -> kleinen Hinweis anzeigen.
  let prompt = null;

  function showPlayPrompt() {
    if (prompt || !video) return;
    prompt = document.createElement('button');
    prompt.textContent = '▶ Watch Together: Klicken, um mitzuschauen';
    Object.assign(prompt.style, {
      position: 'fixed',
      bottom: '24px',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: 2147483647,
      padding: '12px 20px',
      border: 'none',
      borderRadius: '999px',
      background: '#e5484d',
      color: '#fff',
      font: '600 15px system-ui, sans-serif',
      boxShadow: '0 4px 16px rgba(0,0,0,.35)',
      cursor: 'pointer'
    });
    prompt.addEventListener('click', () => {
      video?.play().catch(() => {});
      hidePlayPrompt();
    });
    document.documentElement.appendChild(prompt);
  }

  function hidePlayPrompt() {
    prompt?.remove();
    prompt = null;
  }

  // ---------- Nachrichten vom Service Worker ----------

  chrome.runtime.onMessage.addListener((msg) => {
    switch (msg?.kind) {
      case 'session':
        setActive(msg.active);
        break;
      case 'report-state':
        setActive(true);
        sendState(msg.reason);
        break;
      case 'apply':
        setActive(true);
        applyRemote(msg.msg);
        break;
      case 'toast':
        // Beitreten/Verlassen: nur im obersten Frame anzeigen, sonst doppelt.
        if (active && window === window.top) showToast(msg.text);
        break;
      case 'room':
        if (window === window.top) {
          setActive(true);
          setRoom(msg.room);
        }
        break;
    }
  });

  // Nach dem Laden (z. B. neue Seite im Session-Tab) fragen, ob wir aktiv sein sollen.
  chrome.runtime
    .sendMessage({ kind: 'hello' })
    .then((res) => {
      setActive(Boolean(res?.active));
      if (res?.room) setRoom(res.room);
    })
    .catch(() => {});
})();
