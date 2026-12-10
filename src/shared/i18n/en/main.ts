// Hauptprozess: Menü, Mitteilungen, Dialoge, Fehlermeldungen und Texte aus der Teams-Verbindung
export default {
  // main/index.ts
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

  // main/server-page.ts (Servermodus)
  'Plenum-Server': 'Plenum server',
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
  '„{name}“ entfernen? Die Anmeldung auf diesem Server wird gelöscht, Gastmandanten des Kontos auch.':
    'Remove "{name}"? This deletes the sign-in on this server, along with the account’s guest organizations.',

  // main/server-cli.ts (Befehl „plenum“ im Servermodus)
  'Plenum-Server: MCP-Server für Agenten auf diesem Rechner, ohne Fenster.': 'Plenum server: MCP server for agents on this machine, without a window.',
  'Befehle:': 'Commands:',
  '[konto]': '[account]',
  'Dienst, Konten und Port des MCP-Servers zeigen': 'Show the service, accounts and the MCP server port',
  'Microsoft-Konto hinzufügen oder neu anmelden, im Terminal': 'Add a Microsoft account or sign in again, in the terminal',
  'Gastmandanten eines Kontos hinzufügen': 'Add guest organizations of an account',
  'Konto mit seiner Anmeldung von diesem Server entfernen': 'Remove an account and its sign-in from this server',
  'Befehle zeigen, die den MCP-Server bei Claude Code und Codex eintragen': 'Show the commands that add the MCP server to Claude Code and Codex',
  'Neueste Version installieren': 'Install the latest version',
  'Plenum von diesem Server entfernen': 'Remove Plenum from this server',
  'Im Vordergrund starten (sonst läuft Plenum als Dienst)': 'Run in the foreground (otherwise Plenum runs as a service)',
  'Plenum läuft nicht. Starte den Dienst mit „systemctl --user start plenum“ oder im Vordergrund mit „plenum serve“.':
    'Plenum is not running. Start the service with "systemctl --user start plenum" or run it in the foreground with "plenum serve".',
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
  'Plenum-Server läuft.': 'Plenum server is running.',
  'Läuft auf Port {port}. „plenum mcp“ zeigt die Befehle für Claude Code und Codex.': 'Running on port {port}. "plenum mcp" shows the commands for Claude Code and Codex.',
  'Noch kein Konto. Melde dich mit „plenum login“ an.': 'No account yet. Sign in with "plenum login".',
  'Für Claude Code:': 'For Claude Code:',
  'Für Codex:': 'For Codex:',
  '„{name}“ braucht eine neue Anmeldung. Jetzt anmelden?': '"{name}" needs to sign in again. Sign in now?',
  '[J/n]': '[Y/n]',
  '[j/N]': '[y/N]',
  'Neues Konto: Die Anmeldung bei Microsoft startet …': 'New account: starting the Microsoft sign-in…',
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
  '„plenum {command}“ gibt es nur mit dem Befehl aus der Installation (scripts/install-server.sh).':
    '"plenum {command}" only works with the command from the installation (scripts/install-server.sh).',
  'Unbekannter Befehl: {command}': 'Unknown command: {command}',
  'Keine Eingabe mehr, abgebrochen.': 'No more input, stopped.',
  'Der Pfad zum Datenordner ist für den Socket zu lang: {path}': 'The path to the data folder is too long for the socket: {path}',
  'Der Befehl „plenum“ erreicht den Server nicht: {error}': 'The "plenum" command cannot reach the server: {error}'
} satisfies Record<string, string>
