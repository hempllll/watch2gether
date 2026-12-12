// Nur Chrome: Offscreen-Dokument, das die WebRTC-Verbindungen hält (siehe rtc.js).

/* global createRtc */

function toBackground(kind, payload) {
  chrome.runtime.sendMessage({ from: 'offscreen', kind, ...payload }).catch(() => {});
}

const rtc = createRtc({
  onStatus: (patch) => toBackground('status', patch),
  onRemote: (msg) => toBackground('remote', { msg }),
  onNeedState: (reason) => toBackground('need-state', { reason })
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'offscreen') return;
  switch (msg.cmd) {
    case 'host':
      rtc.host(msg.server);
      break;
    case 'join':
      rtc.join(msg.code, msg.server);
      break;
    case 'send':
      rtc.send(msg.msg);
      break;
    case 'leave':
      rtc.leave();
      break;
  }
});
