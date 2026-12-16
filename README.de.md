<img src="assets/social-preview.png" alt="Plenum: ein quelloffener Desktop-Client für Microsoft Teams mit Mail und Kalender. Alle Konten in einem Fenster, MCP-Server für KI-Agenten.">

[English](README.md) · Deutsch

Plenum ist ein quelloffener Desktop-Client für Microsoft Teams mit Mail und Kalender im selben Fenster. Die App spricht Teams, Outlook und Microsoft Graph direkt an, ohne dass eine Teams-Web-App mitläuft. Sie läuft auf macOS und Linux. Windows ist geplant.

- **Alle Konten gleichzeitig.** Mehrere Microsoft-Konten und Gastmandanten in einem Fenster, mit Mitteilungen aus allen und ohne Mandantenwechsel.
- **Teams-Daten für KI-Agenten.** Über einen lokalen MCP-Server lesen Claude Code und Codex deine Chats, Termine und Mails. Er nutzt deine normale Teams-Anmeldung und läuft in der Regel überall, wo Teams im Browser für dich funktioniert.
- **Ein Posteingang, ein Kalender.** Mails und Termine aller Konten zusammen, auch iCloud.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/chat-dark.png">
  <img src="assets/screenshots/chat-light.png" alt="Ein Gruppenchat in Plenum. Die Chatliste zeigt zwei Mandanten, Favoriten, Chats sowie Teams und Kanäle.">
</picture>

> [!NOTE]
> Plenum ist ein privates Projekt. Es steht in keiner Verbindung zu Microsoft und wird von Microsoft weder unterstützt noch geprüft. "Microsoft Teams" ist eine Marke der Microsoft Corporation.

## Installation

### macOS

