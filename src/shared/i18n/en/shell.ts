// App-Rahmen, Leiste, Kontomenü und Einstellungen
export default {
  // renderer/src/MainApp.tsx
  'Die Anmeldung für {account} ist abgelaufen.': 'Your sign-in for {account} has expired.',
  'Bitte melde dich im Microsoft-Fenster an, um Teams zu verbinden.': 'Sign in through the Microsoft window to connect Teams.',
  'Anmelden': 'Sign in',
  'Verbindung zu Teams unterbrochen.': 'Lost connection to Teams.',
  'Neu verbinden': 'Reconnect',
  'Daten werden synchronisiert …': 'Syncing data…',
  'Anmeldefenster öffnen': 'Open sign-in window',
  'Willkommen bei Teams': 'Welcome to Teams',
  'Melde dich mit deinem Geschäfts- oder Schulkonto an. Die Anmeldung läuft direkt bei Microsoft, die App nutzt danach die Teams-Web-App im Hintergrund.':
    'Sign in with your work or school account. You sign in directly with Microsoft, then the app runs the Teams web app in the background.',
  'Anruf': 'Call',
  'Stummschaltung aufheben': 'Unmute',
  'Stummschalten': 'Mute',
  'Verlassen': 'Leave',

  // renderer/src/store.ts
  'Unbekannt': 'Unknown',

  // renderer/src/update.ts
  '{message}. Klicken für neuen Versuch.': '{message}. Click to try again.',
  'Version {version} ist verfügbar. Klicken zum Herunterladen.': 'Version {version} is available. Click to download.',
  'Update wird geladen ({percent} %)': 'Downloading update ({percent}%)',
  'Version {version} ist geladen. Klicken, um neu zu starten und zu installieren.': 'Version {version} is downloaded. Click to restart and install.',
  'Update wird installiert …': 'Installing update…',
  'Plenum ist aktuell.': 'Plenum is up to date.',
  'Updates sind nicht verfügbar.': 'Updates are not available.',
  'Noch nicht geprüft.': 'Not checked yet.',
  'Suche nach Updates …': 'Checking for updates…',
  'Version {version} ist verfügbar.': 'Version {version} is available.',
  'Version {version} wird geladen ({percent} %).': 'Downloading version {version} ({percent}%).',
  'Version {version} ist bereit. Ein Neustart installiert sie.': 'Version {version} is ready. Restart to install it.',
  'Update wird installiert, die App startet gleich neu.': 'Installing update. The app will restart shortly.',
  'Beim Update ist ein Fehler aufgetreten.': 'Something went wrong while updating.',
  'Zuletzt geprüft um {time} Uhr': 'Last checked at {time}',
  'Plenum startet neu, um Version {version} zu installieren. Der laufende Anruf wird dabei beendet. Jetzt neu starten?':
    'Plenum will restart to install version {version}. This ends your current call. Restart now?',

  // renderer/src/components/SettingsDialog.tsx
  'Allgemein': 'General',
  'Konten': 'Accounts',
  'Jedes Konto und jeder Gastmandant läuft in einer eigenen, getrennten Sitzung der Teams-Web-App.':
    'Each account and guest organization runs in its own separate session of the Teams web app.',
  'Darstellung': 'Appearance',
  'Benachrichtigungen': 'Notifications',
  'Die Signaturen kommen aus Outlook, mit Formatierung und Logo. Neue Mails und Antworten bekommen den Standard, den du dort eingestellt hast. Beim Schreiben wählst du eine andere, änderst sie für diese Mail oder lässt sie weg. Die Signaturen selbst bearbeitest du in Outlook unter Einstellungen › Konten › Signaturen.':
    'Signatures come from Outlook, with formatting and logo. New emails and replies get the default you set there. While writing, you can pick another one, change it for this email or leave it out. You edit the signatures themselves in Outlook under Settings › Accounts › Signatures.',
  '„{name}“': '“{name}”',
  'keine##Signatur': 'none',
  'Wird aus Outlook geladen …': 'Loading from Outlook …',
  'Aus Outlook nicht erreichbar.': 'Could not reach Outlook.',
  '{n} Signatur in Outlook. Neue Mails: {forNew}, Antworten: {forReply}.': '{n} signature in Outlook. New emails: {forNew}, replies: {forReply}.',
  '{n} Signaturen in Outlook. Neue Mails: {forNew}, Antworten: {forReply}.': '{n} signatures in Outlook. New emails: {forNew}, replies: {forReply}.',
  'Signatur · {account}': 'Signature · {account}',
  'Signaturen auch mit Apple Intelligence erkennen': 'Also detect signatures with Apple Intelligence',
  'Nach links wischen': 'Swipe left',
  'Nach rechts wischen': 'Swipe right',
  'Keine##Wischaktion': 'None',
  'Mit zwei Fingern auf dem Trackpad oder dem seitlichen Scrollrad der Maus über eine Mail in der Liste.': 'With two fingers on the trackpad or the side scroll wheel of the mouse, over an email in the list.',
  'Auf diesem Mac nicht verfügbar (macOS 26 oder neuer mit eingeschaltetem Apple Intelligence). Signaturen erkennt die App dann nur mit festen Regeln.':
    'Not available on this Mac (requires macOS 26 or later with Apple Intelligence turned on). The app then detects signatures with fixed rules only.',
  'Findet Signaturen, die die festen Regeln nicht erkennen. Das Modell läuft auf dem Mac, die Mail verlässt das Gerät nicht. Ausblenden lassen sich Signaturen im Lesebereich.':
    'Finds signatures the fixed rules miss. The model runs on your Mac, and the email never leaves the device. You can hide signatures in the reading pane.',
  'Anrufe': 'Calls',
  'Geräte': 'Devices',
  'Diese Auswahl gilt für Anrufe und Besprechungen. „Standard“ übernimmt die Einstellung aus Teams.':
    'These choices apply to calls and meetings. “Default” uses the setting from Teams.',
  'Berechtigungen': 'Permissions',
  'Erteile die Freigaben hier vorab, dann fragt macOS nicht erst mitten im ersten Anruf nach.':
    'Grant access here in advance so macOS does not ask in the middle of your first call.',
  'App': 'App',
  'Updates': 'Updates',
  'Claude Code und Codex': 'Claude Code and Codex',
  'Claude Code, Codex und andere MCP-Clients auf diesem Gerät lesen darüber Chats, Kanäle, geteilte Dateien, Anrufverlauf, Aktivität, Kalender und E-Mails aller Konten. Sie können nichts senden oder ändern.':
    'Through this, Claude Code, Codex and other MCP clients on this device read chats, channels, shared files, call history, activity, calendar and email of all accounts. They cannot send or change anything.',
  'Datenschutz': 'Privacy',
  'Feedback': 'Feedback',
  'Diagnose': 'Diagnostics',
  'Einstellungen': 'Settings',
  'Zurück': 'Back',
  'Eine Freigabe fehlt': 'A permission is missing',
  'Konto hinzufügen': 'Add account',
  'Gastmandanten ohne eigene Teams-Web-App': 'Guest tenants without their own Teams web app',
  'Spart Arbeitsspeicher. Chats, Teams und Aktivität der Gastmandanten holt die App dann selbst. Eingehende Anrufe in Gastmandanten klingeln nicht. Für eigene Anrufe und Besprechungen dort startet die Web-App kurz.':
    'Saves memory. The app then fetches chats, teams and activity of guest tenants itself. Incoming calls in guest tenants do not ring. For your own calls and meetings there, the web app starts for a while.',
  'Teams-Web-App deiner Konten nur bei Bedarf': 'Teams web app of your accounts only when needed',
  'Das Profilbild oben zeigt das Hauptkonto. Neue Mails, Termine und Chats beginnen darin, du kannst das Konto dort aber jedes Mal wählen. Alles andere zeigt die App für alle Konten gleich.':
    'The profile picture at the top shows the main account. New emails, events and chats start in it, but you can pick the account there every time. Everything else looks the same for all accounts.',
  'Spart Arbeitsspeicher. Chats, Teams und Aktivität holt die App dann selbst und meldet dich als verfügbar, solange du am Rechner bist. Für eigene Anrufe, Besprechungen und die Teams-Webansicht startet die Web-App und geht einige Minuten danach wieder.':
    'Saves memory. The app then fetches chats, teams and activity itself and shows you as available while you are at your computer. For your own calls, meetings and the Teams web view, the web app starts and quits a few minutes later.',
  'Eingehende Anrufe klingeln dann nicht in Plenum.': 'Incoming calls will not ring in Plenum.',
  'Benachrichtigungen anzeigen': 'Show notifications',
  'Ton abspielen': 'Play sound',
  'Nachrichtenvorschau anzeigen': 'Show message preview',
  'Ob macOS die Mitteilungen dieser App anzeigt, prüfst du unter Berechtigungen.': 'Check under Permissions whether macOS shows notifications from this app.',
  'Standard (wie in Teams)': 'Default (same as Teams)',
  'Kamera': 'Camera',
  'Mikrofon##Gerät': 'Microphone',
  'Lautsprecher': 'Speaker',
  'Fehlen Geräte in der Liste, lies sie neu ein. Ohne Freigabe für Mikrofon und Kamera kennt die App ihre Namen nicht.':
    'If devices are missing from the list, detect them again. Without microphone and camera access, the app does not know their names.',
  'Geräte erkennen': 'Detect devices',
  'Version {version}': 'Version {version}',
  'Release-Notes': 'Release notes',
  'Herunterladen': 'Download',
  'Neu starten und installieren': 'Restart and install',
  'Nach Updates suchen': 'Check for updates',
  'Anonyme Nutzungsdaten und Fehlerberichte': 'Anonymous usage data and error reports',
  'Die App sendet, welche Funktionen genutzt werden und wo Fehler auftreten. Nachrichten, Namen, Mailadressen und Kontodaten gehen nie mit.':
    'The app sends which features are used and where errors occur. Messages, names, email addresses and account data are never included.',
  'Was genau gesendet wird': 'What exactly is sent',
  'Anonyme ID dieser Installation': 'Anonymous ID of this installation',
  'Nenne sie bei einem Fehlerbericht, dann lassen sich die passenden Fehlermeldungen finden.': 'Include it in a bug report so the matching error reports can be found.',
  'Noch kein Konto verbunden.': 'No account connected yet.',
  '{audience} bis {time}': '{audience} until {time}',
  'Verbindungsdetails': 'Connection details',
  'Problem': 'Problem',
  'Idee': 'Idea',
  'Sonstiges': 'Other',
  'Was ist passiert, und was hast du erwartet?': 'What happened, and what did you expect?',
  'Was fehlt dir, oder was würde dir die Arbeit leichter machen?': 'What is missing, or what would make your work easier?',
  'Was möchtest du loswerden?': 'What would you like to tell us?',
  'Danke, dein Feedback ist angekommen.': 'Thanks, we received your feedback.',
  'Senden fehlgeschlagen: {error}': 'Sending failed: {error}',
  'Mit dem Text gehen App-Version und macOS-Version mit. Schreib bitte keine vertraulichen Inhalte hinein.':
    'The app and macOS versions are sent along with the text. Please do not include confidential content.',
  'Lieber als GitHub-Issue': 'Prefer a GitHub issue',
  'Wird gesendet …': 'Sending…',
  'Senden': 'Send',
  'Webansicht': 'Web view',
  '{account} abmelden und entfernen?': 'Sign out of {account} and remove it?',
  'Entfernen': 'Remove',
  'Mandanten konnten nicht geladen werden ({error}).': 'Could not load organizations ({error}).',
  'Weitere Mandanten, in denen du Gast bist. Eingeschaltete erscheinen als eigener Block in der Chatliste.':
    'Other organizations where you are a guest. Turned-on ones appear as their own section in the chat list.',
  'Gast': 'Guest',
  'Mitglied': 'Member',
  'in Teams ausgeblendet': 'hidden in Teams',
  'In der Chatliste': 'In chat list',

  // renderer/src/components/McpSettings.tsx
  'Kopiert': 'Copied',
  'Neuen Schlüssel erzeugen? Bisherige Einträge in Claude Code und Codex funktionieren danach nicht mehr. Entferne sie (claude mcp remove --scope user {name} bzw. codex mcp remove {name}) und führe den neuen Befehl aus.':
    'Create a new key? Existing entries in Claude Code and Codex will stop working. Remove them (claude mcp remove --scope user {name} or codex mcp remove {name}) and run the new command.',
  'MCP-Server': 'MCP server',
  'Der Server startet nicht: {error}': 'The server does not start: {error}',
  'Läuft auf 127.0.0.1:{port}, solange die App geöffnet ist.': 'Runs on 127.0.0.1:{port} while the app is open.',
  'Startet …': 'Starting…',
  'Befehl kopieren': 'Copy command',
  'Andere Clients und Konfigurationsdateien': 'Other clients and config files',
  '.mcp.json, ~/.claude.json und andere Clients mit JSON-Konfiguration': '.mcp.json, ~/.claude.json and other clients with JSON config',
  'Kopieren': 'Copy',
  'Die Adresse enthält einen geheimen Schlüssel. Wer ihn kennt, kann auf diesem Gerät deine Teams-Daten lesen.':
    'The address contains a secret key. Anyone who knows it can read your Teams data on this device.',
  'Neuer Schlüssel': 'New key',

  // renderer/src/components/PermissionSettings.tsx
  'Für Anrufe und Besprechungen.': 'For calls and meetings.',
  'Für Video in Anrufen und Besprechungen.': 'For video in calls and meetings.',
  'Bildschirmaufnahme': 'Screen recording',
  'Zum Teilen von Bildschirm oder Fenster.': 'For sharing your screen or a window.',
  'Erlaubt': 'Allowed',
  'Noch nicht gefragt': 'Not asked yet',
  'Keine Freigabe nötig': 'No permission needed',
  'Gesperrt': 'Restricted',
  'Nicht erlaubt': 'Not allowed',
  'Abgelehnt': 'Denied',
  'Eine Geräteverwaltung oder die Bildschirmzeit sperrt den Zugriff. Nur deren Verwaltung kann ihn freigeben.':
    'Device management or Screen Time blocks access. Only whoever manages it can allow it.',
  'Kam keine Rückfrage, hat macOS schon einmal gefragt. Schalte Plenum in den Systemeinstellungen unter Bildschirmaufnahme ein. macOS bietet danach an, die App neu zu starten, erst dann greift die Freigabe.':
    'If no prompt appeared, macOS has asked before. Turn on Plenum in System Settings under Screen Recording. macOS then offers to restart the app, and access only takes effect after that.',
  '„Anfragen“ trägt Plenum in die Systemeinstellungen ein und fragt beim ersten Mal nach.': '“Request” adds Plenum to System Settings and asks the first time.',
  'macOS fragt nicht noch einmal. Schalte Plenum in den Systemeinstellungen ein.': 'macOS will not ask again. Turn on Plenum in System Settings.',
  'Wird angefragt …': 'Requesting…',
  'Anfragen': 'Request',
  'Erlauben': 'Allow',
  'Systemeinstellungen': 'System Settings',
  'Mitteilungen': 'Notifications',
  'Mitteilungen von macOS': 'macOS notifications',
  'Testmitteilung wird gesendet …': 'Sending test notification…',
  'macOS zeigt keine Mitteilungen dieser App an ({error}). Erlaube sie in den Systemeinstellungen unter Mitteilungen.':
    'macOS does not show notifications from this app ({error}). Allow them in System Settings under Notifications.',
  'macOS zeigt keine Mitteilungen dieser App an. Erlaube sie in den Systemeinstellungen unter Mitteilungen.':
    'macOS does not show notifications from this app. Allow them in System Settings under Notifications.',
  'Testmitteilung gesendet. Kam kein Banner, sind Mitteilungen für diese App in den Systemeinstellungen aus oder ein Fokus ist aktiv.':
    'Test notification sent. If no banner appeared, notifications for this app are off in System Settings or a Focus is on.',
  'macOS meldet nicht, ob Mitteilungen erlaubt sind. „Testen“ fragt beim ersten Mal nach und zeigt ein Banner.':
    'macOS does not report whether notifications are allowed. “Test” asks the first time and shows a banner.',
  'Testen': 'Test',

  // renderer/src/components/TitleBar.tsx
  'Verfügbar': 'Available',
  'Beschäftigt': 'Busy',
  'Nicht stören': 'Do not disturb',
  'Bin gleich zurück': 'Be right back',
  'Als abwesend anzeigen': 'Appear away',
  'Als offline anzeigen': 'Appear offline',
  'Status zurücksetzen': 'Reset status',
  'Vorwärts': 'Forward',
  'Einstellungen und mehr': 'Settings and more',
  'Daten neu laden': 'Reload data',
  'Daten aller Konten neu laden': 'Reload data for all accounts',
  'Status festlegen': 'Set status',
  'Mandant': 'Organization',
  'Verbunden': 'Connected',
  'Anmeldung erforderlich': 'Sign-in required',
  'Verbindung wird hergestellt …': 'Connecting…',
  'Wird gestartet …': 'Starting…',
  'Fehler': 'Error',
  'Suchen (⌘E)': 'Search (⌘E)',
  'Chats': 'Chats',
  'Kanäle': 'Channels',
  'Personen': 'People',

  // renderer/src/components/ProfileMenu.tsx
  'Status und Konten': 'Status and accounts',
  'Status je Konto': 'Status per account',
  'Alle Konten': 'All accounts',
  'Unterschiedlich': 'Mixed',
  'Gilt für {n} verbundenes Konto.': 'Applies to {n} connected account.',
  'Gilt für die {n} verbundenen Konten.': 'Applies to the {n} connected accounts.',
  'Hauptkonto': 'Main account',
  'Teams-Webansicht': 'Teams web view',
  'Konten verwalten …': 'Manage accounts…',

  // renderer/src/components/Rail.tsx
  'Aktivität': 'Activity',
  'Chat': 'Chat',
  'E-Mail': 'Email',
  'Kalender': 'Calendar',
  '{name}, {count} ungelesen': '{name}, {count} unread',
  'Einstellungen (⌘ ,)': 'Settings (⌘ ,)',

  // renderer/src/components/AccountGroups.tsx
  'Nicht geladen: {accounts}': 'Not loaded: {accounts}',
  'Nach Konto gruppieren': 'Group by account',

  // renderer/src/components/Avatars.tsx
  'Verfügbar, untätig': 'Available, idle',
  'Abwesend': 'Away',
  'Offline': 'Offline',
  'Status unbekannt': 'Status unknown',
  'In einem Anruf': 'In a call',
  'In einer Telefonkonferenz': 'In a conference call',
  'In einer Besprechung': 'In a meeting',
  'Präsentiert': 'Presenting',
  'Nur dringende Unterbrechungen': 'Urgent interruptions only',
  'Nicht im Büro': 'Out of office',
  'Du schreibst als {account}': 'You are writing as {account}',
  'Du schreibst als {account} (Gast bei {tenant})': 'You are writing as {account} (guest at {tenant})',

  // renderer/src/components/EmojiPicker.tsx
  'Suchergebnisse': 'Search results',
  'Nichts gefunden': 'Nothing found',
  'Zuletzt verwendet': 'Recently used',
  'Emoji suchen': 'Search emoji'
} satisfies Record<string, string>
