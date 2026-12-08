<img src="assets/social-preview.png" alt="Plenum: ein quelloffener Desktop-Client für Microsoft Teams mit Mail und Kalender. Alle Konten in einem Fenster, MCP-Server für KI-Agenten.">

[English](README.md) · Deutsch

Ein quelloffener Desktop-Client für Microsoft Teams mit Mail und Kalender im selben Fenster. Plenum hat eine eigene Oberfläche und spricht Teams, Outlook und Microsoft Graph direkt an. Eine Teams-Web-App läuft dabei nicht mit, auch nicht unsichtbar.

Aktuell läuft Plenum auf macOS. Windows und Linux sind geplant. Die Oberfläche gibt es auf Deutsch und Englisch, die Bilder hier zeigen die englische.

> [!NOTE]
> Plenum ist ein privates Open-Source-Projekt. Es steht in keiner Verbindung zu Microsoft und wird von Microsoft weder unterstützt noch geprüft. "Microsoft Teams" ist eine Marke der Microsoft Corporation.

## Warum Plenum

- **Alle Konten gleichzeitig.** Melde dich mit mehreren Microsoft-Konten und Gastmandanten an. Chats, Mitteilungen und Ungelesen-Zähler aus allen landen in einem Fenster, ohne Mandantenwechsel.
- **Deine Teams-Daten für KI-Agenten.** Über einen lokalen MCP-Server lesen Claude Code, Codex und andere MCP-Clients deine Chats, Kanäle, Termine und Mails. Du brauchst keine App-Registrierung und keine Zustimmung eines Admins, weil der Server die Anmeldung nutzt, die du in der App schon hast.
- **Chat, Mail und Kalender zusammen.** Ein Posteingang und ein Kalender über alle Konten, auch iCloud.
- **Anrufe und Besprechungen.** Kamera, Bildschirm teilen, Hintergrundbilder, Reaktionen und eingehende Anrufe, mit eigenem Anruf-Code.

## Installation

