// This content script runs on every page. Only the invite page (docs/index.html)
// gets a Join button in place of the installation instructions.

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
      slot.replaceChildren(el('p', { className: 'wt-ok' }, '✓ Watch Together is installed.'));
      return;
    }

    const status = await send({ kind: 'invite-status', roomId: invite.roomId });
    const roomName = status?.roomName || invite.name || 'Watch Room';

    if (!status?.inRoom) {
      const button = el('button', { id: 'wt-join', className: 'wt-button' }, `Join “${roomName}”`);
      button.addEventListener('click', async () => {
        button.disabled = true;
        button.textContent = 'Joining…';
        await send({ kind: 'invite-join', roomId: invite.roomId, name: invite.name });
        render();
      });
      slot.replaceChildren(button);
      return;
    }

    let text;
    if (status.status !== 'connected') text = 'Connecting to the room…';
    else if (status.hasVideo) text = 'Connected! Opening the room’s main video…';
    else if (status.members <= 1) {
      text =
        'You’re the only one here. Play a video in this tab to make it the main video. Anyone who joins by invite link will go straight to it.';
    } else text = 'Connected! When someone starts a video, it will open here automatically.';

    slot.replaceChildren(el('p', { id: 'wt-status', className: 'wt-ok' }, text));
    pollTimer = setTimeout(render, 1000);
  }

  window.addEventListener('hashchange', render);
  render();
})();
