// Content-Script für die Einladungsseite (GitHub Pages, siehe docs/index.html).
// Läuft auf allen Seiten, macht aber nur auf der Einladungsseite etwas: blendet dort
// den "Beitreten"-Button ein und versteckt die Installationsanleitung.

/* global DEFAULT_INVITE_BASE, parseInvite */

(async () => {
  if (window !== window.top || window.__watchTogetherInvite) return;
  window.__watchTogetherInvite = true;

  const { inviteBase } = await chrome.storage.local.get('inviteBase');
  if (!location.href.startsWith(inviteBase || DEFAULT_INVITE_BASE)) return;

  const slot = document.getElementById('wt-join-slot');
  if (!slot) return;
  document.documentElement.dataset.wtInstalled = '1';

  let pollTimer = null;

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  async function render() {
    clearTimeout(pollTimer);
    const invite = parseInvite(location.hash);
    if (!invite) {
      slot.replaceChildren(el('p', { className: 'wt-ok' }, '✓ Watch Together ist installiert.'));
      return;
    }

    const status = await send({ kind: 'invite-status', roomId: invite.roomId });
    const roomName = status?.roomName || invite.name || 'Watch Room';

    if (!status?.inRoom) {
      const button = el('button', { id: 'wt-join', className: 'wt-button' }, `Raum „${roomName}“ beitreten`);
      button.addEventListener('click', async () => {
        button.disabled = true;
        button.textContent = 'Trete bei …';
        await send({ kind: 'invite-join', roomId: invite.roomId, name: invite.name });
        render();
      });
      slot.replaceChildren(button);
      return;
    }

    let text;
    if (status.status !== 'connected') text = 'Verbinde mit dem Raum …';
    else if (status.hasVideo) text = 'Verbunden! Gleich öffnet sich das Hauptvideo des Raums …';
    else if (status.members <= 1) {
      text =
        'Du bist gerade allein im Raum. Öffne in diesem Tab ein Video – es wird das Hauptvideo, und wer später beitritt, landet automatisch dort.';
    } else text = 'Verbunden! Sobald jemand im Raum ein Video startet, geht es hier automatisch weiter.';

    slot.replaceChildren(el('p', { id: 'wt-status', className: 'wt-ok' }, text));
    pollTimer = setTimeout(render, 1000);
  }

  window.addEventListener('hashchange', render);
  render();
})();