1. Die DMG unter [Releases](https://github.com/TimSchulzRC/plenum/releases) laden: `arm64` für Apple Silicon, `x64` für Intel. Im Moment gibt es nur Nightly-Builds.
2. Plenum in den Ordner Programme ziehen.
3. Apple hat die App noch nicht notarisiert, deshalb einmal im Terminal ausführen:

   ```sh
   xattr -dr com.apple.quarantine "/Applications/Plenum (nightly).app"
   ```

Danach aktualisiert sich die App selbst.

### Linux

Die AppImage (`x86_64` oder `arm64`) unter [Releases](https://github.com/TimSchulzRC/plenum/releases) laden, mit `chmod +x` ausführbar machen und starten. Sie aktualisiert sich selbst und braucht `fusermount` aus `fuse3`, ohne das startet sie mit `--appimage-extract-and-run`. Unter Debian und Ubuntu geht auch das `.deb` mit `sudo apt install ./Plenum-…deb`, das sich nicht selbst aktualisiert.

Schließt du das Fenster, läuft Plenum weiter. Das Symbol in der Statusleiste holt es zurück, oder du startest die App noch einmal. Apple Intelligence für Mail-Signaturen gibt es nur auf dem Mac.

## Funktionen

| | |
| --- | --- |
| **Chat** | Favoriten und eigene Abschnitte, Teams und Kanäle, Zitate, Reaktionen, Erwähnungen, GIFs, Lesebestätigung, Aktivität, Personensuche, Status, geplante Abwesenheit |
| **Mail** | Gemeinsamer Posteingang, Ordner, Suche, Antworten und Weiterleiten, Anhänge, Kennzeichnen, Archivieren, Wischgesten, Mitteilungen |
| **Kalender** | Woche und Arbeitswoche, jeder Kalender einzeln wählbar, neue Termine mit Teilnehmern im gewählten Kalender, Teilnehmen mit einem Klick, Erinnerungen |
| **Anrufe** | Besprechungen und Einzelanrufe mit Kamera, Bildschirm teilen, Hintergrundbildern, Reaktionen, Hand heben, Videos in eigenen Fenstern, eingehenden Anrufen |
| **iCloud** | Mails lesen, Kalender sehen und Termine eintragen neben den Microsoft-Konten, mit [app-spezifischem Passwort](https://support.apple.com/de-de/102654) |

Die Oberfläche gibt es auf Deutsch und Englisch, die Bilder zeigen die englische.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/mail-dark.png">
  <img src="assets/screenshots/mail-light.png" alt="Die Mail-Ansicht mit gemeinsamem Posteingang links und einer geöffneten Mail rechts.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/calendar-dark.png">
  <img src="assets/screenshots/calendar-light.png" alt="Der Kalender mit einer Arbeitswoche voller Termine aus einem Microsoft- und einem iCloud-Konto.">
</picture>

## MCP-Server für KI-Agenten

Der Server läuft auf deinem Gerät. Er liest Chats, Kanäle, Dateien, Anrufverlauf, Aktivität, Kalender, Mail und Personen. Er sendet nichts. Ein Agent kann Mail-Entwürfe in Plenum öffnen, die du prüfst und selbst sendest, und deine Abwesenheit ändern, dich also zum Beispiel heute ab 15 Uhr auf „Nicht im Büro“ setzen.

1. Unter Einstellungen → Claude Code und Codex einschalten.
2. Den dort gezeigten Befehl kopieren und im Terminal ausführen.
3. Claude Code oder Codex neu starten, dann fragen: "Was gab es heute Neues in Teams?"

Werkzeuge und Einzelheiten stehen in [docs/mcp.md](docs/mcp.md) (englisch).

### Von überall

Mit [Plenum Sync](docs/server.md) gehen dieselben Werkzeuge auch aus claude.ai, der Claude-App am Handy und Claude Code auf anderen Rechnern. Unter Einstellungen → Claude Code und Codex „Über den Plenum-Server erreichbar“ einschalten und die Adresse in claude.ai unter Einstellungen → Konnektoren eintragen. Jeden Aufruf beantwortet ein laufendes Plenum auf einem deiner Geräte, die Anmeldungen bei Microsoft bleiben dort. Aufrufe und Ergebnisse laufen über den Plenum-Server, wie genau, steht in [docs/server.md](docs/server.md#mcp-from-anywhere) (englisch).

## iPhone

Die iPhone-App in `apps/mobile` zeigt Kalender, Chats und Mails aller Konten an einem Ort, verschickt Antworten und meldet Neues mit Mitteilungen, die sich je Konto, Person oder Chat abschalten lassen. Sie sieht aus und funktioniert wie eine App von Apple: native Tab-Leiste, Liquid Glass, Menüs und Sheets.

Das iPhone meldet sich nicht selbst bei Microsoft an. Es fragt ein laufendes Plenum mit demselben Konto bei [Plenum Sync](docs/server.md), am besten den [Headless-Client](docs/headless.md) auf einem Heimserver, und dieses Plenum gibt neue Nachrichten auch als Mitteilung weiter. Einen Build im App Store gibt es noch nicht: Bau die App selbst mit Xcode, siehe [docs/mobile.md](docs/mobile.md) und [apps/mobile/README.md](apps/mobile/README.md) (beide englisch).

## Datenschutz

- Du meldest dich auf der Seite von Microsoft an. Plenum sieht dein Passwort nie, und die Anmeldung bleibt auf deinem Rechner.
- Die App spricht nur mit Microsoft und bei iCloud mit Apple. Mit Plenum Sync spricht sie auch mit dem Plenum-Server, was dort landet, steht in [docs/server.md](docs/server.md) (englisch). Die iPhone-App bekommt alles über den Plenum-Server von einem laufenden Plenum, Mitteilungen über den Push-Dienst von Apple ([docs/mobile.md](docs/mobile.md)).
- Release-Builds senden anonyme Nutzungsdaten und Fehlerberichte an PostHog in der EU, nie Nachrichten, Namen oder Adressen. Unter Einstellungen → Datenschutz lässt sich das ausschalten. Einzelheiten stehen in [docs/analytics.md](docs/analytics.md).

Sicherheitslücken: [SECURITY.md](SECURITY.md).

## Grenzen

- Passkeys und Touch ID funktionieren bei der Microsoft-Anmeldung nicht. Microsoft bietet dann andere Wege an, etwa die Authenticator-App.
- Plenum nutzt die nicht dokumentierten Dienste der Teams-Web-App. Ändert Microsoft sie, kann eine Funktion ausfallen, bis die App nachzieht.
- Wenn du unsicher bist, ob du Plenum mit einem Firmenkonto nutzen darfst, frag deine IT-Abteilung.

## Entwickeln

```sh
pnpm install
pnpm run dev
```

Voraussetzung sind Node.js 24 und pnpm. Mehr in [docs/development.md](docs/development.md) und [CONTRIBUTING.md](CONTRIBUTING.md) (beide englisch).

## Lizenz

[MIT](LICENSE). Bis November 2026 hieß die App Teams Everywhere.
