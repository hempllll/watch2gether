# Watch Together

Watch videos with friends in **Chrome and Firefox**. Create a **Watch Room**, share its invite link once, and come back whenever you like. When anyone plays, pauses, seeks, or changes the playback speed, everyone watching the room’s **main video** stays in sync.

- Mix Chrome and Firefox in the same room.
- Watch on YouTube or other sites with an HTML5 `<video>` player, including players in iframes.
- Browse other videos without interrupting the room. A bar on the page lets you return to the main video or choose a new one.
- See who’s in the room and get brief notifications such as “Lisa paused.”
- Connect directly over WebRTC. The public [PeerJS](https://peerjs.com) server helps browsers find each other, and GitHub Pages hosts the invite page. You can run the extension without hosting a server.

Each person needs access to the video, including any required streaming subscription. Watch Together shares playback controls and room information. Each browser streams the audio and video directly from the video site.

## Installation

Both browsers use the same [`extension/`](extension/) folder. [Download the ZIP file](https://github.com/hempllll/watch2gether/archive/refs/heads/main.zip) and extract it, or clone the repository.

```bash
git clone https://github.com/hempllll/watch2gether
cd watch2gether
```

### Chrome, Edge, Brave, and Opera

1. Open `chrome://extensions` in Chrome or the extensions page in your browser.
2. Turn on **Developer mode** in the top right.
3. Click **Load unpacked** and select the `extension/` folder.
4. To keep Watch Together handy, open the extensions menu in the toolbar and pin it.

The extension stays installed when you restart the browser. After editing the code, click the reload icon on the extension card.

### Firefox 128 or later

To try the extension until the next Firefox restart, follow these steps.

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `extension/manifest.json`.
3. Open the Watch Together popup. If you see **Allow access**, click it so the extension can control videos on websites.

For a permanent installation, use a Mozilla-signed `.xpi` file. You can sign an add-on for free and distribute it privately as an **unlisted** extension.

1. Create a developer account on [addons.mozilla.org](https://addons.mozilla.org/developers/) and generate credentials under **Tools → Manage API Keys**.
2. From the repository root, run the signing command with your credentials.

   ```bash
   WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… npm run firefox:sign
   ```

3. Drag the signed `.xpi` file from `web-ext-artifacts/` into Firefox. You can share this file with friends.

You can also run `npm run zip` and upload the resulting ZIP file on addons.mozilla.org under **Submit a New Add-on → On your own**.

## Watch together

1. **Pick a nickname.** Click your name in the top right of the popup. Your nickname appears in every room.
2. **Create a room.** Open a video, click the extension icon, enter a room name such as “Movie Night,” and click **Create**. Play the video to make it the room’s main video.
3. **Invite friends.** Click **Copy invite link** and share the link. Friends who open it can click **Join “Movie Night”** to go straight to the main video. The invite page shows installation instructions to anyone who still needs the extension.
4. **Control playback together.** Anyone can play, pause, skip to another point, or change the speed. If your browser blocks autoplay, click **▶ Click to watch together** near the bottom of the video.
5. **Come back later.** Open the popup and click **Join** next to a saved room under **My rooms**. Saved rooms and your nickname sync across your devices through `chrome.storage.sync` when browser sync is enabled.

You can also paste a link or type a code such as `K7QF2-M9XAB-CDEFG-HJKLM` into **Invite link or code**. Codes work in either case, with or without hyphens.

The room stays attached to the tab where you joined. Closing that tab or clicking **Leave room** leaves the room. To rename the room for everyone currently connected, click the pencil next to its name.

**Anyone with the invite link or code can join.** If you need to replace a shared link, click **Create new link** and confirm. Everyone currently connected moves to a new room ID automatically. Send the new link to anyone who was away. The old link no longer leads to your group.

### Choose the main video

The first video anyone plays in a new room becomes the main video. After that, switching to another page only affects your own tab until you choose a new main video.

| What you want to do | How to do it |
| --- | --- |
| Browse other videos | Open another video in the room tab. The bar says **Sync paused** and shows the room’s main video. |
| Return to the group | Click **Back to main video** in the bar or **Go to main video** in the popup. |
| Pick a new video for the room | Open it in the room tab and click **Set as main video**. Everyone else can choose when to switch. |
| Follow someone else’s choice | Click **Switch** when a notification such as “Lisa chose a new main video” appears. |

On YouTube the bar sits below the player. On other sites it floats in the bottom left. Notifications appear at the top of the screen, including in fullscreen mode.

The room remembers the main video across host changes. Joining through an invite page opens that video automatically. Joining through **My rooms** keeps you on your current page and offers a way back.

Watch Together recognizes YouTube videos by ID, so a watch URL with a timestamp, a `youtu.be` link, and a Shorts URL can all refer to the same video. On other sites it compares the URL’s origin and path, ignoring query parameters, fragments, and trailing slashes.

## How it works

```text
Popup ◄──► Background script ◄──► WebRTC (PeerJS)
                  ▲                      ▲
                  │ Playback state       │ Data channels
                  ▼                      ▼
           Video tab and frames      Other room members
```

| File | Responsibility |
| --- | --- |
| [`extension/content.js`](extension/content.js) | Finds the player, reports local events, applies remote changes, suppresses feedback loops, and displays the room bar and notifications. |
| [`extension/invite.js`](extension/invite.js) | Adds the Join button and connection status to the invite page. |
| [`extension/background.js`](extension/background.js) | Stores the current room in `chrome.storage.session`, saves rooms and nicknames in `chrome.storage.sync`, and routes messages between the popup, tab, and WebRTC layer. |
| [`extension/rtc.js`](extension/rtc.js) | Elects and replaces the host, tracks members, checks connections, and relays room updates. |
| [`extension/shared.js`](extension/shared.js) | Generates room IDs, builds and parses invites, and identifies videos with `videoKey()`. |
| [`extension/offscreen.html`](extension/offscreen.html) and [`offscreen.js`](extension/offscreen.js) | Run WebRTC in an offscreen document in Chrome. |
| [`extension/popup.html`](extension/popup.html), [`popup.css`](extension/popup.css), and [`popup.js`](extension/popup.js) | Provide controls for rooms, nicknames, and invitations. |
| [`extension/vendor/peerjs.min.js`](extension/vendor/peerjs.min.js) | Bundles PeerJS 1.5.5 locally to meet Manifest V3’s restrictions on remote code. |
| [`docs/index.html`](docs/index.html) | Displays the invitation, room code, and installation instructions on GitHub Pages. |

### How rooms choose a host

A room ID contains 20 random characters from a 32-character alphabet, giving 100 bits of randomness. Members connect in a star topology. One browser hosts the room and relays updates between members. Everyone has the same playback controls.

- **Joining.** The host claims an address of the form `watchroom-<room-id>-<n>` on the PeerJS signaling server. Each numbered address, or slot, can have only one owner. A new member tries slots starting at 0. If a slot is free, they claim it and become the host. If the owner responds, they join as a guest. Otherwise they try the next slot.
- **Replacing the host.** The host and guests exchange pings every 2 seconds. If the host leaves or goes silent for 7 seconds, guests try to claim slot `n+1`. One becomes the new host and the others reconnect. Moving to a new slot avoids waiting for the server to release the crashed host’s address. In local tests, a normal handoff takes about a second and recovery from a crash takes about 8–9 seconds.
- **Reuniting the room.** The host claims free lower slots so new arrivals can find it quickly. It also checks higher slots for another host. If a network interruption split the room, the group can move to the higher slot and reconnect.

### Playback and browser support

On play, pause, seek, or speed changes, the extension sends `{ paused, time, rate }` to the room. A browser seeks only if its playback position differs by more than 0.4 seconds. The host also sends a playback update every 3 seconds. These periodic updates allow 1.5 seconds of drift to avoid unnecessary jumps. During YouTube ads, the extension skips outgoing and incoming playback updates.

Both browsers use the same manifest. Chrome runs `background.js` in a service worker, so an offscreen document handles WebRTC. Firefox runs the background script in an event page with WebRTC support and loads `rtc.js` through `background.scripts`.

### Host the invite page

The invite page lives in [`docs/`](docs/). In the repository’s **Settings → Pages**, choose **Deploy from a branch**, select `main` and `/docs`, and save. For a fork, set `DEFAULT_INVITE_BASE` in [`extension/shared.js`](extension/shared.js) to your own Pages URL.

The invite link stores the room ID and name in the URL fragment after `#`. The browser omits the fragment when requesting the page from GitHub Pages. When you join, the extension uses the room ID to find peers on the signaling server.

### Use your own PeerJS server

You can start a local PeerJS server with `npx peerjs --port 9000`. To connect to your own server, open the background console in each browser. In Chrome, click **Service worker** on the extension card at `chrome://extensions`. In Firefox, click **Inspect** at `about:debugging`.

For a server available over HTTPS, replace the example hostname and port with your own.

```js
chrome.storage.local.set({ peerServer: { host: 'my-server.example', port: 443, path: '/', secure: true } })
```

## Development

Use Node.js and npm for the development commands. The tests also need Playwright with Chromium, `ffmpeg` to generate the test video, and the Unix tools `ps` and `pgrep` to simulate a host crash.

```bash
npm ci
npm install --no-save playwright
npx playwright install chromium
npm test               # Run three browsers, including Firefox when available
npm run test:chrome    # Run all three participants in Chromium
npm run firefox:run    # Launch Firefox with the extension loaded using web-ext
npm run zip            # Package extension/ as watch-together.zip
npm run icons          # Regenerate the icons with Python 3 and Pillow
npm run vendor         # Refresh the bundled PeerJS file from node_modules
```

For the cross-browser test, install `zip` and put `firefox` and `geckodriver` on your `PATH`, or set `FIREFOX_BIN` and `GECKODRIVER_BIN` to their executable paths. If either is missing, the test runs three Chromium instances. Firefox 150.0.1 with geckodriver 0.36.0 is a tested combination.

The [end-to-end test](tests/e2e.mjs) starts a local PeerJS server and serves the invite page and video fixtures. Three browsers with the extension installed exercise the full room lifecycle.

- Create a room, select the first main video automatically, and join by link or code.
- Verify invite redirects, playback in both directions, notifications, and switching between videos.
- Rename the room, change a nickname, and stay connected past Firefox’s background idle timeout.
- Leave, rejoin, freeze the host process, and reconnect while the old host still holds its address.
- Replace the invite link, remove a saved room, check YouTube URL matching, and reject invalid invites.

## Known limitations and ideas

- Some corporate and mobile networks block direct WebRTC connections.
- Custom players and some streaming services restrict seeking. Netflix, for example, may ignore changes to `currentTime`.
- Firefox for Android is untested.
- Possible additions include chat, host-only playback controls, and an option to follow the next video automatically.

## License

[MIT](LICENSE)
