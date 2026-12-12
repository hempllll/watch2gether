# Watch Together

Chrome-Extension, mit der man Videos gemeinsam mit Freunden schauen kann. Einer startet eine Session und bekommt einen Code. Die anderen geben den Code ein. Danach werden **Play, Pause, Spulen und Wiedergabegeschwindigkeit** zwischen allen synchronisiert.

- Optimiert für **YouTube**, funktioniert aber auf jeder Seite mit einem HTML5-`<video>`-Player (auch in iframes).
- **Kein eigener Server nötig:** Die Browser verbinden sich direkt per WebRTC (Peer-to-Peer). Zum gegenseitigen Finden wird der kostenlose öffentliche [PeerJS](https://peerjs.com)-Server genutzt.
- Jeder braucht das Video selbst (z. B. dasselbe YouTube-Video oder denselben Streaming-Account). Übertragen werden nur Steuerbefehle, kein Bild und kein Ton.

## Installation (Entwicklermodus)

1. Repo klonen oder als ZIP herunterladen.
2. In Chrome `chrome://extensions` öffnen.
3. Oben rechts den **Entwicklermodus** einschalten.
4. **„Entpackte Erweiterung laden“** klicken und den Ordner `extension/` auswählen.

Alle, die mitschauen wollen, installieren die Extension auf dieselbe Weise.

## Benutzung

1. **Host:** Video öffnen, auf das Extension-Icon klicken, **„Session starten“** wählen und den Code (z. B. `K7QF-2M9X`) an die Freunde schicken.
2. **Freunde:** Dasselbe Video öffnen, auf das Icon klicken, den Code eingeben und **„Beitreten“** wählen. Ist ein Freund auf einer anderen Seite, kann er im Popup **„Video des Hosts öffnen“** klicken.
3. Ab jetzt kann jeder pausieren, abspielen oder spulen, und alle anderen folgen.

Die Session gehört zu dem Tab, in dem sie gestartet wurde. Wird der Tab geschlossen, endet die Session.

> Falls ein Browser automatisches Abspielen blockiert, erscheint unten im Video ein Button „Klicken, um mitzuschauen“.

## Wie es funktioniert

```
 Popup ──► Service Worker (background.js) ◄──► Offscreen-Dokument (offscreen.js, PeerJS/WebRTC)
                    ▲                                      ▲
                    │ Play/Pause/Zeit                      │ WebRTC-Datenkanal
                    ▼                                      ▼
          Content-Script im Video-Tab              Freunde (gleiche Extension)
```

| Datei | Aufgabe |
|---|---|
| `extension/content.js` | Findet das Haupt-Video der Seite, meldet lokale Play/Pause/Seek-Events und wendet Remote-Zustand an. Echos werden erkannt, damit es keine Endlosschleifen gibt. |
| `extension/background.js` | Service Worker: speichert den Session-Zustand (`chrome.storage.session`) und leitet Nachrichten zwischen Popup, Tab und Offscreen-Dokument weiter. |
| `extension/offscreen.js` | Hält die WebRTC-Verbindungen (Service Worker können kein WebRTC). Der Host ist der Mittelpunkt: Er leitet Nachrichten an alle Gäste weiter und schickt alle 3 s einen Heartbeat, damit niemand auseinanderläuft. |
| `extension/popup.*` | Oberfläche zum Starten, Beitreten und Verlassen. |
| `extension/vendor/peerjs.min.js` | PeerJS 1.5.5. Wird lokal mitgeliefert, weil Manifest V3 keinen nachgeladenen Code erlaubt. |

**Synchronisation:** Bei jedem Play, Pause, Seek oder Geschwindigkeitswechsel wird `{ paused, time, rate }` an alle geschickt. Empfänger springen nur, wenn sie mehr als 0,4 s abweichen (beim Heartbeat erst ab 1,5 s), damit es nicht ruckelt. Auf YouTube wird während Werbung nichts gesendet oder angewendet.

### Eigener PeerJS-Server (optional)

Soll der öffentliche Server nicht genutzt werden, kann man einen eigenen betreiben (`npx peerjs --port 9000`) und ihn in der Service-Worker-Konsole der Extension eintragen:

```js
chrome.storage.local.set({ peerServer: { host: 'mein-server.example', port: 443, path: '/', secure: true } })
```

## Entwicklung

```bash
npm install
npm test        # E2E-Test: 2 Chromium-Instanzen + lokaler PeerJS-Server
npm run zip     # extension/ als ZIP packen (z. B. für den Chrome Web Store)
npm run icons   # Icons neu erzeugen (benötigt Python + Pillow)
```

Der Test braucht Playwright mit Chromium und `ffmpeg` für das Testvideo. Er prüft Beitreten, Play, Pause und Seek in beide Richtungen, Heartbeat-Sync, falsche Codes und das Verlassen.

## Bekannte Grenzen / Ideen

- Hinter sehr restriktiven Netzwerken (manche Firmen- oder Mobilfunknetze) kann eine direkte WebRTC-Verbindung scheitern.
- Bei Seiten mit eigenem, nicht-HTML5-Player (z. B. DRM-Player mit Sonderlogik) kann Spulen eingeschränkt sein. Netflix z. B. mag direktes Setzen von `currentTime` nicht.
- Mögliche Erweiterungen: Chat, Anzeige wer pausiert hat, Host-only-Steuerung, automatisches Mitnavigieren zum nächsten Video.

## Lizenz

MIT
