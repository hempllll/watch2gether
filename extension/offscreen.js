// Chrome uses this offscreen document to keep WebRTC connections open (see rtc.js).

/* global createRtc */

function toBackground(kind, payload) {
  chrome.runtime.sendMessage({ from: 'offscreen', kind, ...payload }).catch(() => {});
}

const rtc = createRtc({
  onStatus: (patch) => toBackground('status', { patch }),
  onRemote: (msg) => toBackground('remote', { msg }),
  onNeedState: (reason) => toBackground('need-state', { reason }),
  onEvent: (text) => toBackground('event', { text }),
  onMeta: (name) => toBackground('meta', { name }),
  onMove: (roomId) => toBackground('move', { roomId }),
  onVideo: (video) => toBackground('video', { video })
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'offscreen') return;
  switch (msg.cmd) {
    case 'join':
      rtc.join(msg.options);
      break;
    case 'send':
      rtc.send(msg.msg);
      break;
    case 'broadcast':
      rtc.broadcast(msg.msg);
      break;
    case 'nick':
      rtc.setNick(msg.nick);
      break;
    case 'video':
      rtc.setVideo(msg.video);
      break;
    case 'leave':
      rtc.leave();
      break;
  }
});
