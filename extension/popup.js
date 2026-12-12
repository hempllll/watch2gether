/* global inviteLink, parseInvite, videoKey */

const $ = (id) => document.getElementById(id);

let activeTab = null;
let data = null; // Zustand vom Hintergrund-Skript: aktueller Raum + nickname + rooms + inviteBase
let hasHostAccess = true;
let openMenu = null; // Raum-ID, deren Menü in der Liste aufgeklappt ist

const ALL_SITES = { origins: ['<all_urls>'] };
const send = (message) => chrome.runtime.sendMessage(message);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

function show(viewId) {
  for (const id of ['view-permission', 'view-home', 'view-room', 'view-error']) {
    $(id).hidden = id !== viewId;
  }
}

function siteOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

function linkFor(room) {
  return inviteLink(data.inviteBase, room.id, room.name);
}

async function copy(button, text, label) {
  await navigator.clipboard.writeText(text);
  button.textContent = 'Kopiert ✓';
  setTimeout(() => (button.textContent = label), 1500);
}

// ---------- Darstellung ----------

function render() {
  if (!data) return;
  $('btn-nick').textContent = `👤 ${data.nickname}`;

  if (!hasHostAccess) {
    $('btn-leave').hidden = true;
    $('other-tab').hidden = true;
    return show('view-permission');
  }

  const inRoom = Boolean(data.roomId);
  const otherTab = inRoom && activeTab && data.tabId !== activeTab.id;
  $('btn-leave').hidden = !inRoom || data.status === 'error';
  $('other-tab').hidden = !otherTab || data.status === 'error';

  if (data.status === 'error') {
    $('error-text').textContent = data.error || 'Unbekannter Fehler.';
    return show('view-error');
  }
  if (inRoom) return renderRoom(otherTab);
  return renderHome();
}

function renderHome() {
  const list = $('room-list');
  list.replaceChildren(
    ...data.rooms.map((room) => {
      const site = room.video?.title || siteOf(room.video?.url);
      const join = el('button', { className: 'small primary', textContent: 'Beitreten' });
      join.addEventListener('click', () => act({ kind: 'join-room', roomId: room.id, tabId: activeTab.id }));

      const more = el('button', { className: 'small icon', textContent: '⋯', title: 'Mehr' });
      more.addEventListener('click', () => {
        openMenu = openMenu === room.id ? null : room.id;
        renderHome();
      });

      const item = el(
        'li',
        { className: 'room-item' },
        el(
          'div',
          { className: 'room-line' },
          el(
            'div',
            { className: 'room-info' },
            el('strong', { textContent: room.name }),
            site ? el('span', { className: 'hint', textContent: `▶ ${site}` }) : null
          ),
          join,
          more
        )
      );

      if (openMenu === room.id) item.append(roomMenu(room));
      return item;
    })
  );
  $('room-list-empty').hidden = data.rooms.length > 0;
  show('view-home');
}

function roomMenu(room) {
  const copyBtn = el('button', { className: 'small', textContent: 'Link kopieren' });
  copyBtn.addEventListener('click', () => copy(copyBtn, linkFor(room), 'Link kopieren'));

  const renameBtn = el('button', { className: 'small', textContent: 'Umbenennen' });
  const removeBtn = el('button', { className: 'small danger-text', textContent: 'Entfernen' });
  removeBtn.addEventListener('click', () => {
    if (removeBtn.dataset.confirm) return act({ kind: 'remove-room', roomId: room.id });
    removeBtn.dataset.confirm = '1';
    removeBtn.textContent = 'Wirklich entfernen?';
  });

  const menu = el('div', { className: 'room-menu' }, copyBtn, renameBtn, removeBtn);
  renameBtn.addEventListener('click', () => {
    const input = el('input', { value: room.name, maxLength: 40 });
    const form = el('form', { className: 'row' }, input, el('button', { className: 'small primary', textContent: 'OK' }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      act({ kind: 'rename-room', roomId: room.id, name: input.value });
    });
    menu.replaceChildren(form);
    input.select();
  });
  return menu;
}

