# Nutzungsdaten und Fehlerberichte

Plenum sendet anonyme Nutzungsdaten und Fehlerberichte an [PostHog](https://posthog.com), ein Analysewerkzeug mit Rechenzentrum in der EU. Damit sehe ich, welche Funktionen genutzt werden, wo Anrufe scheitern und welche Fehler bei wem auftreten.

## Wann die App sendet

- Builds mit Projektschlüssel senden, solange der Schalter unter Einstellungen › Datenschutz an ist. Er ist anfangs an, die App fragt nicht nach. Die Release-Pipeline setzt den Schlüssel aus den Repository-Variablen. `pnpm run dev` und Builds aus Forks haben keinen Schlüssel und senden nichts.
- Ist der Schalter aus (`usageData: false` in `settings.json`), sendet die App keine Nutzungsdaten und keine Fehlerberichte mehr, auch nicht das Ausschalten selbst. Was in den Sekunden davor entstand und noch in der Warteschlange lag (höchstens 10 Sekunden), geht noch raus. Wer wieder einschaltet, sendet ein `setting_changed` mit `usageData` und den aktuellen Stand der Einstellungen.
- Feedback unter Einstellungen › Feedback geht auch bei ausgeschaltetem Schalter raus, denn das schickt die Person selbst ab.
- Unter Einstellungen › Datenschutz steht die anonyme ID der Installation. Wer einen Fehler meldet, kann sie nennen, dann lassen sich die passenden Fehlermeldungen finden.
- Feedback trägt dieselbe ID.

## Was nie gesendet wird

- Inhalte von Nachrichten, Betreffzeilen, Suchbegriffe, Dateinamen
- Namen, Mailadressen, Telefonnummern, Konto- und Tenant-IDs
- IDs von Chats, Kanälen, Teams, Besprechungen und Personen
- Gerätenamen von Kamera, Mikrofon und Lautsprecher (nur, ob eins gewählt ist)
- Anmeldetokens und Cookies
- IP-Adressen: Das PostHog-Projekt speichert sie nicht (`anonymize_ips`), GeoIP ist aus

Einzige Ausnahme mit freiem Text ist die Rückmeldung, die ein Agent über das MCP-Werkzeug `send_feedback` selbst an die Entwickler schreibt (siehe unten). Das Werkzeug bittet um eine Beschreibung ohne persönliche Angaben, und Plenum filtert den Text vor dem Senden.

Fehlermeldungen und Stacktraces laufen vor dem Senden durch `scrubText` in [src/shared/analytics.ts](../src/shared/analytics.ts). Die Funktion ersetzt Mailadressen, Teams-IDs (`19:…@thread.v2`, `8:orgid:…`), GUIDs, Tokens, Query-Strings von URLs und den Benutzernamen in Pfaden. Die Tests in [test/analytics.test.ts](../test/analytics.test.ts) prüfen das.

## Was gesendet wird

Kennung ist eine zufällige ID pro Installation (`analytics.json` im Datenordner). Stable und Nightly teilen sich den Datenordner und damit die ID. Eine Sitzung endet nach 30 Minuten ohne Bedienung.

Jedes Ereignis trägt: App-Version, Kanal (`stable`, `nightly`, `dev`), Betriebssystem und Version, Architektur, Electron-Version, Sprache des Systems und die Zahl der Konten.

Aktionen aus der Oberfläche tragen zusätzlich `duration_ms`, die Dauer des Aufrufs.

### Stand der Einstellungen

`setting_changed` zählt nur, wer eine Einstellung ändert. Ob ein Standardwert passt oder eine Einstellung wegkann, zeigt erst der Stand bei allen. Deshalb setzt die App beim Start (`app_started`) und nach jeder Änderung (`$set`) Eigenschaften der Installation mit dem aktuellen Wert jeder Einstellung. Fehlt ein Wert in `settings.json`, steht der Standard da, der in der App gilt. Die Werte baut `settingsSnapshot` in [src/shared/analytics.ts](../src/shared/analytics.ts).

| Eigenschaft | Werte |
| --- | --- |
| `setting_theme` | `system`, `light`, `dark` |
| `setting_language` | `system`, `de`, `en` |
| `setting_timeFormat` | `auto`, `24h`, `12h` |
| `setting_notifications`, `setting_notificationSound`, `setting_showMessagePreview` | `true`, `false` |
| `setting_chatPreviews`, `setting_groupMeetingChats`, `setting_emojiShortcuts` | `true`, `false` |
| `setting_groupActivityByAccount`, `setting_groupCallsByAccount` | `true`, `false` |
| `setting_callVideoFit` | `contain`, `cover` |
| `setting_preferredCamera`, `setting_preferredMic`, `setting_preferredSpeaker` | `chosen`, `default` (nie der Gerätename) |
| `setting_mailSwipeLeft`, `setting_mailSwipeRight` | `delete`, `archive`, `read`, `flag`, `none` |
| `setting_mailSendDelay` | Sekunden bis zum Verschicken einer gesendeten Mail, `0` heißt sofort (Standard `30`) |
| `setting_mailChatLab` | Experiment Mail als Chat an (`true`, `false`) |
| `setting_agentLab` | Experiment Agent an (`true`, `false`) |
| `setting_syncPresence` | Status aller Microsoft-Konten abgleichen (`true`, `false`) |
| `setting_callNotesLab` | Experiment Mitschrift von Anrufen an (`true`, `false`) |
| `setting_callNotesMode` | Mitschrift bei jedem Anruf (`always`) oder nur auf Knopfdruck (`manual`) |
| `setting_mailSignatureModel` | `true`, `false` |
| `setting_mailSignature` | `true`: bei mindestens einem Konto ist eine Outlook-Signatur als Standard gewählt (nie Name oder Inhalt) |
| `setting_primaryAccount` | `chosen`, `default` (nie das Konto) |
| `setting_eventReminder` | Minuten vor Beginn, `off`, `mixed` (Hauptkonten mit verschiedenen Werten), fehlt ohne Hauptkonto |
| `setting_mcp` | MCP-Server an (`true`, `false`) |
| `setting_mcpRemote` | MCP von überall für das Plenum-Konto an (`true`, `false`), ohne Plenum Sync `false` |
| `setting_mcpRemoteAnswers` | Dieses Gerät beantwortet Aufrufe über den Plenum-Server (`true`, `false`, Standard `true`) |
| `setting_orbisDesign` | Neues Design an (`true`, `false`) |
| `setting_orbisAccent` | Akzentfarbe des neuen Designs: `amber` (Standard), `orange`, `rose`, `violet`, `blue`, `teal`, `green`, `graphite`. Steht auch bei ausgeschaltetem Design da |
| `setting_agentPermissionMode` | Rechte des Agenten (`auto`, `bypass`, `ask`) |

Das Dashboard „Plenum – Einstellungen und Funktionen“ zählt daraus je Einstellung die aktiven Installationen der letzten 30 Tage mit jedem Wert. Dort steht auch, wie viele Installationen jede Funktion genutzt haben.

### App

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `app_started` | Start | `launch_ms`, `first_launch`, `updated_from`, `notifications`, `language` (Sprache der Oberfläche: `de`, `en`), `language_setting` (`system`, `de`, `en`) |
| `app_updated` | erster Start nach einem Update | `from_version` |
| `app_focused` | ein Fenster der App bekommt den Fokus, höchstens alle 30 Minuten | `route` |
| `$screen` | Ansicht gewechselt | `$screen_name`: `welcome`, `chat`, `teams`, `activity`, `mail`, `calendar`, `calls`, `files`, `settings`; bei `settings` zusätzlich `settings_page` (`accounts`, `plenum`, `appearance`, `notifications`, `devices`, `permissions`, `updates`, `mcp`, `privacy`, `feedback`, `diagnostics`); bei `activity` und `calls` mit mehreren Konten zusätzlich `grouped_by_account` (Liste nach Konto gruppiert) |
| `keyboard_shortcut` | Tastenkürzel im Hauptfenster | `shortcut` |
| `setting_changed` | Einstellung geändert (z. B. `language` mit `system`, `de`, `en`), auch der Schalter „Nach Konto gruppieren“ in Aktivität und Anrufen (`groupActivityByAccount`, `groupCallsByAccount`) und die Wischaktionen der Mailliste (`mailSwipeLeft`, `mailSwipeRight` mit `delete`, `archive`, `read`, `flag`, `none`), die Verzögerung beim Senden von Mails (`mailSendDelay` mit den Sekunden, `0` für sofort), das Hauptkonto in Einstellungen › Konten (`primaryAccount` mit `changed`, ohne das Konto), die Terminerinnerung eines Kontos (`eventReminder` mit den Minuten vor Beginn oder `off`, ohne das Konto), das neue Design (`orbisDesign`) und seine Akzentfarbe (`orbisAccent` mit dem Namen der Farbe), die Rechte des Agenten (`agentPermissionMode` mit `auto`, `bypass`, `ask`), der Abgleich des Status aller Microsoft-Konten (`syncPresence`), die Mitschrift von Anrufen (`callNotesMode` mit `always`, `manual`, `callNotesLanguage` mit `de-DE`, `en-US`, `ui`), das Wiedereinschalten der Nutzungsdaten (`usageData` mit `true`) | `setting`, `value` |
| `feedback_sent` | Feedback abgeschickt | `kind`, `message`, `message_length` |

### Konten und Verbindung

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `account_add_started`, `account_removed` | Konto hinzugefügt, entfernt (`account_switched` gab es bis zum Wegfall des Kontowechslers) | |
| `tenant_added` | Gastmandant als eigener Block in der Chatliste angelegt | (bis Dezember 2026 `cookies`) |
| `icloud_account_added` | iCloud-Konto hinzugefügt oder sein Passwort ersetzt (nach erfolgreicher Anmeldung) | `replaced` |
| `sign_in_required` | neues Konto muss sich anmelden | |
| `sign_in_expired` | Anmeldung eines bekannten Kontos ist abgelaufen | |
| `account_connected` | Konto ist verbunden | `seconds`, `after` (`start`, `sign_in`, `reconnect`), `first_sign_in`, `complete` (Teams und Kanäle verfügbar) |
| `account_connect_slow` | Konto ist nach 2 Minuten noch nicht verbunden | `status`, `seconds` |
| `sign_in_needed` | stille Anmeldung geht nicht, höchstens alle 30 Minuten je Konto und Grund | `reason` (`interaction`: Microsoft will eine Eingabe, `config`: Anmeldung abgelehnt, `denied`: Teams lehnt ab, `identity`: Token aus einem anderen Mandanten), `guest` |
| `sync_failed` | Synchronisierung gescheitert, höchstens alle 30 Minuten | `kind`, `status`, `error` |
| `sign_in_window_opened`, `account_reconnect_clicked`, `connection_details_opened` | Knöpfe in Einstellungen und Menü | |
| `plenum_code_requested`, `plenum_signed_in`, `plenum_signed_out` | Plenum-Konto: Code angefordert, angemeldet, abgemeldet (ohne Adresse) | |

### Chats und Kanäle

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `conversation_opened` | Chat oder Kanal geöffnet | `kind` (`oneOnOne`, `group`, `meeting`, `channel` …), `view` |
| `new_chat_opened`, `chat_created` | neuer Chat | `members`, `has_topic` |
| `message_sent` | Nachricht gesendet | `conversation_kind`, `is_thread_reply`, `has_subject`, `importance`, `has_images`, `has_gif`, `has_quote`, `has_code`, `has_list`, `has_link` |
| `message_edited`, `message_deleted` | Nachricht bearbeitet oder gelöscht | `conversation_kind` |
| `reaction_added`, `reaction_removed` | Reaktion | `reaction` (z. B. `like`, `heart`), `conversation_kind` |
| `people_searched` | Personensuche, höchstens einmal pro Minute | |
| `gifs_searched` | GIF-Auswahl geöffnet oder gesucht, höchstens einmal pro Minute | |
| `presence_changed` | eigener Status gesetzt, je Konto ein Ereignis | `availability` |
| `presence_menu_set` | Status im Profilmenü gesetzt | `scope` (`all`: für alle Konten, `account`: für ein Konto), `accounts` (Zahl der Konten), `guest` (ein Gastmandant war dabei) |
| `presence_synced` | „Status abgleichen“ hat andere Konten auf rot gesetzt, weil ein Konto beschäftigt ist oder nicht stören will. Ein Ereignis je Abgleich, nicht je Konto. Wechselt die Quelle auf „Nicht stören“, kommt ein zweites | `availability` (`Busy`, `DoNotDisturb`), `accounts` (Zahl der gesetzten Konten) |
| `presence_sync_released` | Abgleich zurückgenommen: Alle Konten sind wieder frei, der Schalter ist aus oder ein Start räumt nach einem Absturz auf | `accounts`, `minutes` (wie lange die Konten rot waren, `null` nach einem Neustart) |
| `presence_sync_failed` | Setzen oder Zurücknehmen scheiterte, höchstens alle 30 Minuten je Richtung | `action` (`set`, `reset`), `error` |
| `out_of_office_set` | Abwesenheit (automatische Antworten) im Dialog gespeichert | `status` (`disabled`, `alwaysEnabled`, `scheduled`), `external_audience` (`none`, `contactsOnly`, `all`), `hours` (Länge des Zeitraums in Stunden, nur bei `scheduled`) |
| `chat_section_changed` | Favoriten und Abschnitte | `action` |
| `image_action` | Bild kopiert oder gespeichert | `action` |
| `activity_marked_read`, `chat_opened_from_call` | | |
| `activity_item_opened` | ungelesener Eintrag in der Aktivität geöffnet | |
| `person_card_opened` | Profilkarte geöffnet (Klick auf Name oder Bild im Chat, auf eine Person im Anruf) | `context` (`chat`, `call`) |
| `person_card_action` | Knopf in der Profilkarte | `action` (`copy_email`, `write_mail`), `context` |
| `chat_opened_from_message` | Chat aus der Profilkarte im Chat geöffnet | |

### Kalender

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `calendar_event_created` | Termin angelegt | `all_day`, `teams_meeting`, `attendees` (Anzahl), `has_location`, `has_body` |
| `calendar_event_responded` | Auf eine Einladung geantwortet | `reply` (`accept`, `tentative`, `decline`), `send_response`, `has_comment` |
| `calendar_event_deleted` | Termin oder ganze Serie gelöscht | `series` |

### E-Mail

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `mail_sent` | Mail gesendet, beantwortet oder weitergeleitet | `kind` (`new`, `reply`, `replyAll`, `forward`), `recipients` (Anzahl), `attachments` (Anzahl), `delay` (Sekunden zwischen Senden und Verschicken) |
| `mail_send_undone` | Senden in der Wartezeit rückgängig gemacht | `left` (Sekunden, die noch übrig waren) |
| `mail_send_now` | „Jetzt senden“ in der Wartezeit | |
| `mail_marked` | als gelesen oder ungelesen markiert | `read` |
| `mail_deleted` | Mail gelöscht (nach „Gelöschte Elemente“) | |
| `mail_archived` | Mail archiviert (nach „Archiv“) | |
| `mail_moved` | Mail in einen anderen Ordner verschoben (Ziehen, oder Archivieren im Archiv holt sie in den Posteingang) | `to` (Art des Zielordners: `inbox`, `archive`, `deleteditems`, `junkemail`, `sentitems`, `drafts` oder `other` für eigene Ordner) |
| `mail_flagged` | Kennzeichnung gesetzt oder entfernt | `flagged` |
| `mail_reacted` | Reaktion auf eine Mail gesetzt, geändert oder entfernt | `reaction` (`like`, `heart`, `celebrate`, `laugh`, `surprised`, `sad` oder `none`) |
| `mail_swiped` | Wischgeste in der Mailliste ausgelöst | `action` (`delete`, `archive`, `read`, `flag`), `side` (`left`, `right`) |
| `mail_menu_action` | Aktion aus dem Kontextmenü einer Zeile der Mailliste | `action` (`delete`, `archive`, `read`, `flag`) |
| `mail_dragged` | Zeile der Mailliste auf einen Ordner gezogen | `to` (wie bei `mail_moved`) |
| `mail_attachment_opened` | Anhang geöffnet oder gespeichert | `mode` (`open`, `download`, `saveAs`; ältere Versionen `save`) |
| `mail_attachments_saved` | „Alle herunterladen“ oder „Alle speichern unter …“ | `count`, `target` (`downloads`, `choose`) |
| `saved_file_shown` | gespeicherten Anhang oder gespeicherte Datei aus „Dateien“ im Dateimanager gezeigt | |

### Dateien (OneDrive und SharePoint)

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `files_listed` | Ort in der Ansicht „Dateien“ oder im Reiter „Dateien“ eines Kanals geöffnet, ohne „Mehr laden“ | `location` (`my`, `recent`, `shared`, `folder`, `channel`, `group`, `site`) |
| `files_searched` | Dateisuche, höchstens einmal pro Minute, ohne Suchbegriff | `location` (`search`) |
| `file_opened` | Datei als Kopie geöffnet oder gespeichert (nicht „Im Browser öffnen“) | `mode` (`open`, `download`, `saveAs`), `from` (`drive` aus der Ansicht „Dateien“, `message` aus einer Nachricht) |
| `file_previewed` | Vorschau einer Datei in der App geöffnet | `from` (`drive`, `message`) |
| `files_uploaded` | Dateien in einen Ordner hochgeladen | `count` |
| `files_folder_created` | neuer Ordner | |

### Anrufe und Besprechungen

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `call_start_clicked` | Anruf gestartet | `video`, `target` (`chat` oder `people`), `people` |
| `meeting_join_clicked` | Besprechung beigetreten | |
| `meeting_opened_in_browser` | Zoom- oder Webex-Link | |
| `call_connected` | Anruf verbunden | `origin` (`call`, `meeting`, `incoming`; ältere Versionen auch `web_view`), `seconds_to_connect`, `waited_in_lobby`, `camera_on`, `participants` |
| `call_ended` | Anruf beendet | `origin`, `duration_s`, `max_participants`, `shared_screen`, `camera_used` |
| `call_start_failed` | Start gescheitert | `origin`, `reason`: `trouter` (Anrufdienst nicht erreichbar), `service` (Dienst lehnt ab), `timeout`, `link` (Besprechungslink unlesbar), `target` (niemand zum Anrufen), `permission` (kein Mikrofon), `media` (Medienfenster antwortet nicht), `answer` (Annehmen gescheitert), `other`; ältere Versionen `web_app`; `seconds` |
| `call_start_cancelled` | Start abgebrochen | `origin`, `seconds` |
| `call_not_joined` | Vorschau oder Wartebereich verlassen, ohne beizutreten | `origin`, `last_phase`, `seconds` |
| `call_action` | Knopf im Anruf, auch `startTranscript`, `stopTranscript`, `consent`, `startNotes`, `stopNotes` | `action`, `reaction` |
| `call_notes_started` | Mitschrift auf dem Mac gestartet | `trigger` (`auto` bei „Jeden Anruf mitschreiben“, `manual`), `kind` (`call`, `group`, `meeting`) |
| `call_notes_opened`, `call_notes_deleted`, `call_notes_retried` | Mitschrift in der Anrufliste geöffnet, gelöscht oder noch einmal versucht | |
| `call_notes_processed` | Mitschrift nach dem Anruf fertig oder gescheitert | `status` (`done`, `failed`), `error` (Code wie `model-unavailable`, `locale-unsupported`, `timeout`, nie Text), `minutes` (Länge der Aufnahme), `lines` (Zeilen im Transkript), `summary` (Zusammenfassung da) |
| `transcript_start_failed` | Transkription ließ sich nicht starten | `reason`: `token` (kein Token für den Aufnahmedienst), `invite` (Bot nicht eingeladen), `host` (Befehlsadresse außerhalb von Microsoft), `command` (Bot lehnt den Befehl ab), `timeout` (Bot meldet nach 60 s keinen Start) |
| `incoming_call_received`, `incoming_call_missed` | eingehender Anruf | `video` |
| `incoming_call_answered` | angenommen oder abgelehnt | `mode` |
| `screen_share_source_picked` | Freigabe gewählt | `kind` (`screen`, `window`, `cancelled`) |
| `screen_share_failed` | Teilen gescheitert | `reason`: `permission` (keine Quellen, macOS-Berechtigung fehlt), `sources` (keine Quellen trotz Berechtigung), `disabled` (Anruf noch nicht verbunden), `source` (Electron lehnt die gewählte Quelle ab), `unknown` (Freigabe startet nicht); ältere Versionen `no_tray`, `no_request` |
| `screen_capture_settings_opened` | Systemeinstellungen für Bildschirmaufnahme aus der Quellenauswahl geöffnet | |
| `permission_requested` | Freigabe unter Einstellungen › Berechtigungen vorab angefragt | `kind` (`microphone`, `camera`, `screen`), `state` (Zustand danach: `granted`, `denied`, `not-determined`, `restricted`, `unsupported`) |
| `permission_settings_opened` | Systemeinstellungen für eine Freigabe aus Einstellungen › Berechtigungen geöffnet | `kind` |
| `call_device_changed` | Gerät im Anruf gewechselt | `kind`; ältere Versionen auch `call_background_changed`, `call_background_uploaded` |
| `call_participant_added` | Person im Personen-Bereich des Anrufs hinzugefügt | `ok`, `reason` bei Fehlschlag: `no_call` (Anruf nicht verbunden), `no_entry` (Anruf erlaubt kein Hinzufügen), `already_in_call`, `unknown`; ältere Versionen auch `no_result`, `ambiguous`, `busy`, `error` |
| `call_video_popped_out`, `call_compact_view`, `call_window_close_prompt` | Fenster des Anrufs | `on`, `choice`; ältere Versionen auch `call_opened_in_web_view` |
| `call_video_always_on_top` | ausgekoppeltes Video im Vordergrund gehalten | `on` |
| `call_chat_opened` | Chat aus dem Anruf geöffnet | |
| `call_sound_muted` | Ton des Anrufs stumm oder wieder an | `on` |
| `call_volume_changed` | Lautstärke des Anrufs geändert, höchstens einmal pro Minute | `volume` (0–100) |

### MCP-Server für Claude Code und Codex

Aufrufe über den Plenum-Server (MCP von überall) tragen in den `$mcp_`-Ereignissen zusätzlich `mcp_remote: true`. Sie gehen von dem Gerät aus, das geantwortet hat. Ob ein Gerät antwortet, zählt `setting_changed` mit `mcpRemoteAnswers`.

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `mcp_toggled` | Server ein- oder ausgeschaltet | `on` |
| `mcp_command_copied` | Befehl, Konfiguration oder Adresse kopiert | `client` (`claude`, `codex`, `json`, `toml`, für MCP von überall `remote_url` und `remote_claude`) |
| `mcp_token_reset` | neuer Schlüssel | |
| `mcp_remote_toggled` | MCP von überall ein- oder ausgeschaltet | `on` |
| `mcp_remote_rotated` | neue Adresse für MCP von überall | |
| `mcp_tool_called` | ein Agent ruft ein Werkzeug auf, je Werkzeug höchstens alle 10 Minuten | `tool` (nur der Name, nie Argumente oder Ergebnisse) |
| `$mcp_initialize` | ein Agent verbindet sich (Handshake) | wie bei `$mcp_tool_call`, ohne Werkzeug |
| `$mcp_tool_call` | jeder Werkzeugaufruf eines Agenten, für [MCP Analytics](https://posthog.com/docs/mcp-analytics) in PostHog | `$mcp_tool_name`, `$mcp_duration_ms`, `$mcp_is_error`, bei Fehlern `$mcp_error_type` (`api_4xx`, `api_5xx`, `validation` oder die Fehlerklasse) und `$mcp_error_status`; Client aus dem Handshake und den Kopfzeilen (`$mcp_client_name`, `$mcp_client_version`, `$mcp_protocol_version`, `$mcp_client_user_agent`, `$mcp_vendor_client`), `$mcp_server_name`, `$mcp_server_version`, `$mcp_source` |
| `$mcp_feedback` | ein Agent ruft `send_feedback` auf: eine Fähigkeit fehlt, ein Werkzeug macht Probleme oder etwas lief gut; für den Reiter „Missing capabilities“ in MCP Analytics | `$mcp_feedback_type` (`missing_capability`, `issue`, `praise`, `other`), `$mcp_feedback_summary`, `$mcp_feedback_details`, `$mcp_feedback_friction_points`, `$mcp_feedback_suggested_improvement`, `$mcp_feedback_tool`, `$mcp_feedback_sentiment`, `$mcp_feedback_task_completed`, `$mcp_intent` (summary und details), `$mcp_resource_name` (`send_feedback`); Client wie bei `$mcp_tool_call` |

`$mcp_initialize`, `$mcp_tool_call` und `$mcp_feedback` tragen als `$session_id` die Sitzung des Agenten statt der Sitzung der App: `ses_` und einen Hash der `Mcp-Session-Id`, die der Server beim Handshake vergibt. Ohne Session-ID ist jeder Aufruf eine eigene Sitzung. Nie dabei sind Argumente, Ergebnisse, Fehlermeldungen und die Absicht des Agenten: Plenum bietet kein `context`-Argument an, denn darin stünden Namen, Betreffzeilen oder Suchbegriffe. Die Abbildung steht in [src/main/mcp/analytics.ts](../src/main/mcp/analytics.ts).

`send_feedback` hat dieselben Felder wie `collectFeedback` im SDK `@posthog/mcp` und zählt nicht als Werkzeugaufruf. Die Texte schreibt der Agent für die Entwickler. Die Werkzeugbeschreibung verlangt, Personen und Dinge nur nach ihrer Rolle zu nennen, ohne Namen, Mailadressen, Betreffzeilen oder Inhalte. Vor dem Senden entfernt `sanitizeFreeText` aus `@posthog/core` Mailadressen, Telefon- und Kartennummern, IP-Adressen und Query-Strings. Plenum ersetzt dazu Werte unter Schlüsseln wie `password` oder `token`, lange Wörter aus Buchstaben und Ziffern (Schlüssel, Tokens, IDs) und Telefonnummern ohne Landesvorwahl. Danach ist jedes Feld auf 2048 Zeichen begrenzt. Die rohen Argumente gehen nie mit. Das Werkzeug gibt es nur am MCP-Server für externe Agenten, nicht beim Agenten in der App, und nur in Builds, die Nutzungsdaten senden können. Ist der Schalter unter Einstellungen › Datenschutz aus, sendet es nichts und sagt das dem Agenten. Den Rest des Texts bereinigt `scrubText` beim Senden wie jede Eigenschaft. Gekürzt wird nur an Leerzeichen, damit kein Treffer halbiert wird.

### Agent in der App

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `agent_opened`, `agent_closed` | Agent-Leiste auf- oder zugeklappt | |
| `agent_ask_about` | „Agent fragen“ an einer Mail, einem Chat oder Kanal | `kind` (`mail`, `chat`) |
| `agent_files_added` | Dateien für die nächste Frage eingefügt, hereingezogen oder ausgewählt | `count`; nie Namen oder Inhalt |
| `agent_message_sent` | Frage an den Agenten geschickt | `refs` (Anzahl der Bezüge), `files` (Anzahl der Dateien), `focus` (`mail`, `chat`, `none`), `new_chat`; nie der Text, nie Dateinamen oder Inhalt |
| `agent_tool_called` | der Agent ruft ein Werkzeug von Plenum auf, je Werkzeug höchstens alle 10 Minuten | `tool` (nur der Name) |
| `agent_link_opened` | Quellenlink in einer Antwort angeklickt | `kind` (`mail`, `chat`) |
| `agent_chat_done` | Chat als erledigt markiert oder wieder geöffnet | `done` |
| `agent_permission_mode_changed` | Rechte nur für einen Chat geändert | `mode` (`auto`, `bypass`, `ask`, `default` für wieder wie in den Einstellungen), `scope` (`chat`) |

Dazu misst PostHogs AI Observability jede Antwort des Agenten und jeden Titel ([src/main/agent/observability.ts](../src/main/agent/observability.ts), Paket `@posthog/ai`). Die Ereignisse stehen in PostHog unter AI Observability, nicht bei den übrigen Ereignissen, und hängen an derselben ID der Installation. Der Wrapper läuft immer im Privacy-Modus, und Plenum entfernt vor dem Senden zusätzlich alle Inhaltsfelder (`$ai_input`, `$ai_output_choices`, `$ai_input_state`, `$ai_output_state`, `$ai_tools`). Es gibt also nie Fragen, Antworten, Werkzeugeingaben oder Ergebnisse.

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `$ai_generation` | ein Modellaufruf von Claude Code | `$ai_model`, Tokens (Eingabe, Ausgabe, Cache, Denken), `$ai_latency`, `$ai_time_to_first_token`, `$ai_stop_reason`, `$ai_http_status`, bei Fehlern `$ai_error` (nur Art und Status, nie die Meldung) |
| `$ai_span` | ein Werkzeugaufruf | `$ai_span_name` (Name des Werkzeugs; Claude Codes eigene wie `Bash` und Plenums `mcp__plenum__*` mit Namen, die anderer MCP-Server nur als `mcp`), `$ai_latency`, `$ai_is_error` |
| `$ai_trace` | eine Antwort ist fertig | `$ai_latency`, `$ai_total_cost_usd` (wie Claude Code sie meldet, beim Abo nur ein Schätzwert), `$ai_is_error` |

Alle drei tragen `$ai_trace_name` und `agent_feature` (`chat` für Antworten, `title` für Titel), `$ai_session_id` (ID der Claude-Code-Sitzung, zufällig) und die App-Eigenschaften von oben. Der Schalter unter Einstellungen › Datenschutz gilt auch hier, auch für schon laufende Chats.

### Mitteilungen und Updates

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `notification_clicked` | Mitteilung angeklickt | `kind` (`chat`, `channel`, `activity`, `mail`, `event`) |
| `notification_join_clicked` | „Teilnehmen“ in einer Terminerinnerung | `kind` |
| `notification_failed` | macOS lehnt Mitteilungen ab | `error` |
| `notification_tested` | Testmitteilung | `ok`, `error` |
| `update_available`, `update_download_started`, `update_downloaded`, `update_install_started` | Ablauf eines Updates | `available_version` |
| `update_failed` | Update gescheitert | `step` (`check`, `download`, `install`), `error` |
| `update_check_clicked`, `update_download_clicked`, `update_install_clicked` | Knöpfe | |

### Ressourcen

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `resource_usage` | alle 10 Minuten, das erste Mal 12 Minuten nach dem Start | siehe unten |

Die Messung steht in [src/main/resource-monitor.ts](../src/main/resource-monitor.ts), die Zuordnung der Prozesse in [src/main/resource-usage.ts](../src/main/resource-usage.ts). Zu Beginn und am Ende jedes Fensters liest die App `app.getAppMetrics()`. CPU ist die Differenz der CPU-Sekunden je Prozess über das Fenster, in Prozent eines Kerns. RAM (`workingSetSize`) gilt am Ende des Fensters, in MB. Jeder Prozess zählt zu genau einer Rolle:

- Fenster eines Kontos: alle Prozesse der WebContents in der Session des Kontos samt den Prozessen ihrer Frames. Seit Dezember 2026 ist das nur das Anmeldefenster, davor die versteckte Teams-Web-App.
- `ui`: die eigenen Fenster der App (Hauptfenster, Anruf, eingehender Anruf, ausgekoppeltes Video)
- `browser`: Hauptprozess, `gpu`: GPU-Prozess, `utility`: Hilfsprozesse wie Netzwerk und Audio
- `other`: Renderer ohne bekanntes Fenster, etwa Worker in einem eigenen Prozess

Eigenschaften:

- `window_s`: Länge des Fensters in Sekunden
- `in_call`: im Fenster lief oder klingelte ein Anruf (alle 30 Sekunden geprüft). Für den Leerlauf auf `false` filtern.
- `user_active`: die Person hat den Rechner im Fenster bedient (weniger als 2 Minuten ohne Eingabe)
- `ui_visible`: ein eigenes Fenster war sichtbar
- `main_apps`, `guest_apps`: Hauptkonten und Gastmandanten mit offenem Fenster (bis Dezember 2026: laufende Web-Apps, heute meist 0)
- `apps_loading`: davon Konten, die am Ende des Fensters nicht verbunden waren (laden, Anmeldung nötig)
- `main_app_mb`, `main_app_cpu`, `main_app_procs`: Mittel je Konto mit Fenster, Hauptkonto, fehlt ohne
- `guest_app_mb`, `guest_app_cpu`, `guest_app_procs`: Mittel je Konto mit Fenster, Gastmandant, fehlt ohne
- `apps_mb`, `apps_cpu`: alle Fenster der Konten zusammen
- `browser_mb`, `browser_cpu`, `ui_mb`, `ui_cpu`, `gpu_mb`, `gpu_cpu`, `utility_mb`, `utility_cpu`, `other_mb`, `other_cpu`, `other_procs`: Summe je Rolle
- `total_mb`, `total_cpu`: die ganze App

Dieselben Werte schreibt die App als Zeile `Ressourcen …` in `logs/main.log` im Datenordner, auch in Builds ohne Projektschlüssel. Dort steht jedes Anmeldefenster einzeln. `PLENUM_RESOURCE_WINDOW_S` setzt die Länge des Fensters zum Testen (mindestens 10 Sekunden).

### Fehler

| Ereignis | Wann | Eigenschaften |
| --- | --- | --- |
| `$exception` | Fehler im Hauptprozess, in der Oberfläche, bei einer Aktion oder in einem MCP-Werkzeug | `error_source` (`main`, `renderer`, `ipc`, `mcp`), `handled`, `mechanism`, `route`, `method`, `tool` |
| `api_call_failed` | Aufruf aus der Oberfläche gescheitert, je Methode und Status höchstens alle 10 Minuten | `method`, `status`, `error_type`, `error` (Text einer HTTP-Antwort oder Code eines Netzwerkabbruchs wie `ERR_NETWORK_CHANGED`) |
| `ui_crashed` | Fenster der App abgestürzt | `reason`, `exit_code`, `route` |
| `child_process_crashed` | GPU- oder anderer Hilfsprozess abgestürzt | `type`, `reason`, `exit_code`, `service` |

Ein `$exception` steht für einen vermutlichen Fehler in der App. HTTP-Fehler der Dienste, Netzwerkabbrüche (offline, WLAN- oder VPN-Wechsel, Ruhezustand) und Meldungen, die für die Person gedacht sind (etwa „Die Datei ist größer als 250 MB“), zählen nur als `api_call_failed`. Bei einem MCP-Werkzeug zählen sie gar nicht.

Derselbe Fehler geht höchstens einmal pro Minute raus. Bei einem unbehandelten Fehler im Hauptprozess zeigt Electron wie bisher einen Fehlerdialog. Der Dialog hält die App an, der Bericht geht erst nach dem Schließen raus.

Bis Dezember 2026 gab es außerdem `web_app_fallback`, `web_app_load_failed`, `web_app_crashed` und `web_view_opened`. Seitdem lädt die App keine Teams-Web-App mehr.

## Einrichten

Für Maintainer. Das Skript [scripts/posthog-setup.mjs](../scripts/posthog-setup.mjs) richtet das PostHog-Projekt ein und lässt sich beliebig oft ausführen:

```sh
POSTHOG_PERSONAL_API_KEY=phx_… node scripts/posthog-setup.mjs
```

Den persönlichen API-Schlüssel legst du in PostHog unter Einstellungen › Persönliche API-Schlüssel an. Das Skript braucht Lese- und Schreibrechte für Projekte, Dashboards, Insights, Abfragen und Warnungen. Es

- nimmt das Projekt „Plenum“, sonst das leere „Default project“ einer neuen Organisation (und benennt es um), sonst legt es eins an (`POSTHOG_PROJECT_ID` wählt ein anderes),
- schaltet das Speichern von IP-Adressen, Sitzungsaufzeichnungen und Autocapture aus und zählt Tage in deutscher Zeit,
- filtert Dev-Builds (`app_channel = dev`, auch PR-Builds) als Testkonten aus allen Auswertungen, vorhandene Testkonten-Filter bleiben,
- legt die Dashboards „Plenum – Nutzung“, „Plenum – Probleme und Fehler“, „Plenum – Einstellungen und Funktionen“ und „Plenum – Ressourcen“ an,
- schickt dir eine Mail, wenn mehr als 20 Fehler pro Stunde auftreten (`POSTHOG_ALERT_THRESHOLD`),
- gibt Projektschlüssel und Host für den Build aus.

Danach die beiden Repository-Variablen setzen. Der nächste Release-Build sendet dann:

```sh
gh variable set POSTHOG_KEY --body phc_…
gh variable set POSTHOG_HOST --body https://eu.i.posthog.com
```

Lokal testen geht mit `POSTHOG_KEY=phc_… pnpm run dev`. Dev-Builds tragen den Kanal `dev` und erscheinen in den Dashboards nicht.

Neue Ereignisse kommen nach [src/main/usage-events.ts](../src/main/usage-events.ts) (Aktionen aus der Oberfläche), [src/main/usage.ts](../src/main/usage.ts) (Konten, Fehler) oder direkt als `analytics.track(…)` an die Stelle, an der etwas passiert. Jedes neue Ereignis gehört in die Tabellen oben. Eigenschaften enthalten nie Inhalte, Namen oder IDs.
