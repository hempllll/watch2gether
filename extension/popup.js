const $ = (id) => document.getElementById(id);

let activeTab = null;
let state = null;
let hasHostAccess = true;

const ALL_SITES = { origins: ['<all_urls>'] };

const formatCode = (code) => (code ? code.replace(/(.{4})(?=.)/g, '$1-') : '');

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function show(viewId) {
  for (const id of ['view-permission', 'view-idle', 'view-connecting', 'view-host', 'view-guest', 'view-error']) {
    $(id).hidden = id !== viewId;
  }
}

function render() {
  if (!state) return;
  if (!hasHostAccess) {
    $('btn-leave').hidden = true;
    $('other-tab').hidden = true;
    return show('view-permission');
  }
  const inSession = Boolean(state.role);
  const otherTab = inSession && activeTab && state.tabId !== activeTab.id;

  $('btn-leave').hidden = !inSession || state.status === 'error';
  $('other-tab').hidden = !otherTab || state.status === 'error';

  if (!inSession) return show('view-idle');
  if (state.status === 'error') {
    $('error-text').textContent = state.error || 'Unbekannter Fehler.';
    return show('view-error');
  }
  if (state.status !== 'connected') return show('view-connecting');

  if (state.role === 'host') {
    $('host-code').textContent = formatCode(state.code);
    $('host-peers').textContent =
      state.peers === 0
        ? 'Warte auf Freunde …'
        : state.peers === 1
          ? '1 Freund verbunden'
          : `${state.peers} Freunde verbunden`;
    return show('view-host');
  }

  $('guest-code').textContent = formatCode(state.code);
  const hostUrlDiffers = state.hostUrl && !otherTab && activeTab?.url !== state.hostUrl;
  $('btn-open-host').hidden = !hostUrlDiffers;
  return show('view-guest');
}

async function refresh() {
  state = await send({ kind: 'get-state' });
  render();
}

// ---------- Aktionen ----------

$('btn-start').addEventListener('click', async () => {
  state = await send({ kind: 'start', tabId: activeTab.id });
  render();
});

$('form-join').addEventListener('submit', async (e) => {
  e.preventDefault();
  state = await send({ kind: 'join', tabId: activeTab.id, code: $('input-code').value });
  render();
});

$('btn-copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(formatCode(state.code));
  $('btn-copy').textContent = 'Kopiert ✓';
  setTimeout(() => ($('btn-copy').textContent = 'Kopieren'), 1500);
});

for (const id of ['btn-leave', 'btn-cancel', 'btn-reset']) {
  $(id).addEventListener('click', async () => {
    state = await send({ kind: 'leave' });
    render();
  });
}

$('btn-open-host').addEventListener('click', () => {
  chrome.tabs.update(state.tabId, { url: state.hostUrl });
});

$('link-goto-tab').addEventListener('click', async (e) => {
  e.preventDefault();
  const tab = await chrome.tabs.get(state.tabId);
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tab.id, { active: true });
  window.close();
});

// Live-Updates (Verbindungsstatus, Anzahl Freunde, ...)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.wt) {
    state = changes.wt.newValue || null;
    if (!state) refresh();
    else render();
  }
});

$('btn-grant').addEventListener('click', () => {
  // Muss direkt im Klick passieren (ohne vorheriges await), sonst lehnt Firefox ab.
  chrome.permissions.request(ALL_SITES).then((granted) => {
    hasHostAccess = granted;
    render();
  });
});

(async () => {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Chrome erteilt den Zugriff bei der Installation, Firefox (Manifest V3) nicht immer.
  hasHostAccess = await chrome.permissions.contains(ALL_SITES);
  await refresh();
})();