function renderRoom(otherTab) {
  $('room-title').textContent = data.roomName;

  const others = data.members.filter((m) => !m.self).length;
  const [dot, text] = {
    connecting: ['pending', 'Verbinde …'],
    reconnecting: ['pending', 'Verbindung wird wiederhergestellt …'],
    connected: [
      'ok',
      others === 0 ? 'Verbunden · du bist allein im Raum' : `Verbunden · ${others + 1} im Raum`
    ]
  }[data.status] || ['pending', '…'];
  $('status-dot').className = `dot ${dot}`;
  $('status-text').textContent = text;

  $('member-list').replaceChildren(
    ...(data.status === 'connected' ? data.members : []).map((m) =>
      el('li', { textContent: m.self ? `${m.name} (du)` : m.name, className: m.self ? 'self' : '' })
    )
  );

  const video = data.video;
  $('room-video').hidden = !video;
  if (video) {
    $('room-video-title').textContent = video.title || siteOf(video.url) || video.url;
    $('room-video-by').textContent = video.by ? `gewählt von ${video.by}` : '';
  }
  const elsewhere = video && !otherTab && videoKey(activeTab?.url) !== video.key;
  $('btn-open-video').hidden = !elsewhere;
  $('hint-no-video').hidden = Boolean(video);
  show('view-room');
}

async function refresh() {
  data = await send({ kind: 'get-state' });
  render();
}

async function act(message) {
  await send(message);
  openMenu = null;
  await refresh();
}

// ---------- Aktionen ----------

$('btn-nick').addEventListener('click', () => {
  $('form-nick').hidden = !$('form-nick').hidden;
  $('input-nick').value = data.nickname;
  $('input-nick').select();
});

$('form-nick').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('form-nick').hidden = true;
  await act({ kind: 'set-nickname', nickname: $('input-nick').value });
});

$('form-create').addEventListener('submit', async (e) => {
  e.preventDefault();
  await act({ kind: 'create-room', name: $('input-room-name').value, tabId: activeTab.id });
});

$('form-join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const invite = parseInvite($('input-invite').value);
  $('join-error').hidden = Boolean(invite);
  if (!invite) return;
  await act({ kind: 'join-room', roomId: invite.roomId, name: invite.name, tabId: activeTab.id });
});

$('btn-rename').addEventListener('click', () => {
  $('form-rename').hidden = !$('form-rename').hidden;
  $('input-rename').value = data.roomName;
  $('input-rename').select();
});

$('form-rename').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('form-rename').hidden = true;
  await act({ kind: 'rename-room', roomId: data.roomId, name: $('input-rename').value });
});

$('btn-copy-link').addEventListener('click', () =>
  copy($('btn-copy-link'), linkFor({ id: data.roomId, name: data.roomName }), 'Einladungslink kopieren')
);

$('btn-open-video').addEventListener('click', () => chrome.tabs.update(data.tabId, { url: data.video.url }));

$('btn-regenerate').addEventListener('click', () => ($('regenerate-confirm').hidden = false));
$('btn-regenerate-yes').addEventListener('click', async () => {
  $('regenerate-confirm').hidden = true;
  await act({ kind: 'regenerate-link' });
});

for (const id of ['btn-leave', 'btn-reset']) {
  $(id).addEventListener('click', () => act({ kind: 'leave' }));
}

$('link-goto-tab').addEventListener('click', async (e) => {
  e.preventDefault();
  const tab = await chrome.tabs.get(data.tabId);
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tab.id, { active: true });
  window.close();
});

$('btn-grant').addEventListener('click', () => {
  // Muss direkt im Klick passieren (ohne vorheriges await), sonst lehnt Firefox ab.
  chrome.permissions.request(ALL_SITES).then((granted) => {
    hasHostAccess = granted;
    render();
  });
});

// Live-Updates (Verbindungsstatus, Mitglieder, Räume, …)
chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === 'session' && changes.wt) || (area === 'sync' && (changes.rooms || changes.nickname))) refresh();
});

(async () => {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Chrome erteilt den Zugriff bei der Installation, Firefox (Manifest V3) nicht immer.
  hasHostAccess = await chrome.permissions.contains(ALL_SITES);
  await refresh();
})();
