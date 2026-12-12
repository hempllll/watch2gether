# Watch Together

Browser-Extension für **Chrome und Firefox**, mit der man Videos gemeinsam mit Freunden schauen kann. Einer startet eine Session und bekommt einen Code. Die anderen geben den Code ein. Danach werden **Play, Pause, Spulen und Wiedergabegeschwindigkeit** zwischen allen synchronisiert.

- Optimiert für **YouTube**, funktioniert aber auf jeder Seite mit einem HTML5-`<video>`-Player (auch in iframes).
- **Kein eigener Server nötig:** Die Browser verbinden sich direkt per WebRTC (Peer-to-Peer). Zum gegenseitigen Finden wird der kostenlose öffentliche [PeerJS](https://peerjs.com)-Server genutzt.
- **Browserübergreifend:** Chrome- und Firefox-Nutzer können in derselben Session sein.
- Jeder braucht das Video selbst (z. B. dasselbe YouTube-Video oder denselben Streaming-Account). Übertragen werden nur Steuerbefehle, kein Bild und kein Ton.

## Installation

Für beide Browser wird derselbe Ordner `extension/` verwendet. Zuerst das Repo herunterladen: auf GitHub **Code → Download ZIP** klicken und entpacken, oder:

```bash
git clone https://github.com/hempllll/watch2gether
```

### Chrome (auch Edge, Brave, Opera)

1. `chrome://extensions` öffnen.
2. Oben rechts den **Entwicklermodus** einschalten.
3. **„Entpackte Erweiterung laden“** klicken und den Ordner `extension/` auswählen.
4. Optional: Über das Puzzle-Symbol in der Toolbar die Extension anpinnen.

Die Extension bleibt nach einem Neustart installiert. Nach Code-Änderungen auf der Extension-Karte auf das Neu-laden-Symbol klicken.

### Firefox (ab Version 128)

**Zum Ausprobieren (bis zum nächsten Firefox-Neustart):**

1. `about:debugging#/runtime/this-firefox` öffnen.
2. **„Temporäres Add-on laden…“** klicken und die Datei `extension/manifest.json` auswählen.
3. Beim ersten Öffnen des Popups ggf. **„Zugriff erlauben“** klicken. Firefox erteilt Manifest-V3-Add-ons den Zugriff auf Webseiten nicht immer automatisch, ohne ihn kann die Extension das Video nicht steuern.

**Dauerhaft installieren:** Firefox installiert dauerhaft nur von Mozilla signierte Add-ons. Das Signieren ist kostenlos, auch als **„nicht gelistet“**, also ohne öffentlichen Store-Eintrag, nur zum Teilen mit Freunden:

1. Auf [addons.mozilla.org](https://addons.mozilla.org/developers/) ein Entwicklerkonto anlegen und unter *Tools → Manage API Keys* einen API-Schlüssel erzeugen.
2. Signieren:
   ```bash
   WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… npm run firefox:sign
   ```
3. Die erzeugte `.xpi`-Datei (im Ordner `web-ext-artifacts/`) per Drag-and-drop in Firefox ziehen und an Freunde weitergeben.

Alternativ kann man den Ordner `extension/` als ZIP manuell auf addons.mozilla.org hochladen (*Submit a New Add-on → On your own*).

## Benutzung

1. **Host:** Video öffnen, auf das Extension-Icon klicken, **„Session starten“** wählen und den Code (z. B. `K7QF-2M9X`) an die Freunde schicken.
2. **Freunde:** Dasselbe Video öffnen, auf das Icon klicken, den Code eingeben und **„Beitreten“** wählen. Ist ein Freund auf einer anderen Seite, kann er im Popup **„Video des Hosts öffnen“** klicken.
3. Ab jetzt kann jeder pausieren, abspielen oder spulen, und alle anderen folgen.

Die Session gehört zu dem Tab, in dem sie gestartet wurde. Wird der Tab geschlossen, endet die Session. Tabs, die schon vor der Installation offen waren, funktionieren ohne Neuladen.

> Falls ein Browser automatisches Abspielen blockiert, erscheint unten im Video ein Button „Klicken, um mitzuschauen“.

## Wie es funktioniert

```
 Popup ──► Hintergrund-Skript (background.js) ◄──► WebRTC-Schicht (rtc.js, PeerJS)
                    ▲                                      ▲
                    │ Play/Pause/Zeit                      │ WebRTC-Datenkanal
                    ▼                                      ▼
          Content-Script im Video-Tab              Freunde (Chrome oder Firefox)
```

| Datei | Aufgabe |
|---|---|
| `extension/content.js` | Findet das Haupt-Video der Seite, meldet lokale Play/Pause/Seek-Events und wendet Remote-Zustand an. Echos werden erkannt, damit es keine Endlosschleifen gibt. |
| `extension/background.js` | Speichert den Session-Zustand (`chrome.storage.session`) und leitet Nachrichten zwischen Popup, Tab und WebRTC-Schicht weiter. |
| `extension/rtc.js` | PeerJS-Verbindungen. Der Host ist der Mittelpunkt: Er leitet Nachrichten an alle Gäste weiter und schickt alle 3 s einen Heartbeat, damit niemand auseinanderläuft. |
| `extension/offscreen.*` | Nur Chrome: Offscreen-Dokument, in dem `rtc.js` läuft (siehe unten). |
| `extension/popup.*` | Oberfläche zum Starten, Beitreten und Verlassen. |
| `extension/vendor/peerjs.min.js` | PeerJS 1.5.5. Wird lokal mitgeliefert, weil Manifest V3 keinen nachgeladenen Code erlaubt. |

**Chrome vs. Firefox:** Beide nutzen dasselbe Manifest. Chrome startet `background.js` als Service Worker. Der kann kein WebRTC, deshalb läuft `rtc.js` dort in einem Offscreen-Dokument. Firefox kennt keine Offscreen-Dokumente, dafür ist sein Hintergrund-Skript eine Event Page mit WebRTC. Dort lädt das Manifest (`background.scripts`) `rtc.js` direkt mit. Jeder Browser ignoriert den Teil des Manifests, den er nicht braucht.

**Synchronisation:** Bei jedem Play, Pause, Seek oder Geschwindigkeitswechsel wird `{ paused, time, rate }` an alle geschickt. Empfänger springen nur, wenn sie mehr als 0,4 s abweichen (beim Heartbeat erst ab 1,5 s), damit es nicht ruckelt. Auf YouTube wird während Werbung nichts gesendet oder angewendet.

### Eigener PeerJS-Server (optional)

Soll der öffentliche Server nicht genutzt werden, kann man einen eigenen betreiben (`npx peerjs --port 9000`) und ihn in der Konsole des Hintergrund-Skripts eintragen:

```js
chrome.storage.local.set({ peerServer: { host: 'mein-server.example', port: 443, path: '/', secure: true } })
```

Die Konsole findet man in Chrome unter `chrome://extensions` → *Service Worker*, in Firefox unter `about:debugging` → *Untersuchen*.

## Entwicklung

```bash
npm install
npm test               # alle E2E-Tests (Chrome, und Firefox falls vorhanden)
npm run test:chrome    # nur Chrome <-> Chrome
npm run test:firefox   # nur Firefox <-> Firefox und Chrome <-> Firefox
npm run firefox:run    # Firefox mit geladener Extension starten (web-ext)
npm run zip            # extension/ als ZIP packen (Chrome Web Store / addons.mozilla.org)
npm run icons          # Icons neu erzeugen (benötigt Python + Pillow)
```

Die Tests starten echte Browser mit geladener Extension und einen lokalen PeerJS-Server. Sie prüfen Beitreten, Play, Pause und Seek in beide Richtungen, Heartbeat-Sync, falsche Codes, das Verlassen und in Firefox, dass eine Session die Leerlauf-Grenze des Hintergrund-Skripts übersteht. Kombinationen: Chrome↔Chrome, Firefox↔Firefox, Chrome↔Firefox.

Voraussetzungen:

- **Chrome-Tests:** Playwright mit Chromium und `ffmpeg` für das Testvideo.
- **Firefox-Tests:** `firefox` und `geckodriver` im `PATH`, oder über `FIREFOX_BIN` und `GECKODRIVER_BIN` angegeben. Ohne die beiden werden die Firefox-Tests übersprungen.

## Bekannte Grenzen / Ideen

- Hinter sehr restriktiven Netzwerken (manche Firmen- oder Mobilfunknetze) kann eine direkte WebRTC-Verbindung scheitern.
- Bei Seiten mit eigenem, nicht-HTML5-Player (z. B. DRM-Player mit Sonderlogik) kann Spulen eingeschränkt sein. Netflix z. B. mag direktes Setzen von `currentTime` nicht.
- Firefox für Android ist nicht getestet.
- Mögliche Erweiterungen: Chat, Anzeige wer pausiert hat, Host-only-Steuerung, automatisches Mitnavigieren zum nächsten Video.

## Lizenz

MIT
