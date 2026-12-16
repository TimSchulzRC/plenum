# Plenum für das iPhone

Kalender, Chats, Mail, Aktivität und Suche aus Plenum auf dem iPhone. Ein Microsoft-Konto meldet die App direkt an und lädt dann selbst, mit demselben Code wie die App auf dem Mac (`src/direct`, `src/main/teams-account.ts`). Alle anderen Konten beantwortet ein Mac, PC oder Server mit Plenum über den Plenum-Server (`src/shared/phone/api.ts`, `convex/phone.ts`). Läuft gerade keins dieser Geräte, zeigt die App den zuletzt geladenen Stand. Mehr dazu in [docs/mobile.md](../../docs/mobile.md).

Expo SDK 58 mit React Native 0.88, iOS 26 oder neuer. Die Oberfläche nutzt native Bausteine: Tabs und Kopfzeilen von UIKit mit Liquid Glass, Menüs und Vorschauen von iOS, SwiftUI für Datumsauswahl, Segmente und leere Zustände.

## Starten

Im Wurzelordner einmal `pnpm install`. Die App nimmt den Plenum-Server aus `.env.local` im Wurzelordner (das legt `npx convex dev` an), sonst aus `PLENUM_SERVER_URL` und `PLENUM_SERVER_SITE_URL`.

```sh
cd apps/mobile
pnpm prebuild          # erzeugt ios/ (nicht im Repo)
cd ios && pod install && cd ..
pnpm ios               # baut, installiert im Simulator und startet Metro
```

Danach reicht `pnpm start` für Metro, solange sich nichts Natives ändert. Nach neuen nativen Paketen oder Änderungen an `app.config.ts`: `pnpm prebuild --clean`.

Zum Anmelden braucht es ein Plenum-Konto auf dem Server. Damit Daten kommen, muss Plenum auf einem Gerät mit demselben Konto laufen, angemeldet unter Einstellungen › Plenum Sync, mit „Dieses Gerät beantwortet Aufrufe“ an (Standard). Mehr dazu in [docs/mobile.md](../../docs/mobile.md).

## Auf ein iPhone bringen

Der Build signiert mit dem eigenen Apple-Team:

```sh
PLENUM_IOS_TEAM=ABCDE12345 PLENUM_IOS_BUNDLE_ID=com.example.plenum pnpm prebuild --clean
```

Danach `ios/Plenum.xcworkspace` in Xcode öffnen und auf dem iPhone ausführen.

- **Personal Team (kostenlos):** kein Push. Mit `PLENUM_IOS_PUSH=0` fehlt das APNs-Entitlement, sonst lehnt Xcode die Signatur ab. Erinnerungen an Termine kommen trotzdem, sie sind lokal. Die App läuft sieben Tage, dann neu installieren.
- **Bezahltes Entwicklerkonto:** Push geht, wenn der Plenum-Server einen APNs-Schlüssel hat ([docs/mobile.md](../../docs/mobile.md#server-setup)). Sandbox oder Produktion liest die App zur Laufzeit aus dem Profil und meldet es beim Server. Für TestFlight `PLENUM_APNS_ENV=production`.

## Xcode 27

- `xcodebuild -runFirstLaunch` nicht aus Skripten aufrufen, es wartet auf eine Bestätigung. Xcode einmal von Hand öffnen.
- CocoaPods 1.17 aus Homebrew verwenden (`/opt/homebrew/bin` vorn im `PATH`), ältere Versionen kennen das Projektformat nicht.
- Für die Kommandozeile ohne Simulator-Ziel:
  ```sh
  xcodebuild -workspace ios/Plenum.xcworkspace -scheme Plenum -configuration Debug \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath ios/build build
  ```

## Links

`plenum://calendar`, `plenum://chats`, `plenum://chat/<konto>/<chat>`, `plenum://mail`, `plenum://mail/<konto>/<mail>`, `plenum://event/<konto>/<termin>`, `plenum://activity`, `plenum://calls`, `plenum://search`. Mitteilungen öffnen dieselben Ziele (`src/logic/routes.ts`).

## Aufbau

```
src/app/        Bildschirme (expo-router). (tabs)/ mit je einem Stapel pro Tab, Details in
                (calendar,chats,mail,activity,search)/ gehören allen Tabs. settings/, compose, jump und
                sign-in liegen darüber.
src/ui/         Bausteine: Listen im Stil der iOS-Einstellungen, Wischen, Blasen, Zeilen für Chats und Mails,
                Zeitleiste und Monat des Kalenders
src/lib/        React-Native-Seite: Anmeldung, Convex, Aufrufe mit SQLite-Zwischenspeicher (use-phone.ts),
                Push, Erinnerungen, Bilder
src/direct/     Direkt angemeldete Microsoft-Konten: Anmeldefenster und versteckte WebView (web-auth.tsx),
                Netzweg über fetch (engine.ts), Konten im Schlüsselbund (store.ts)
src/logic/      Reine Funktionen ohne React Native, getestet in test/mobile-*.test.ts im Wurzelordner
```

Die App liest `src/shared` (Typen, Übersetzungen, Aufruf-Schnittstelle) und die Convex-Typen aus `convex/_generated` direkt, Metro löst `@shared/*`, `@main/*` und `@convex/*` auf (`metro.config.cjs`). Aus `src/main` darf die App nur den portablen Kern laden, ohne Electron, Node oder `Buffer` (geprüft in `test/portable-core.test.ts`). Englische Texte stehen in `src/shared/i18n/en/mobile.ts`.

Prüfen: `pnpm typecheck` hier, `pnpm test` im Wurzelordner, `pnpm bundle` baut das JavaScript wie die CI (`.github/workflows/mobile.yml`).
