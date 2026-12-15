// Hauptprozess: Menü, Mitteilungen, Dialoge, Fehlermeldungen und Texte aus der Teams-Verbindung
export default {
  // main/index.ts
  'MCP von überall ist nicht verfügbar.': 'MCP from anywhere isn’t available.',
  'Neue Nachricht': 'New message',
  'So sehen Mitteilungen von neuen Nachrichten aus.': 'This is what notifications for new messages look like.',
  'keine Rückmeldung von macOS': 'no response from macOS',
  'Konto nicht gefunden': 'Account not found',
  'Mandanten gehören zum Hauptkonto': 'Organizations belong to the main account',
  'Das ist der eigene Mandant des Kontos': 'This is the account’s own organization',
  'Nur im Entwicklungsmodus': 'Only in development mode',
  'Keine Anhänge zum Speichern': 'No attachments to save',
  'Über {app}': 'About {app}',
  'Nach Updates suchen …': 'Check for updates…',
  'Einstellungen …': 'Settings…',
  '{app} ausblenden': 'Hide {app}',
  'Andere ausblenden': 'Hide others',
  'Alle einblenden': 'Show all',
  '{app} beenden': 'Quit {app}',
  'Bearbeiten##Menü': 'Edit',
  'Widerrufen': 'Undo',
  'Wiederholen##Menü': 'Redo',
  'Ausschneiden': 'Cut',
  'Kopieren': 'Copy',
  'Einsetzen': 'Paste',
  'Alles auswählen': 'Select all',
  'Darstellung##Menü': 'View',
  'Neu laden##Menü': 'Reload',
  'Entwicklerwerkzeuge': 'Developer tools',
  'Originalgröße': 'Actual size',
  'Vergrößern##Menü': 'Zoom in',
  'Verkleinern##Menü': 'Zoom out',
  'Vollbild': 'Full screen',
  'Fenster##Menü': 'Window',
  'Im Dock ablegen': 'Minimize',
  'Zoomen': 'Zoom',
  'Alle nach vorne bringen': 'Bring all to front',
  'Datei##Menü': 'File',
  'Fenster schließen': 'Close window',
  'Minimieren': 'Minimize',
  'Hilfe##Menü': 'Help',
  // main/tray.ts
  '{app} öffnen': 'Open {app}',
  '{app}: {count} ungelesen': '{app}: {count} unread',
  'Bitte beende zuerst „{name}“': 'Please quit “{name}” first',
  '{app} übernimmt beim ersten Start die Konten und Anmeldungen aus „{name}“. Das geht nur, solange die alte App nicht läuft. Beende „{name}“ und starte {app} dann erneut.':
    'On first launch, {app} takes over the accounts and sign-ins from “{name}”. This only works while the old app is not running. Quit “{name}” and then start {app} again.',

  // main/account.ts
  'Das ist der Mandant des Hauptkontos. In den Einstellungen entfernen.': 'This is the organization of the main account. Remove it in Settings.',
  'Neues Konto': 'New account',
  'Microsoft hat die Anmeldung abgelehnt ({reason}).': 'Microsoft rejected the sign-in ({reason}).',
  'Teams lässt das Konto nicht zu ({reason}).': 'Teams does not accept this account ({reason}).',
  'Microsoft hat ein Konto aus einem anderen Mandanten angemeldet.': 'Microsoft signed in an account from another organization.',
  'Neuer Beitrag': 'New post',
  'Gruppenchat': 'Group chat',
  '{name} (Du)': '{name} (You)',
  'Notizen (Du)': 'Notes (You)',
  '{name} (du)': '{name} (you)',
  'Unbekannt': 'Unknown',
  'Für diesen Kanal kennt Teams keinen Dateiordner.': 'Teams has no files folder for this channel.',
  'Dieses Konto hat kein OneDrive, darum lassen sich hier keine Dateien senden.': 'This account has no OneDrive, so you cannot send files here.',
  'Die Mitglieder dieses Chats ließen sich nicht ermitteln, die Datei wurde nicht gesendet.':
    'Could not determine the members of this chat. The file was not sent.',
  '{name} liegt in deinem OneDrive, ließ sich aber nicht für die Chatmitglieder freigeben.':
    '{name} is in your OneDrive but could not be shared with the chat members.',
  'Eigenes Konto noch nicht bekannt': 'Your account is not known yet',
  'Chat konnte nicht erstellt werden ({status})': 'Could not create the chat ({status})',
  'Chat-ID unbekannt': 'Unknown chat ID',
  '(Kein Titel)': '(No title)',
  'Titel fehlt': 'Add a title',
  'Das Ende muss nach dem Beginn liegen': 'The end must be after the start',
  'Diesen Anhang kann die App nicht öffnen (keine Datei, z. B. eine angehängte Mail oder ein Link)':
    'The app cannot open this attachment (not a file, e.g. an attached email or a link)',
  'Mindestens ein Empfänger fehlt': 'Add at least one recipient',
  '{name} ist größer als 3 MB': '{name} is larger than 3 MB',
  'Jemand': 'Someone',

  // main/updater.ts
  'PR-Builds aktualisieren sich nicht selbst. Den neuesten Build gibt es im Pull Request.':
    'PR builds do not update themselves. Get the latest build from the pull request.',
  'Updates gibt es nur in der installierten App für macOS.': 'Updates are only available in the installed macOS app.',
  'Updates gibt es nur in der installierten AppImage.': 'Updates are only available in the installed AppImage.',
  'Das Debian-Paket aktualisiert sich nicht selbst. Die neue Version gibt es bei GitHub, die AppImage aktualisiert sich selbst.':
    'The Debian package does not update itself. Get the new version from GitHub, or use the AppImage, which updates itself.',
  'GitHub antwortet mit {status}': 'GitHub responded with {status}',
  'Prüfung fehlgeschlagen: {error}': 'Check failed: {error}',
  'Der Release enthält keine SHA256SUMS.txt': 'The release has no SHA256SUMS.txt',
  'Prüfsummen nicht ladbar ({status})': 'Could not load checksums ({status})',
  'Download fehlgeschlagen: {error}': 'Download failed: {error}',
  'Keine Prüfsumme für {file}': 'No checksum for {file}',
  'Prüfsumme stimmt nicht, Download verworfen': 'Checksum mismatch, download discarded',
  'Frameworks der installierten App passen nicht zum Update': 'The frameworks of the installed app do not match the update',
  'Kein App-Bundle in der ZIP': 'No app bundle in the ZIP',
  'Verschiebe {app} in den Ordner Programme und starte die App von dort, dann klappt das Update.':
    'Move {app} to the Applications folder and start it from there to install the update.',
  'Keine Schreibrechte für {path}. Bitte die neue Version von GitHub laden und von Hand installieren.':
    'No write access to {path}. Download the new version from GitHub and install it manually.',
  'seit {seconds} s kommen keine Daten': 'no data received for {seconds} s',
  'Download antwortet mit {status}': 'Download responded with {status}',
  'Falsche App im Download ({id})': 'Wrong app in the download ({id})',

  // main/update/releases.ts
  'Ungültige Version: {version}': 'Invalid version: {version}',

  // main/engine/parse.ts
  '{name} hat {who} zum Chat hinzugefügt.': '{name} added {who} to the chat.',
  '{who} wurde hinzugefügt.': '{who} was added.',
  '{who} hat den Chat verlassen.': '{who} left the chat.',
  '{name} hat {who} aus dem Chat entfernt.': '{name} removed {who} from the chat.',
  '{who} ist beigetreten.': '{who} joined.',
  '{name} hat den Chatnamen in „{topic}“ geändert.': '{name} changed the chat name to “{topic}”.',
  '{name} hat das Gruppenbild geändert.': '{name} changed the group picture.',
  '{name} hat den Chatverlauf freigegeben.': '{name} shared the chat history.',
  'Eine Registerkarte wurde geändert.': 'A tab was changed.',
  'Aufzeichnung verfügbar': 'Recording available',
  'Transkript verfügbar': 'Transcript available',
  'Transkript: {title}': 'Transcript: {title}',
  'Aufzeichnung: {title}': 'Recording: {title}',
  'Transkription gestartet': 'Transcription started',
  'Aufzeichnung gestartet': 'Recording started',
  'Transkription fehlgeschlagen': 'Transcription failed',
  'Aufzeichnung fehlgeschlagen': 'Recording failed',
  'Anruf beendet · {duration}': 'Call ended · {duration}',
  'Anruf beendet': 'Call ended',
  'Verpasster Anruf': 'Missed call',
  'Besprechung gestartet': 'Meeting started',
  'Anruf': 'Call',
  'Datei': 'File',
  'Karte': 'Card',
  'Karte gesendet': 'Sent a card',
  'Bild': 'Image',
  'hat einen Kanal erwähnt': 'mentioned a channel',
  'hat ein Team erwähnt': 'mentioned a team',
  'hat ein Tag erwähnt': 'mentioned a tag',
  'hat dich erwähnt': 'mentioned you',
  'hat auf deinen Beitrag geantwortet': 'replied to your post',
  'hat in einer Unterhaltung geantwortet': 'replied in a conversation',
  'hat in einem Kanal gepostet, dem du folgst': 'posted in a channel you follow',
  'hat in einer gefolgten Unterhaltung geschrieben': 'wrote in a conversation you follow',
  'hat mit {emoji} reagiert': 'reacted with {emoji}',
  'hat eine Besprechung aktualisiert': 'updated a meeting',
  'hat eine Besprechung abgesagt': 'canceled a meeting',
  'hat dich zu einer Besprechung eingeladen': 'invited you to a meeting',
  'über {app}': 'via {app}',
  'Benachrichtigung': 'Notification',
  'hat dich zu einem Team hinzugefügt': 'added you to a team',
  'Neue Aktivität': 'New activity',

  // main/engine/api.ts
  'Dieses Konto ist gerade in einem anderen Mandanten angemeldet. Die Mails sind gleich wieder da.':
    'This account is currently signed in to another organization. Your mail will be back shortly.',
  'Endpunkt {family} noch nicht bekannt': 'Endpoint {family} not known yet',
  'Das Konto ist noch nicht verbunden, das Bild kann noch nicht hochgeladen werden': 'The account is not connected yet, so the image cannot be uploaded yet',
  'OneDrive ist noch nicht bereit. Versuch es in einer Minute noch einmal.': 'OneDrive is not ready yet. Try again in a minute.',
  'Kalender nicht abrufbar ({errors})': 'Could not load the calendar ({errors})',
  'Teilnehmer nicht abrufbar ({errors})': 'Could not load the attendees ({errors})',
  'Termin nicht abrufbar ({errors})': 'Could not load the event ({errors})',
  'kein Token': 'no token',
  'Ungültige Folgeseite': 'Invalid next page',
  'Kein Entwurf angelegt': 'No draft was created',
  'Reaktion nicht gespeichert ({error})': 'Reaction not saved ({error})',
  'Exchange hat die Reaktion nicht übernommen. Versuche es in ein, zwei Minuten noch einmal.': 'Exchange didn’t apply the reaction. Try again in a minute or two.',

  // main/engine/events.ts
  'Termin nicht angelegt: Für dieses Konto gibt es noch keinen Kalenderzugriff. Versuche es in ein paar Minuten erneut.':
    'Event not created: There is no calendar access for this account yet. Try again in a few minutes.',
  'Termin nicht angelegt': 'Event not created',
  'Antwort nicht gespeichert: Für dieses Konto gibt es noch keinen Kalenderzugriff. Versuche es in ein paar Minuten erneut.':
    'Response not saved: There is no calendar access for this account yet. Try again in a few minutes.',
  'Antwort nicht gespeichert': 'Response not saved',
  'Unklar, ob die Antwort gespeichert wurde ({errors}). Sieh im Kalender nach, bevor du es noch einmal versuchst.':
    'Not sure whether the response was saved ({errors}). Check your calendar before you try again.',
  'Unklar, ob der Termin angelegt wurde ({errors}). Sieh im Kalender nach, bevor du es noch einmal versuchst.':
    'Not sure whether the event was created ({errors}). Check your calendar before you try again.',

  'Termin nicht gelöscht: Für dieses Konto gibt es noch keinen Kalenderzugriff. Versuche es in ein paar Minuten erneut.':
    'Event not deleted: There is no calendar access for this account yet. Try again in a few minutes.',
  'Termin nicht gelöscht': 'Event not deleted',
  'Unklar, ob der Termin gelöscht wurde ({errors}). Sieh im Kalender nach.': 'Not sure whether the event was deleted ({errors}). Check your calendar.',

  // main/engine/mail.ts
  '(Kein Betreff)': '(No subject)',
  'Für dieses Konto gibt es noch keinen Zugriff auf E-Mails. Versuche es in ein paar Minuten erneut.':
    'There is no email access for this account yet. Try again in a few minutes.',
  'Nicht gesendet: Für dieses Konto gibt es noch keinen Zugriff zum Senden. Die Mail liegt unter „Entwürfe“.':
    'Not sent: There is no permission to send for this account yet. The email is in “Drafts”.',
  'Nicht gesendet, die Mail liegt unter „Entwürfe“': 'Not sent, the email is in “Drafts”',
  'Unklar, ob die Mail gesendet wurde ({errors}). Sieh unter „Gesendete Elemente“ nach, bevor du sie noch einmal schickst.':
    'Not sure whether the email was sent ({errors}). Check “Sent Items” before you send it again.',

  // main/engine/ams.ts
  'Teams hat für das Bild keine ID vergeben': 'Teams did not assign an ID to the image',
  'Bildformat {type} wird nicht unterstützt': 'Image format {type} is not supported',
  'Das Bild ist leer': 'The image is empty',
  'Das Bild ist größer als 25 MB': 'The image is larger than 25 MB',

  // main/engine/chat-files.ts
  'Teams hat für diesen Kanal keinen Dateiordner geliefert': 'Teams did not return a files folder for this channel',
  'OneDrive hat keine Upload-Adresse geliefert': 'OneDrive did not return an upload URL',
  'OneDrive hat den Upload nicht bestätigt': 'OneDrive did not confirm the upload',
  'Freigabe fehlgeschlagen': 'Sharing failed',

  // main/account.ts (Anmeldung)
  'Anmeldung bei Microsoft erforderlich': 'Microsoft sign-in required',
  '{account} – Anmeldung': '{account} – Sign in',

  // main/mail-files.ts
  'Anhänge speichern in': 'Save attachments to',
  'Hier speichern': 'Save here',

  // main/image-actions.ts
  'Unbekannte Bildquelle': 'Unknown image source',
  'Bild nicht abrufbar ({status})': 'Could not load the image ({status})',
  'Das Bild konnte nicht kopiert werden.': 'The image could not be copied.',
  'Das Bild konnte nicht gespeichert werden.': 'The image could not be saved.',
  'Bild herunterladen …': 'Download image…',
  'Bild kopieren': 'Copy image',

  // main/image-file.ts (Dateiname)
  'Bild {date} {time}': 'Image {date} {time}',

  // main/windows.ts
  'Besprechung': 'Meeting',
  'Eingehender Anruf': 'Incoming call',

  // main/engine/outlook-signatures.ts
  'Unerwartete Antwort von Outlook': 'Unexpected response from Outlook',

  // main/account.ts (Abwesenheit)
  'Das Ende liegt in der Vergangenheit.': 'The end is in the past.',
  'Ohne Antwort an deine Organisation zeigt Teams „Nicht im Büro“ nicht.': 'Teams only shows "Out of office" with a reply to your organization.',

  // main/server-page.ts (Headless-Client)
  'Plenum ohne Fenster': 'Plenum without a window',
  'Plenum läuft hier ohne Fenster und stellt den MCP-Server für Agenten auf diesem Rechner bereit. Präsenz, Anrufe und Mitteilungen bleiben aus.':
    'Plenum runs here without a window and provides the MCP server for agents on this machine. Presence, calls and notifications stay off.',
  'Noch kein Konto. Füge eines hinzu und melde dich an.': 'No account yet. Add one and sign in.',
  'Keine weiteren Gastmandanten': 'No other guest organizations',
  'Klicke ins Bild und tippe wie gewohnt. Das Fenster schließt sich nach der Anmeldung von selbst.': 'Click into the picture and type as usual. The window closes by itself after you sign in.',
  'Der MCP-Server läuft nicht.': 'The MCP server is not running.',
  'Fehlgeschlagen: {error}': 'Failed: {error}',
  'Verbindet …': 'Connecting…',
  'MCP-Server: {url}': 'MCP server: {url}',
  'MCP-Server auf Port {port}, Schlüssel in {file}': 'MCP server on port {port}, key in {file}',
  'Konten und Anmeldung: {url}': 'Accounts and sign-in: {url}',
  '„{name}“ entfernen? Die Anmeldung auf diesem Rechner wird gelöscht, Gastmandanten des Kontos auch.':
    'Remove "{name}"? This deletes the sign-in on this machine, along with the account’s guest organizations.',
  '„{name}“ entfernen? Das gespeicherte Passwort wird gelöscht.': 'Remove "{name}"? This deletes the saved password.',
  'Mit Plenum Sync verschwindet es auch auf deinen anderen Geräten.': 'With Plenum Sync it also goes away on your other devices.',

  // main/server-cli.ts (Befehl „plenum“ im Headless-Client)
  'Plenum ohne Fenster: MCP-Server für Agenten auf diesem Rechner.': 'Plenum without a window: MCP server for agents on this machine.',
  'Befehle:': 'Commands:',
  '[konto]': '[account]',
  '[apple-id]': '[apple-id]',
  '[adresse]': '[address]',
  'Dienst, Konten, Plenum Sync und Port des MCP-Servers zeigen': 'Show the service, accounts, Plenum Sync and the MCP server port',
  'Microsoft-Konto hinzufügen oder anmelden, im Terminal. Mit Adresse genau dieses Konto.': 'Add or sign in a Microsoft account, in the terminal. With an address, exactly that account.',
  'iCloud-Konto hinzufügen oder sein app-spezifisches Passwort eingeben': 'Add an iCloud account or enter its app-specific password',
  'Bei Plenum Sync anmelden, mit Code per Mail. Bringt Konten und Einstellungen deiner anderen Geräte.':
    'Sign in to Plenum Sync with a code by email. Brings the accounts and settings of your other devices.',
  'Stand von Plenum Sync zeigen': 'Show the state of Plenum Sync',
  'Bei Plenum Sync abmelden, die Konten bleiben hier': 'Sign out of Plenum Sync, the accounts stay here',
  'Gastmandanten eines Kontos hinzufügen': 'Add guest organizations of an account',
  'Konto mit seiner Anmeldung von diesem Rechner entfernen': 'Remove an account and its sign-in from this machine',
  'Befehle zeigen, die den MCP-Server bei Claude Code und Codex eintragen': 'Show the commands that add the MCP server to Claude Code and Codex',
  'MCP über den Plenum-Server: Stand zeigen': 'MCP through the Plenum server: show its state',
  'Für claude.ai, die Claude-App und andere Rechner erreichbar machen oder nicht mehr': 'Make it reachable for claude.ai, the Claude app and other computers, or stop',
  'Adresse und Befehl für Claude Code zeigen': 'Show the address and the command for Claude Code',
  'Neue Adresse erzeugen, die bisherige hört auf zu gehen': 'Create a new address, the current one stops working',
  'MCP von überall': 'MCP from anywhere',
  'Verbindet mit dem Plenum-Server …': 'Connecting to the Plenum server…',
  'Aus. Einschalten mit „plenum mcp remote on“.': 'Off. Turn it on with "plenum mcp remote on".',
  'An.': 'On.',
  'Dieses Gerät beantwortet Aufrufe.': 'This device answers requests.',
  'Dieses Gerät beantwortet keine Aufrufe, ein anderes Gerät mit Plenum muss es tun.': 'This device doesn’t answer requests, another device with Plenum has to.',
  'Adresse zeigen mit „plenum mcp remote url“.': 'Show the address with "plenum mcp remote url".',
  'Für claude.ai und die Claude-App (Einstellungen › Konnektoren › eigener Konnektor):': 'For claude.ai and the Claude app (Settings › Connectors › custom connector):',
  'Für Claude Code auf einem anderen Rechner:': 'For Claude Code on another computer:',
  'Die Adresse hat ein anderes Gerät erzeugt, sie steht nur dort. „plenum mcp remote rotate“ erzeugt hier eine neue, die bisherige hört dann auf zu gehen.':
    'Another device created the address, so it only shows there. "plenum mcp remote rotate" creates one here, and the current one stops working.',
  'Dieser Build kennt keinen Plenum-Server, MCP von überall gibt es hier nicht.': 'This build has no Plenum server, so MCP from anywhere isn’t available.',
  'Dafür musst du bei Plenum Sync angemeldet sein: „plenum sync login“.': 'Sign in to Plenum Sync for this: "plenum sync login".',
  'MCP von überall ist aus. Die Adresse antwortet nicht mehr, bis du sie wieder einschaltest.': 'MCP from anywhere is off. The address stops answering until you turn it on again.',
  'MCP von überall ist aus. Einschalten mit „plenum mcp remote on“.': 'MCP from anywhere is off. Turn it on with "plenum mcp remote on".',
  'Neue Adresse erzeugen? Die bisherige hört sofort auf zu gehen.': 'Create a new address? The current one stops working right away.',
  'Neueste Version installieren': 'Install the latest version',
  'Plenum von diesem Rechner entfernen': 'Remove Plenum from this machine',
  'Im Vordergrund starten (sonst läuft Plenum als Dienst)': 'Run in the foreground (otherwise Plenum runs as a service)',
  'Plenum läuft nicht. Starte den Dienst mit „systemctl --user start plenum“ oder im Vordergrund mit „plenum serve“.':
    'Plenum is not running. Start the service with "systemctl --user start plenum" or run it in the foreground with "plenum serve".',
  'Plenum läuft nicht. Starte den Dienst mit „launchctl kickstart gui/$(id -u)/io.github.timschulzrc.plenum“ oder im Vordergrund mit „plenum serve“.':
    'Plenum is not running. Start the service with "launchctl kickstart gui/$(id -u)/io.github.timschulzrc.plenum" or run it in the foreground with "plenum serve".',
  'Plenum läuft nicht. Starte die Aufgabe mit „schtasks /run /tn Plenum“ oder im Vordergrund mit „plenum serve“.':
    'Plenum is not running. Start the task with "schtasks /run /tn Plenum" or run it in the foreground with "plenum serve".',
  'Keine Verbindung zu Plenum ({error}).': 'Cannot reach Plenum ({error}).',
  'Die Verbindung zu Plenum ist abgebrochen.': 'The connection to Plenum was lost.',
  'Die Anmeldeseite lädt seit einer Minute. Anmeldung abgebrochen.': 'The sign-in page has been loading for a minute. Sign-in cancelled.',
  'Seit zehn Minuten keine Änderung auf der Anmeldeseite. Anmeldung abgebrochen.': 'The sign-in page has not changed for ten minutes. Sign-in cancelled.',
  'ausgefüllt, Enter behält den Wert': 'filled in, Enter keeps it',
  'Nummer wählen, Enter zum Abschicken: ': 'Pick a number, Enter to submit: ',
  'Leer lassen für weitere Möglichkeiten': 'leave empty for other options',
  'Eingabe': 'Input',
  'verdeckt': 'hidden',
  'Nummer wählen oder warten: ': 'Pick a number or wait: ',
  'Nummer wählen, Enter für zurück: ': 'Pick a number, Enter to go back: ',
  'Angemeldet. Plenum verbindet das Konto …': 'Signed in. Plenum is connecting the account…',
  '{name} ist verbunden.': '{name} is connected.',
  'Die Anmeldung ist fehlgeschlagen: {error}': 'Sign-in failed: {error}',
  'Die Anmeldung wurde nicht abgeschlossen.': 'The sign-in was not completed.',
  'Warte auf Microsoft …': 'Waiting for Microsoft…',
  'Die Seite hat sich geändert.': 'The page has changed.',
  'Kein Konto passt zu „{query}“.': 'No account matches "{query}".',
  'Welches Konto? ': 'Which account? ',
  'Plenum läuft ohne Fenster.': 'Plenum is running without a window.',
  'Passwort fehlt': 'Password missing',
  'In diesem Build nicht verfügbar.': 'Not available in this build.',
  'Nicht angemeldet. „plenum sync login“ bringt Konten und Einstellungen deiner anderen Geräte hierher.':
    'Not signed in. "plenum sync login" brings the accounts and settings of your other devices here.',
  'Wartet auf den Code, den Plenum an {email} geschickt hat.': 'Waiting for the code Plenum sent to {email}.',
  '{email} – verbindet …': '{email} – connecting…',
  '{email} – gleicht ab …': '{email} – syncing…',
  '{email} – Server nicht erreichbar, Änderungen gehen später raus.': '{email} – server not reachable, changes go up later.',
  '{email} – Fehler: {error}': '{email} – error: {error}',
  '{email} – abgeglichen': '{email} – synced',
  '{email} – gerade abgeglichen': '{email} – synced just now',
  '{email} – abgeglichen vor {n} min': '{email} – synced {n} min ago',
  'Läuft auf Port {port}. „plenum mcp“ zeigt die Befehle für Claude Code und Codex.': 'Running on port {port}. "plenum mcp" shows the commands for Claude Code and Codex.',
  'Noch kein Konto. Melde dich mit „plenum login“ an.': 'No account yet. Sign in with "plenum login".',
  'Für Claude Code:': 'For Claude Code:',
  'Für Codex:': 'For Codex:',
  '„{name}“ braucht eine neue Anmeldung. Jetzt anmelden?': '"{name}" needs to sign in again. Sign in now?',
  '[J/n]': '[Y/n]',
  '[j/N]': '[y/N]',
  'Neues Konto: Die Anmeldung bei Microsoft startet …': 'New account: starting the Microsoft sign-in…',
  'Neues Konto {address}: Die Anmeldung bei Microsoft startet …': 'New account {address}: starting the Microsoft sign-in…',
  'Anmeldung abgebrochen.': 'Sign-in cancelled.',
  'Agenten erreichen Plenum über den MCP-Server, „plenum mcp“ zeigt die Befehle dafür.': 'Agents reach Plenum through the MCP server. "plenum mcp" shows the commands to add it.',
  'Microsoft hat das Konto schon angemeldet, deshalb bleibt es. „plenum status“ zeigt den Stand, „plenum logout“ entfernt es.':
    'Microsoft has already signed in the account, so it stays. "plenum status" shows its state, "plenum logout" removes it.',
  'Plenum ist inzwischen neu gestartet und weiß nicht, ob Microsoft das Konto schon angemeldet hat. Es bleibt deshalb. „plenum status“ zeigt den Stand, „plenum logout“ entfernt es.':
    'Plenum has restarted since and cannot tell whether Microsoft already signed in the account, so it stays. "plenum status" shows its state, "plenum logout" removes it.',
  'Gastmandanten von {name}:': 'Guest organizations of {name}:',
  'Welche hinzufügen? Nummern mit Komma, „a“ für alle, Enter für keine: ': 'Which ones to add? Numbers separated by commas, "a" for all, Enter for none: ',
  '{name} hinzugefügt.': '{name} added.',
  'Kein angemeldetes Konto. Melde dich zuerst mit „plenum login“ an.': 'No signed-in account. Sign in with "plenum login" first.',
  'Entfernt.': 'Removed.',
  '„plenum {command}“ gibt es nur mit dem Befehl aus der Installation (docs/headless.md).':
    '"plenum {command}" only works with the command from the installation (docs/headless.md).',
  'Apple-ID: ': 'Apple ID: ',
  'Plenum braucht ein app-spezifisches Passwort, nicht das Passwort der Apple-ID. Anlegen unter account.apple.com › Anmeldung und Sicherheit › App-spezifische Passwörter.':
    'Plenum needs an app-specific password, not the password of the Apple ID. Create one at account.apple.com › Sign-In and Security › App-Specific Passwords.',
  'App-spezifisches Passwort (verdeckt): ': 'App-specific password (hidden): ',
  'Prüfe die Anmeldung bei iCloud …': 'Checking the iCloud sign-in…',
  'Dieser Build kennt keinen Plenum-Server, Plenum Sync gibt es hier nicht.': 'This build has no Plenum server, so there is no Plenum Sync here.',
  'Ohne Schlüsselbund liegen die Anmeldung bei Plenum Sync und iCloud-Passwörter im Klartext in Dateien, die nur dein Benutzer lesen kann (siehe docs/headless.md).':
    'Without a keyring, the Plenum Sync sign-in and iCloud passwords are stored as plain text in files only your user can read (see docs/headless.md).',
  'Ohne Schlüsselbund liegt die Anmeldung im Klartext in einer Datei, die nur dein Benutzer lesen kann (siehe docs/headless.md).':
    'Without a keyring, the sign-in is stored as plain text in a file only your user can read (see docs/headless.md).',
  'Nicht angemeldet.': 'Not signed in.',
  'Bei Plenum Sync abgemeldet. Die Konten bleiben auf diesem Rechner.': 'Signed out of Plenum Sync. The accounts stay on this machine.',
  'Schon bei Plenum Sync angemeldet als {email}. Abmelden mit „plenum sync logout“.': 'Already signed in to Plenum Sync as {email}. Sign out with "plenum sync logout".',
  'Mailadresse für Plenum Sync: ': 'Email address for Plenum Sync: ',
  'Plenum hat einen Code an {email} geschickt. Er gilt zehn Minuten.': 'Plenum sent a code to {email}. It is valid for ten minutes.',
  'Code aus der Mail: ': 'Code from the email: ',
  'Angemeldet als {email}. Plenum gleicht ab …': 'Signed in as {email}. Plenum is syncing…',
  'Diese Konten brauchen hier noch eine Anmeldung:': 'These accounts still need to sign in here:',
  'Unbekannter Befehl: {command}': 'Unknown command: {command}',
  'Keine Eingabe mehr, abgebrochen.': 'No more input, stopped.',
  'Der Pfad zum Datenordner ist für den Socket zu lang: {path}': 'The path to the data folder is too long for the socket: {path}',
  'Der Befehl „plenum“ erreicht den Server nicht: {error}': 'The "plenum" command cannot reach the server: {error}'
} satisfies Record<string, string>