Fertige Builds liegen unter [Releases](https://github.com/TimSchulzRC/plenum/releases). Im Moment gibt es nur Nightlies. Sie entstehen aus `main`, höchstens alle 6 Stunden und nur, wenn es neue Commits gibt.

1. Die passende DMG laden: `…-mac-arm64.dmg` für Apple Silicon (M1 und neuer), `…-mac-x64.dmg` für Intel-Macs.
2. Plenum aus der DMG in den Ordner Programme ziehen. Nightlies heißen "Plenum (nightly)".
3. Apple hat die App noch nicht notarisiert, macOS blockiert sie deshalb beim ersten Start. Einmal im Terminal ausführen (bei Stable-Releases ohne " (nightly)"):

   ```sh
   xattr -dr com.apple.quarantine "/Applications/Plenum (nightly).app"
   ```

Danach sucht die App selbst nach Updates und zeigt unten in der linken Leiste den Knopf "Update", sobald es eins gibt. Sie prüft die SHA256-Summe jedes Downloads. Das Update klappt nur, wenn die App im Ordner Programme liegt, nicht solange sie direkt aus der DMG läuft.

## Was mit deiner Anmeldung passiert

Du meldest dich auf der Anmeldeseite von Microsoft an, in einem Fenster der App. Dein Passwort sieht Plenum nie.

- Die Anmeldung bleibt im Datenordner der App auf deinem Mac (`~/Library/Application Support/Plenum`).
- Die App spricht mit den Servern von Microsoft und bei iCloud-Konten mit denen von Apple. Einen Plenum-Server dazwischen gibt es nicht.
- Dein app-spezifisches iCloud-Passwort liegt verschlüsselt über den macOS-Schlüsselbund auf dem Gerät.
- Release-Builds senden anonyme Nutzungsdaten und Fehlerberichte an PostHog in der EU. Unter Einstellungen → Datenschutz kannst du das ausschalten. Nachrichten, Namen, Mailadressen, Kontodaten und IP-Adressen gehen nie mit. Welche Ereignisse die App sendet, steht in [docs/analytics.md](docs/analytics.md). Selbst gebaute Versionen senden nichts.

Eine Sicherheitslücke gefunden? Siehe [SECURITY.md](SECURITY.md).

## Funktionen

**Chat**

- Chatliste wie in Teams: Favoriten (per Ziehen sortierbar), eigene Abschnitte, Chats, Teams und Kanäle
- Nachrichten senden, bearbeiten, löschen und zitieren, Reaktionen, Lesebestätigung, Erwähnungen, GIFs
- Kanäle mit Beiträgen und Antworten
- Aktivität, Personensuche, Anrufverlauf
- Status setzen, Mitteilungen, Dock-Badge, einzelne Chats stummschalten

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/chat-dark.png">
  <img src="assets/screenshots/chat-light.png" alt="Ein Gruppenchat in Plenum. Die Chatliste zeigt zwei Mandanten, Favoriten, Chats sowie Teams und Kanäle.">
</picture>

**Mail**

- Alle Konten in einem Posteingang, Ordner, Suche nach Wörtern oder nach Person
- Lesen (externe Bilder erst auf Wunsch), Antworten, Allen antworten, Weiterleiten, neue Mail mit Anhängen bis 3 MB
- Als ungelesen markieren, kennzeichnen, archivieren, löschen, Wischgesten
- Mitteilungen bei neuer Mail

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/mail-dark.png">
  <img src="assets/screenshots/mail-light.png" alt="Die Mail-Ansicht mit gemeinsamem Posteingang links und einer geöffneten Mail rechts.">
</picture>

**Kalender**

- Woche und Arbeitswoche über alle Konten, jeder Kalender eines Kontos einzeln wählbar
- Termine mit Teilnehmern anlegen, Besprechungen mit einem Klick beitreten
- Erinnerungen vor Terminen und zum Beginn einer Besprechung

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/calendar-dark.png">
  <img src="assets/screenshots/calendar-light.png" alt="Der Kalender mit einer Arbeitswoche voller Termine aus einem Microsoft- und einem iCloud-Konto.">
</picture>

**Anrufe und Besprechungen**

- Vorschau, Kamera, Mikrofon, Geräteauswahl, Bildschirm teilen
- Hand heben, Reaktionen, Hintergrundbilder, auch eigene
- Einzelne Videos in eigene Fenster lösen, Kompaktansicht immer im Vordergrund
- Eingehende Anrufe
- macOS-Videoeffekte aus der Menüleiste, solange die App im Vordergrund ist

**iCloud**

- iCloud-Konto neben den Microsoft-Konten (Einstellungen → Konten → iCloud-Konto hinzufügen, Apple-ID mit [app-spezifischem Passwort](https://support.apple.com/de-de/102654))
- iCloud-Mails lesen, kennzeichnen, archivieren und löschen, iCloud-Kalender im gemeinsamen Kalender sehen
- Senden, neue Termine und der MCP-Server gehen mit iCloud noch nicht

## Claude Code und Codex (MCP)

Plenum bringt einen lokalen MCP-Server mit. Claude Code, Codex und andere MCP-Clients auf demselben Gerät lesen darüber deine Teams-Daten, in allen angemeldeten Konten: Chats, Kanäle, Nachrichten, geteilte Dateien und Bilder, Anrufverlauf, Aktivität, Kalender, E-Mails mit Anhängen und das Personenverzeichnis. Senden, ändern oder als gelesen markieren kann der Server nichts.

1. Einstellungen → Claude Code und Codex öffnen und den MCP-Server einschalten.
2. Den Befehl für Claude Code oder Codex kopieren (Symbol rechts oben in der Box) und im Terminal ausführen. Er trägt den Server für alle Projekte ein. Für andere Clients stehen dort auch der JSON-Eintrag und der Abschnitt für `~/.codex/config.toml`.
3. Laufende Sitzungen von Claude Code oder Codex neu starten.

Danach reicht eine Frage wie "Was gab es heute Neues in Teams?", "Welche Anrufe habe ich verpasst?" oder "Welcher Liefertermin steht in der letzten Mail von Fabrikam?".

Der Server lauscht nur auf `127.0.0.1`, Port 47311, und läuft, solange die App offen ist. Die Adresse enthält einen geheimen Schlüssel. "Neuer Schlüssel" in den Einstellungen macht alte Einträge ungültig. Ist der Port belegt, nimmt die App einen freien und zeigt die neue Adresse an.

<details>
<summary>Werkzeuge und Einzelheiten</summary>

Werkzeuge: `list_accounts`, `list_conversations`, `list_teams`, `get_messages`, `search_messages`, `list_files`, `read_file`, `get_call_history`, `get_activity`, `get_calendar`, `search_people`, `list_mail_folders`, `list_mail`, `search_mail`, `get_mail`, `read_mail_attachment`.

- `search_messages` und `list_files` lesen die zuletzt aktiven Unterhaltungen ab einem Datum (Standard: 30 Tage) und durchsuchen sie lokal. Eine Volltextsuche über das ganze Archiv ist das nicht.
- `read_file` legt jede Datei zusätzlich im Temp-Ordner unter "Plenum MCP" ab, damit der Agent auch PDFs und Office-Dateien lesen kann. Dateien aus SharePoint und OneDrive kommen über Microsoft Graph.
- Bei `search_mail` durchsucht Exchange das ganze Postfach, mit Wörtern oder KQL (`from:`, `subject:`, `hasattachments:true`).
- `get_mail` gibt HTML-Mails als lesbaren Text zurück, Tabellenzellen mit "|" getrennt und Links mit ihrem Ziel. `read_mail_attachment` legt Anhänge wie `read_file` ab.
- Nach einem neuen Schlüssel den alten Eintrag entfernen (`claude mcp remove --scope user plenum` bzw. `codex mcp remove plenum`) und den neuen Befehl ausführen.
- Unter dem alten Namen `teams-everywhere` eingetragene Server funktionieren weiter.

</details>

## Bekannte Grenzen

- **Passkeys und Touch ID** funktionieren bei der Microsoft-Anmeldung in Electron nicht. Die App bricht diese Abfrage ab, dann bietet Microsoft andere Wege an, etwa die Authenticator-App.
- Plenum nutzt dieselben internen Dienste wie die Teams-Web-App. Sie sind nicht dokumentiert und können sich ändern. Eine Funktion kann deshalb ausfallen, bis die App nachzieht.
- Deine Organisation entscheidet, welche Apps auf ihre Daten zugreifen dürfen. Wenn du unsicher bist, ob du Plenum mit einem Firmenkonto nutzen darfst, frag deine IT-Abteilung.

## Bauen und mitmachen

```sh
pnpm install
pnpm run dev
```

Voraussetzung sind Node.js 24 und pnpm. Aufbau, Build-Befehle und die Dev-Umgebung stehen in [docs/development.md](docs/development.md) (englisch), die Regeln für Pull Requests in [CONTRIBUTING.md](CONTRIBUTING.md) (englisch).

Bis November 2026 hieß die App Teams Everywhere. Bestehende Installationen bekommen Plenum als normales Update und behalten Konten, Anmeldungen und Einstellungen.

## Lizenz

[MIT](LICENSE)
