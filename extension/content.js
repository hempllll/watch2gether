// Content-Script: läuft in jeder Seite (und jedem iframe), wird aber erst aktiv,
// wenn dieser Tab zu einer Watch-Together-Session gehört.

(() => {
  if (window.__watchTogetherLoaded) return;
  window.__watchTogetherLoaded = true;

  const SCAN_MS = 1000; // wie oft nach dem (neuen) Haupt-Video gesucht wird
  const PING_MS = 20000; // Sicherheitsnetz: Firefox beendet untätige Hintergrund-Skripte nach 30 s
  const ECHO_MS = 1500; // so lange gelten Events, die zum angewendeten Remote-Zustand passen, als Echo
  const DRIFT_EVENT = 0.4; // Sekunden Abweichung, ab der bei Play/Pause/Seek nachgezogen wird
  const DRIFT_HEARTBEAT = 1.5; // großzügiger beim regelmäßigen Abgleich

  let active = false;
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
    }
  }

  function ping() {
    // Nur der Top-Frame pingt, das reicht für den ganzen Tab.
    if (window !== window.top) return;
    chrome.runtime
      .sendMessage({ kind: 'ping' })
      .then((res) => res && !res.active && setActive(false))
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

  function showToast(text) {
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
    toastBox.appendChild(toast);
    setTimeout(() => (toast.style.opacity = '0'), 3000);
    setTimeout(() => toast.remove(), 3400);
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
    }
  });

  // Nach dem Laden (z. B. neue Seite im Session-Tab) fragen, ob wir aktiv sein sollen.
  chrome.runtime
    .sendMessage({ kind: 'hello' })
    .then((res) => setActive(Boolean(res?.active)))
    .catch(() => {});
})();
