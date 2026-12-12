# Watch Together

Browser-Extension für **Chrome und Firefox**, mit der man Videos gemeinsam mit Freunden schaut. Man erstellt einen **Watch Room**, schickt den Freunden einmal den Einladungslink, und ab dann werden **Play, Pause, Spulen und Wiedergabegeschwindigkeit** zwischen allen im Raum synchronisiert. Der Raum bleibt gespeichert und kann jederzeit wieder betreten werden, ganz ohne neuen Code.

- Optimiert für **YouTube**, funktioniert aber auf jeder Seite mit einem HTML5-`<video>`-Player (auch in iframes).
- **Kein eigener Server nötig:** Die Browser verbinden sich direkt per WebRTC (Peer-to-Peer). Zum gegenseitigen Finden wird der kostenlose öffentliche [PeerJS](https://peerjs.com)-Server genutzt, die Einladungsseite liegt auf GitHub Pages.
- **Browserübergreifend:** Chrome- und Firefox-Nutzer können im selben Raum sein.
- **Hauptvideo pro Raum:** Jeder Raum hat ein Hauptvideo. Synchronisiert wird nur, wer gerade darauf ist. Eine Leiste direkt auf der Seite zeigt, ob man auf dem Hauptvideo ist. Mit einem Klick kann man das aktuelle Video zum Hauptvideo machen oder zum Hauptvideo zurückwechseln.
- **Spitznamen:** Man sieht, wer im Raum ist, und im Video erscheinen kurze Hinweise wie „Lisa hat pausiert“.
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

1. **Spitzname:** Im Popup oben rechts auf den Namen klicken und einen Spitznamen festlegen. Er gilt für alle Räume.
2. **Raum erstellen:** Video öffnen, auf das Extension-Icon klicken, einen Namen eingeben (z. B. „Filmabend“) und **„Erstellen“** klicken.
3. **Freunde einladen:** **„Einladungslink kopieren“** klicken und den Link verschicken. Wer ihn öffnet, sieht einen Button **„Raum beitreten“** und landet danach automatisch beim Video, das im Raum läuft. Ohne installierte Extension zeigt die Seite die Installationsanleitung.
4. **Gemeinsam schauen:** Jeder kann pausieren, abspielen oder spulen, und alle anderen folgen.
5. **Video wechseln:** Im Raum-Tab ein anderes Video öffnen. Die Leiste unter dem Player meldet „Nicht das Hauptvideo – Sync pausiert“. Ein Klick auf **„Dieses zum Hauptvideo machen“**, und alle anderen bekommen den Hinweis „Lisa hat ein neues Hauptvideo gewählt“ mit dem Button **„Wechseln“**.
6. **Später wieder rein:** Unter **„Meine Räume“** im Popup auf **„Beitreten“** klicken. Gespeicherte Räume werden über `chrome.storage.sync` mit den eigenen Geräten synchronisiert.

Statt des Links kann man auch den Code (z. B. `K7QF2-M9XAB-CDEFG-HJKLM`) ins Feld „Einladungslink oder Code“ eintippen.

Weitere Funktionen im Raum: **umbenennen** (✎, gilt für alle), **„Zum Hauptvideo wechseln“** und **„Neuen Link erzeugen“**. Letzteres zieht den Raum auf eine neue ID um, alle Anwesenden ziehen automatisch mit, und alte Links funktionieren nicht mehr. Das ist praktisch, wenn ein Link in falsche Hände geraten ist.

### Das Hauptvideo

- Ein neuer Raum hat noch kein Hauptvideo. **Das erste Video, das jemand im Raum startet, wird es automatisch.**
- Danach ändert es sich nur per Klick auf „Zum Hauptvideo machen“. Wer im Raum-Tab herumstöbert, stört also niemanden.
- Synchronisiert werden nur alle, die gerade auf dem Hauptvideo sind. Ein anderes Video wird nie ferngesteuert.
- Der Raum merkt sich sein Hauptvideo, auch über Host-Wechsel hinweg. Beim Beitreten über den Link landet man direkt dort, über „Meine Räume“ hilft die Leiste mit „Zurück zum Hauptvideo“.
- **Gleiches Video erkennen:** Bei YouTube zählt die Video-ID, deshalb sind `youtube.com/watch?v=…&t=30`, `youtu.be/…` und `/shorts/…` dasselbe Video. Auf anderen Seiten zählt die Adresse ohne `?…` und `#…`.
- **Die Leiste** steht auf YouTube unter dem Player, auf anderen Seiten schwebt sie unten links. Im Vollbild erscheinen die Hinweise oben im Bild.

Der Raum gilt für den Tab, in dem man beigetreten ist. Wird der Tab geschlossen, verlässt man den Raum. Ein gespeicherter Raum ist dabei kein Geheimnis: **Wer den Link oder Code kennt, kann jederzeit beitreten.**

> Falls ein Browser automatisches Abspielen blockiert, erscheint unten im Video ein Button „Klicken, um mitzuschauen“.

## Wie es funktioniert

```
 Popup ──► Hintergrund-Skript (background.js) ◄──► WebRTC-Schicht (rtc.js, PeerJS)
                    ▲                                      ▲
                    │ Play/Pause/Zeit                      │ WebRTC-Datenkanäle
                    ▼                                      ▼
          Content-Script im Video-Tab              alle anderen im Raum
```

| Datei | Aufgabe |
|---|---|
| `extension/content.js` | Findet das Video der Seite, meldet lokale Play/Pause/Seek-Events, wendet Remote-Zustand an und zeigt die Raum-Leiste sowie Hinweise („Lisa hat pausiert“). Echos werden erkannt, damit es keine Endlosschleifen gibt. |
| `extension/invite.js` | Blendet auf der Einladungsseite den „Beitreten“-Button ein. |
| `extension/background.js` | Zustand des aktuellen Raums (`chrome.storage.session`), gespeicherte Räume und Spitzname (`chrome.storage.sync`). Leitet Nachrichten zwischen Popup, Tab und WebRTC-Schicht weiter. |
| `extension/rtc.js` | Watch-Room-Logik: Host-Wahl, Host-Wechsel, Mitgliederliste, Lebenszeichen, Weiterleitung (siehe unten). |
| `extension/shared.js` | Raum-IDs, Einladungslinks, Codes, Video-Erkennung (`videoKey`). Wird überall genutzt. |
| `extension/offscreen.*` | Nur Chrome: Offscreen-Dokument, in dem `rtc.js` läuft. |
| `extension/popup.*` | Oberfläche: Räume, Spitzname, Einladen. |
| `extension/vendor/peerjs.min.js` | PeerJS 1.5.5. Wird lokal mitgeliefert, weil Manifest V3 keinen nachgeladenen Code erlaubt. |
| `docs/index.html` | Einladungsseite (GitHub Pages). Die Raum-ID steht hinter dem `#` und wird nie an einen Server übertragen. |

### Watch Rooms ohne Server: Wer ist Host?

Ein Raum ist nur eine zufällige ID mit 100 Bit, also 20 Zeichen. Sie kann nicht erraten werden, und Kollisionen sind praktisch ausgeschlossen. Wer gerade im Raum ist, ist über einen **Host** verbunden (Stern-Topologie). Wer Host ist, ist für die Nutzer egal und wechselt automatisch:

- Der Host belegt beim PeerJS-Server die Adresse `watchroom-<ID>-<n>` (n = 0, 1, 2 …). Der Server vergibt jede Adresse nur einmal, deshalb kann es auf einer Adresse nie zwei Hosts geben.
- **Beitreten:** Adressen ab 0 durchgehen. Ist eine frei, wird man selbst Host, der Raum war also leer. Ist sie vergeben und der Host antwortet, wird man Gast. Antwortet er nicht, geht es zur nächsten Adresse.
- **Host verlässt den Raum oder stürzt ab:** Alle schicken sich alle 2 s Lebenszeichen. Fehlen sie 7 s lang (bzw. sofort beim normalen Verlassen), wollen alle Gäste Adresse n+1. Genau einer bekommt sie und ist der neue Host, die anderen verbinden sich mit ihm. Weil n+1 garantiert frei ist, muss niemand warten, bis der Server die Adresse eines abgestürzten Hosts freigibt (das kann bis zu einer Minute dauern). Im Test dauert ein Wechsel nach einem Absturz rund 8–9 s, nach normalem Verlassen unter 1 s.
- **Aufräumen:** Der Host belegt zusätzlich freie niedrigere Adressen, damit Neue direkt bei ihm landen. Außerdem schaut er regelmäßig, ob es einen Host mit höherer Adresse gibt, etwa nach einem Netzausfall. Dann zieht er mit seinen Gästen dorthin um, sodass ein Raum nie dauerhaft zerfällt.

**Chrome vs. Firefox:** Beide nutzen dasselbe Manifest. Chrome startet `background.js` als Service Worker. Der kann kein WebRTC, deshalb läuft `rtc.js` dort in einem Offscreen-Dokument. Firefox kennt keine Offscreen-Dokumente, dafür ist sein Hintergrund-Skript eine Event Page mit WebRTC. Dort lädt das Manifest (`background.scripts`) `rtc.js` direkt mit.

**Synchronisation:** Bei jedem Play, Pause, Seek oder Geschwindigkeitswechsel wird `{ paused, time, rate }` an alle geschickt. Empfänger springen nur, wenn sie mehr als 0,4 s abweichen (beim Heartbeat des Hosts alle 3 s erst ab 1,5 s), damit es nicht ruckelt. Auf YouTube wird während Werbung nichts gesendet oder angewendet.

### Einladungsseite (GitHub Pages)

Die Seite liegt in `docs/` und wird über GitHub Pages veröffentlicht (*Settings → Pages → Deploy from a branch → `main` / `docs`*). Wer das Repo forkt, trägt seine eigene Adresse in `extension/shared.js` (`DEFAULT_INVITE_BASE`) ein.

### Eigener PeerJS-Server (optional)

Soll der öffentliche Server nicht genutzt werden, kann man einen eigenen betreiben (`npx peerjs --port 9000`) und ihn in der Konsole des Hintergrund-Skripts eintragen:

```js
chrome.storage.local.set({ peerServer: { host: 'mein-server.example', port: 443, path: '/', secure: true } })
```

Die Konsole findet man in Chrome unter `chrome://extensions` → *Service Worker*, in Firefox unter `about:debugging` → *Untersuchen*.

## Entwicklung

```bash
npm install
npm test               # E2E-Test mit 3 Browsern (Firefox, falls vorhanden)
npm run test:chrome    # nur Chrome
npm run firefox:run    # Firefox mit geladener Extension starten (web-ext)
npm run zip            # extension/ als ZIP packen (Chrome Web Store / addons.mozilla.org)
npm run icons          # Icons neu erzeugen (benötigt Python + Pillow)
```

Der Test startet drei echte Browser (Chrome, Firefox, Chrome) mit geladener Extension, einen lokalen PeerJS-Server und die Einladungsseite. Er spielt einen kompletten Watch Room durch: Raum erstellen, erstes Video wird automatisch Hauptvideo, Beitreten per Einladungslink (inkl. automatischer Weiterleitung zum Hauptvideo) und per Code, anderes Video öffnen (kein Sync, Leiste meldet es), „Zum Hauptvideo machen“ mit „Wechseln“ bei den anderen, Play/Pause/Seek in alle Richtungen, Hinweise im Video, Umbenennen, Spitznamen, Leerlauf-Grenze in Firefox, Host verlässt den Raum, Wiederbeitreten, **Absturz des Hosts** (Prozess wird eingefroren), Beitreten während der abgestürzte Host noch blockiert, neuen Link erzeugen und Raum entfernen.

Voraussetzungen:

- **Chrome-Tests:** Playwright mit Chromium und `ffmpeg` für das Testvideo.
- **Firefox-Tests:** `firefox` und `geckodriver` im `PATH`, oder über `FIREFOX_BIN` und `GECKODRIVER_BIN` angegeben. Ohne die beiden werden die Firefox-Tests übersprungen.

## Bekannte Grenzen / Ideen

- Hinter sehr restriktiven Netzwerken (manche Firmen- oder Mobilfunknetze) kann eine direkte WebRTC-Verbindung scheitern.
- Bei Seiten mit eigenem, nicht-HTML5-Player (z. B. DRM-Player mit Sonderlogik) kann Spulen eingeschränkt sein. Netflix z. B. mag direktes Setzen von `currentTime` nicht.
- Firefox für Android ist nicht getestet.
- Wer den Link eines Raums kennt, kann beitreten. Gegen ungebetene Gäste hilft „Neuen Link erzeugen“.
- Mögliche Erweiterungen: Chat, Host-only-Steuerung, automatisches Mitnavigieren zum nächsten Video.

## Lizenz

MIT
