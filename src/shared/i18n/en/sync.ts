// Plenum Sync: Anmeldung am Plenum-Server mit dem Plenum-Konto und Abgleich (main/sync, Einstellungen › Plenum Sync)
export default {
  // main/sync/plenum-sync.ts
  'Kein Plenum-Server eingerichtet.': 'No Plenum server is set up.',
  'Bitte gib eine gültige Mailadresse ein.': 'Please enter a valid email address.',
  'Der Code hat sechs Ziffern.': 'The code has six digits.',
  'Die App kann die Anmeldung auf diesem Gerät nicht verschlüsselt speichern.': 'The app can’t store the sign-in encrypted on this device.',
  'Die Anmeldung beim Plenum-Konto ist abgelaufen. Melde dich neu an.': 'Your Plenum account sign-in has expired. Please sign in again.',
  'Der Code stimmt nicht.': 'That code is wrong.',
  'Der Code ist abgelaufen. Fordere einen neuen an.': 'The code has expired. Request a new one.',
  'Zu viele Versuche. Warte eine Minute und versuche es dann noch einmal.': 'Too many attempts. Wait a minute, then try again.',
  'Der Server kann gerade keine Mails senden.': 'The server can’t send emails right now.',
  'Der Plenum-Server ist nicht erreichbar.': 'Can’t reach the Plenum server.',
  'Der Plenum-Server hat die Anfrage abgelehnt ({reason}).': 'The Plenum server rejected the request ({reason}).',
  'Auf dem Server sind schon zu viele Konten gespeichert.': 'The server already stores too many accounts.',
  'Abgleich mit dem Plenum-Server fehlgeschlagen.': 'Syncing with the Plenum server failed.',
  'Diese Plenum-Version ist zu alt für den Server. Bitte aktualisiere die App.': 'This version of Plenum is too old for the server. Please update the app.',
  'Der Plenum-Server ist älter als diese App und braucht ein Update.': 'The Plenum server is older than this app and needs an update.',
  // main/icloud/account.ts
  'Gib auf diesem Gerät das app-spezifische Passwort ein.': 'Enter the app-specific password on this device.',

  // Einstellungen › Plenum Sync
  'Plenum Sync': 'Plenum Sync',
  Beta: 'Beta',
  'Optional. Mit einem Plenum-Konto sichert die App deine verbundenen Konten und Einstellungen auf dem Plenum-Server und bringt sie auf deine anderen Geräte.':
    'Optional. With a Plenum account, the app backs up your connected accounts and settings on the Plenum server and brings them to your other devices.',
  'Abgleich fehlgeschlagen': 'Sync failed',
  'Mit dem Server abgeglichen': 'Synced with the server',
  'Die iPhone-App und Claude von überall erreichen deine Konten über ein Gerät, auf dem Plenum läuft. Die Anmeldungen bei Microsoft bleiben dort.':
    'The iPhone app and Claude from anywhere reach your accounts through a device that runs Plenum. Your Microsoft sign-ins stay there.',
  'Welche Konten verbunden sind (Adresse, Mandant, Name) und die meisten Einstellungen, etwa Darstellung, E-Mail, Benachrichtigungen und Terminerinnerungen je Konto.':
    'Which accounts are connected (address, organization, name) and most settings, such as appearance, email, notifications and event reminders per account.',
  'Nur auf diesem Gerät': 'Only on this device',
  'Anmeldungen bei Microsoft, iCloud-Passwörter, Mails, Chats und Termine. Dazu Geräte für Anrufe, Signaturen, der Agent, Mitschriften und ob die App Nutzungsdaten sendet.':
    'Microsoft sign-ins, iCloud passwords, emails, chats and events. Also call devices, signatures, the agent, call notes and whether the app sends usage data.',
  'Auf einem weiteren Gerät erscheinen die Konten nach der Anmeldung von selbst. Bei Microsoft meldest du dich dort einmal an, für iCloud gibst du das app-spezifische Passwort ein.':
    'On another device, the accounts show up on their own after you sign in. Sign in to Microsoft there once, and enter the app-specific password for iCloud.',
  'Anmelden oder Konto anlegen': 'Sign in or create an account',
  'Du bekommst einen Code per Mail, ein Passwort gibt es nicht.': 'You get a code by email. There is no password.',
  Mailadresse: 'Email address',
  'Code senden': 'Send code',
  'Code eingeben': 'Enter code',
  'Neuer Code an {email} gesendet.': 'New code sent to {email}.',
  'Der Code ging an {email} und gilt zehn Minuten.': 'The code went to {email} and is valid for ten minutes.',
  'Code aus der Mail': 'Code from the email',
  'Keine Mail da? Sieh im Spam-Ordner nach.': 'No email? Check your spam folder.',
  'Neuen Code senden': 'Send new code',
  'Andere Adresse': 'Different address',
  'Vom Plenum-Konto abmelden? Konten und Einstellungen bleiben auf diesem Gerät, die App gleicht sie nur nicht mehr ab.':
    'Sign out of your Plenum account? Accounts and settings stay on this device, the app just stops syncing them.',
  Abmelden: 'Sign out',
  'Gleicht ab …': 'Syncing…',
  'Abgeglichen um {time} Uhr': 'Synced at {time}',
  Abgeglichen: 'Synced',
  'Offline. Die App gleicht ab, sobald der Server wieder erreichbar ist.': 'Offline. The app syncs as soon as the server is reachable again.',
  'Verbindet mit dem Server …': 'Connecting to the server…',

  // main/mcp/remote.ts und index.ts: MCP von überall
  'Noch nicht mit dem Plenum-Server verbunden.': 'Not connected to the Plenum server yet.',
  'Die Verbindung zum Plenum-Server ist abgebrochen. Versuch es noch einmal.': 'The connection to the Plenum server dropped. Try again.',
  'Die App kann die Adresse auf diesem Gerät nicht verschlüsselt speichern.': 'The app can’t store the address encrypted on this device.',

  // Willkommensbildschirm
  'Konten über Plenum Sync von einem anderen Gerät holen': 'Get accounts from another device with Plenum Sync',

  // iCloud-Konto vom Plenum-Konto
  'Passwort für iCloud': 'Password for iCloud',
  'Das Konto kommt aus deinem Plenum-Konto. Passwörter gleicht Plenum nicht ab, gib das app-spezifische Passwort deshalb auf diesem Gerät ein. Ein vorhandenes geht, du kannst auch ein neues anlegen.':
    'This account comes from your Plenum account. Plenum doesn’t sync passwords, so enter the app-specific password on this device. An existing one works, or you can create a new one.',
  'iCloud ({account}) braucht auf diesem Gerät noch das app-spezifische Passwort.': 'iCloud ({account}) still needs the app-specific password on this device.'
}
