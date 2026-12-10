# Versionen und Releases

Die Pipeline steht in [.github/workflows/release.yml](../.github/workflows/release.yml). Sie baut auf `macos-latest` eine DMG und eine ZIP für Apple Silicon (arm64) und Intel (x64) und parallel auf `ubuntu-latest` eine AppImage und ein Debian-Paket für x64 und arm64. Alles zusammen hängt sie mit `SHA256SUMS.txt` an einen GitHub-Release. Scheitert einer der beiden Builds, erscheint kein Release, jeder Release hat also immer die Mac- und die Linux-Dateien.

## Kanäle

| Kanal   | Auslöser                                           | Versionsschema                          | Tag                                 | GitHub-Release       |
| ------- | -------------------------------------------------- | --------------------------------------- | ----------------------------------- | -------------------- |
| Nightly | automatisch alle 6 Stunden oder manuell            | `<basis>-nightly.<JJJJMMTT>.<Lauf-Nr.>` | `v0.1.0-nightly.20261118.7`         | Pre-Release          |
| Stable  | Tag-Push `v1.2.3` oder manuell mit Kanal „stable“  | `1.2.3`                                 | `v1.2.3`                            | Latest               |

Nightlies heißen „Plenum (nightly)“ und haben ein eigenes Icon, die Pipeline setzt dafür `build.productName` und `build.mac.icon` (`build/icon-nightly.icns`). Bundle-ID, Datenordner und der interne Name (`app.name`) bleiben dieselben wie bei Stable, ein Kanalwechsel per Update behält also Konten und Anmeldungen. Eine schon installierte App behält beim Update ihren Dateinamen in Programme und zeigt den neuen Namen in Menüleiste und Über-Fenster.

Ein automatischer Nightly entsteht 6 Stunden nach dem letzten, sofern `main` seitdem neue Commits hat. Das läuft über drei Auslöser von `release.yml`, die alle im Schritt „Version bestimmen“ dieselbe Regel prüfen: Der letzte Nightly ist mindestens 6 Stunden alt (5 Minuten Spielraum), und `main` hat seitdem neue Commits. Sonst endet der Lauf ohne Build.

- **Nightly-Takt.** Nach jedem veröffentlichten Nightly startet `release.yml` den Workflow [nightly-timer.yml](../.github/workflows/nightly-timer.yml). Sein Job hängt am Environment `nightly-delay` mit 360 Minuten Wartezeit (Settings → Environments). Bis die abgelaufen ist, belegt er keinen Runner. Danach löst er `release.yml` per `repository_dispatch` (`nightly-due`) aus. Ein neuer Takt, etwa nach einem manuellen Nightly, ersetzt den wartenden.
- **Push auf `main`.** Gab es in den 6 Stunden vor dem Takt keinen Commit, endet der Takt. Der nächste Push baut dann sofort und startet ihn neu. Kommt der Push früher, endet sein Lauf nach ein paar Sekunden, weil der Takt schon wartet.
- **Zeitplan.** Stündlich zu Minute 23, nur als Netz, falls der Takt abreißt, etwa nach einem fehlgeschlagenen Build. Als einziger Auslöser taugt er nicht: GitHub startete vom früheren 30-Minuten-Zeitplan oft nur zwei bis vier Läufe am Tag.

Fehlt das Environment `nightly-delay`, legt GitHub es beim ersten Lauf ohne Wartezeit an. Der Takt läuft dann sofort durch, `release.yml` findet einen zu jungen Nightly, und die Nightlies hängen nur noch an Pushes und Zeitplan. Wiederherstellen:

```sh
echo '{"wait_timer":360,"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' \
  | gh api -X PUT repos/TimSchulzRC/plenum/environments/nightly-delay --input -
gh api -X POST repos/TimSchulzRC/plenum/environments/nightly-delay/deployment-branch-policies -f name=main -f type=branch
```

Ein manuell gestarteter Nightly baut immer sofort und startet den Takt neu.

Die Basis eines Nightlys ist die Version aus `package.json`. Gibt es diese Version schon als Stable-Tag, nimmt die Pipeline die nächste Patch-Version. Nach `v0.1.0` heißen Nightlies also automatisch `0.1.1-nightly.…` und sortieren damit nach dem Stable-Release.

Die Pipeline schreibt die Version nur im Build in `package.json`. Im Repo bleibt die Version stehen, bis du sie selbst änderst.

## Nightly von Hand starten

Unter Actions → Release → „Run workflow“ den Kanal „nightly“ wählen. Oder im Terminal:

```sh
gh workflow run release.yml -f channel=nightly
```

## Stable-Release anlegen

1. Version in `package.json` setzen, z. B. `0.2.0`, committen und nach `main` pushen.
2. Release auslösen, entweder per Tag:

   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   ```

   oder per Workflow, der den Tag selbst anlegt:

   ```sh
   gh workflow run release.yml -f channel=stable -f version=0.2.0
   ```

3. Die Release-Notes enthalten die Commits seit dem letzten Stable-Release. Wer mehr erklären will, bearbeitet den Release danach auf GitHub.

Für Minor- und Major-Sprünge erhöhst du die Version in `package.json` schon vorher. Die Nightlies heißen dann z. B. `0.3.0-nightly.…`.

## PR-Builds

Zu jedem Pull Request baut [.github/workflows/pr-build.yml](../.github/workflows/pr-build.yml) die App für Apple Silicon und als AppImage für Linux (x64) und schreibt einen Kommentar mit beiden Download-Links in den Pull Request. Vor dem Hochladen startet `scripts/linux-smoke.sh` die AppImage unter Xvfb und wartet auf das Hauptfenster. Jeder neue Push ersetzt Build und Link im selben Kommentar. Die ZIP liegt 14 Tage als Artefakt am Workflow-Lauf, der Link braucht eine Anmeldung bei GitHub.

Ein PR-Build ist die Dev-Ausgabe, kein Release:

- Er heißt „Plenum (dev)“, hat das Dev-Icon und die Bundle-ID `io.github.timschulzrc.teamseverywhere.dev` wie `pnpm run dev`. Stable und Nightly bleiben daneben installiert, macOS fragt Mitteilungen getrennt ab.
- Die Version endet auf `-dev.pr<Nummer>.<Lauf-Nr.>`, z. B. `0.1.0-dev.pr31.4`. Daran erkennt die gepackte App, dass sie Dev ist (`src/main/variant.ts`).
- Er nutzt den Datenordner `~/Library/Application Support/Plenum (dev)`, denselben wie `pnpm run dev`. Konten und Anmeldungen bleiben über neue PR-Builds hinweg erhalten. Dev-Build und `pnpm run dev` können deshalb nicht gleichzeitig laufen.
- Er sucht keine Updates. Einen neueren Stand gibt es nur über den nächsten Build im Pull Request.

Installieren: ZIP laden, entpacken, „Plenum (dev)“ in den Ordner Programme ziehen und die Quarantäne entfernen:

```sh
xattr -dr com.apple.quarantine "/Applications/Plenum (dev).app"
```

Pull Requests aus Forks und von Dependabot bekommen den Build als Artefakt am Workflow-Lauf, aber keinen Kommentar, weil ihr Token keine Schreibrechte hat.

GitHub hat oft zu wenige Mac-Runner mit Apple Silicon. Der Mac-Job wartet dann bis zu 15 Minuten auf einen Runner und bricht ohne einen einzigen Schritt ab („The job was not acquired by Runner of type hosted even after multiple attempts“). [.github/workflows/retry-pr-build.yml](../.github/workflows/retry-pr-build.yml) erkennt das an der Annotation des Jobs und startet die fehlgeschlagenen Jobs bis zu dreimal neu. Einen echten Build-Fehler wiederholt er nicht, und auch keinen Lauf, den ein neuerer Push schon ersetzt hat. Der Workflow greift erst, wenn er auf main liegt, weil GitHub `workflow_run` nur von dort startet.

## Linux

Der Job „Linux-Build“ baut mit `pnpm run dist:linux:release` vier Dateien:

| Datei | Inhalt |
| ----- | ------ |
| `Plenum-<Version>-linux-x86_64.AppImage`, `…-linux-arm64.AppImage` | läuft auf jeder Distribution, aktualisiert sich selbst |
| `Plenum-<Version>-linux-amd64.deb`, `…-linux-arm64.deb` | für Debian und Ubuntu, installiert nach `/opt/Plenum`, ohne Selbst-Update |

Die Paket-Icons erzeugt electron-builder aus `mac.icon`, Nightlies bekommen also auch unter Linux das Nightly-Icon. Fenster, Tray und Über-Fenster nehmen `resources/icon.png` (`linux.extraResources`), die Pipeline setzt dafür `build/icon-nightly.png` bzw. `build/icon-dev.png` ein.

Die AppImage nutzt die neue Laufzeit von AppImage (`toolsets.appimage` in `package.json`). Sie braucht kein `libfuse2` mehr, nur `fusermount` aus `fuse3`. Das Startskript der AppImage prüft, ob das System Benutzer-Namespaces erlaubt, und startet Electron sonst mit `--no-sandbox`. Ubuntu ab 24.04 sperrt sie per AppArmor. Das Debian-Paket bringt dafür ein AppArmor-Profil mit. Nach dem Build startet `scripts/linux-smoke.sh` die x64-AppImage auf `ubuntu-latest`, der Release bricht ab, wenn das Hauptfenster nicht lädt.

Der Updater (`src/main/updater.ts`) aktualisiert nur die AppImage. Er erkennt sie an der Variable `APPIMAGE`, lädt `Plenum-<Version>-linux-<Architektur>.AppImage` aus dem Release, gleicht sie mit `SHA256SUMS.txt` ab und ersetzt nach dem Beenden die laufende Datei. Eine Signatur gibt es unter Linux nicht, die Prüfsumme kommt per HTTPS aus demselben Release. Das Debian-Paket zeigt unter Einstellungen → Updates einen Hinweis auf GitHub.

Mac-Funktionen ohne Gegenstück fehlen unter Linux: Signaturen mit Apple Intelligence (`native/mail-signatures.swift`), die Freigaben von macOS unter Einstellungen → Berechtigungen und die Knöpfe zu den Systemeinstellungen.

## Signierung

Nightly- und Stable-Builds sind mit dem eigenen Zertifikat „Plenum Code Signing“ signiert und nicht notarisiert. Apple kennt das Zertifikat nicht, macOS blockiert die Builds deshalb nach dem Download, Nutzer entfernen die Quarantäne mit `xattr` (siehe README).

Das Zertifikat sorgt dafür, dass macOS die Freigaben für Mikrofon, Kamera und Bildschirmaufnahme nach einem Update behält. macOS speichert jede Freigabe zusammen mit der Designated Requirement der Signatur. Bei einer Ad-hoc-Signatur ist das nur der Hash des Codes (`cdhash H"…"`), jeder Build hat einen neuen, und nach jedem Update fragt macOS neu. Mit dem Zertifikat lautet sie `identifier "io.github.timschulzrc.teamseverywhere" and certificate root = H"…"` und bleibt gleich. Prüfen: `codesign -d -r- "/Applications/Plenum.app"`.

So läuft das Signieren im Release-Workflow:

- Die Secrets `MAC_CERT_P12` (PKCS#12 mit Zertifikat und Schlüssel, Base64) und `MAC_CERT_PASSWORD` enthalten das Zertifikat. Fehlen sie im Haupt-Repo, bricht der Release ab. In Forks baut er ad hoc.
- `scripts/mac-keychain.sh` legt einen eigenen Schlüsselbund an, nimmt ihn in die Suchliste auf (sonst findet `codesign` die Identität nicht) und schreibt `MAC_SIGN_IDENTITY` und `MAC_SIGN_KEYCHAIN` in die Umgebung.
- `scripts/mac-sign.cjs` ist die Signierfunktion von electron-builder (`mac.sign`). Mit `MAC_SIGN_IDENTITY` signiert sie mit dem Zertifikat, ohne ad hoc. electron-builder selbst nimmt nur Zertifikate an, denen der Mac vertraut, deshalb ruft sie `@electron/osx-sign` direkt auf. Die dylibs im Electron Framework und `ShipIt` in Squirrel lässt sie aus. Die Frameworks versiegeln diese Dateien samt Signatur, und eine Signatur mit Zertifikat enthält die Signierzeit. Die Frameworks hätten sonst bei jedem Build einen neuen cdhash, und das Patch-ZIP passte nie.
- Der Schritt „Signatur prüfen“ bricht ab, wenn eine App nicht mit dem Zertifikat signiert ist.

Lokale Builds (`pnpm run dist`) und PR-Builds bleiben ad hoc signiert.

Die Freigaben der bisherigen Ad-hoc-Builds hängen am alten Hash. Nach dem ersten Update auf eine Version mit Zertifikat vergeben Nutzer sie deshalb noch einmal, danach bleiben sie erhalten. Das erste Update lädt außerdem die volle ZIP, weil die ad hoc signierten Frameworks der installierten App nicht zur neuen Signatur passen.

Das Zertifikat gilt bis 2046. Der private Schlüssel darf nicht weitergegeben werden: Wer ihn hat, kann Apps bauen, denen macOS die Freigaben von Plenum gibt. Geht er verloren, braucht es ein neues Zertifikat, und alle Nutzer vergeben die Freigaben nach dem nächsten Update einmal neu. Ein neues Zertifikat erzeugen:

```sh
cat > cert.cnf <<'CNF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = Plenum Code Signing
[ext]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
CNF
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 7300 -config cert.cnf
openssl rand -hex 24 > password.txt
openssl pkcs12 -export -legacy -inkey key.pem -in cert.pem -name "Plenum Code Signing" -passout file:password.txt -out cert.p12
base64 -w0 cert.p12 | gh secret set MAC_CERT_P12
gh secret set MAC_CERT_PASSWORD < password.txt
```

Für eine Signierung, die Gatekeeper ohne `xattr` akzeptiert, braucht es ein Apple-Developer-Konto. Dann kommen das Developer-ID-Zertifikat (`CSC_LINK`, `CSC_KEY_PASSWORD`) und die Notarisierungsdaten (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) als Secrets ins Repo, und `mac.identity` und `mac.sign` in `package.json` fallen weg. Nach dem Wechsel vergeben Nutzer die Freigaben einmal neu.

`electron-updater` setzt auf macOS eine Apple-Signatur voraus und fällt deshalb aus. Die App hat einen eigenen Updater (`src/main/updater.ts`). Er liest die Releases über die GitHub-API, lädt die ZIP für die eigene Architektur, gleicht sie mit `SHA256SUMS.txt` ab und prüft Bundle-ID und Signatur des neuen Bundles. Nach dem Beenden der App ersetzt ein Shell-Skript das Bundle und startet die neue Version. Jeder Release braucht deshalb je Architektur eine ZIP mit genau dem Namen `Plenum-<Version>-mac-<Architektur>.zip` und eine `SHA256SUMS.txt` mit einem Eintrag für jede ZIP. Fehlt die ZIP für eine Architektur, sehen Apps auf dieser Architektur das Update nicht. Fehlt `SHA256SUMS.txt` oder der Eintrag darin, schlägt der Download fehl.

Zusätzlich gibt es je Architektur ein Patch-ZIP `Plenum-<Version>-mac-<Architektur>-patch.zip`. Es enthält die App ohne `Contents/Frameworks/*.framework` und ist nur wenige MB groß (`scripts/patch-zip.sh`, im Release-Workflow nach dem Build). Der Updater lädt zuerst das Patch-ZIP und kopiert die Frameworks aus der installierten App dazu. Danach vergleicht er den cdhash jedes Frameworks mit dem, den die Signatur des neuen Bundles in `Contents/_CodeSignature/CodeResources` festhält (`src/main/update/frameworks.ts`), und prüft das ganze Bundle mit `codesign`. Der Vergleich ist nötig, weil `codesign` verschachtelten Code bei einer Signatur mit Zertifikat nur gegen Bundle-ID und Zertifikat prüft. Ein Framework einer älteren Electron-Version würde sonst durchgehen. Solange die Electron-Version gleich bleibt, passen die Hashes. Nach einem Electron-Upgrade scheitert der Vergleich, dann lädt der Updater die volle ZIP. Fehlt das Patch-ZIP oder sein Eintrag in `SHA256SUMS.txt`, nimmt er ebenfalls die volle ZIP.

Nach dem Tausch setzt das Skript ein neues Änderungsdatum und registriert das Bundle neu (`lsregister -f`), damit Finder und Dock ein geändertes Icon zeigen. Notification Center lädt das Icon für Mitteilungen erst nach einem Neustart des Prozesses neu. Deshalb merkt sich die App die SHA256-Summe von `Contents/Resources/icon.icns` in `notification-icon.txt` im Datenordner. Weicht sie beim Start ab, beendet die App einmal `NotificationCenter`, launchd startet ihn sofort neu (`src/main/notification-icon.ts`).

## Übergang von Teams Everywhere

Bis November 2026 hieß die App „Teams Everywhere“. Installationen aus dieser Zeit kommen ohne Neuinstallation auf Plenum:

- Die Bundle-ID bleibt `io.github.timschulzrc.teamseverywhere`. Der alte Updater nimmt nur Bundles mit seiner eigenen ID an, und macOS knüpft die Mitteilungsrechte daran.
- Der alte Updater sucht nach `Teams-Everywhere-<Version>-mac-<Architektur>.zip` und dem Patch-ZIP dazu. Der Release-Workflow lädt deshalb jede ZIP zusätzlich unter dem alten Namen hoch (Schritt „ZIPs unter altem Namen“). Der Schritt kann weg, sobald keine Installation mehr Teams Everywhere ist.
- Der alte Updater legt Plenum unter den alten Pfad, etwa `/Applications/Teams Everywhere.app`. Beim ersten Start beendet sich Plenum, ein Skript benennt das Bundle in `Plenum.app` bzw. `Plenum (nightly).app` um und startet es neu (`renamedBundlePath` in `src/main/legacy-data.ts`, `renameBundleAfterQuit` in `src/main/updater.ts`). Liegt unter dem neuen Namen schon eine App oder fehlen die Schreibrechte, bleibt der alte Name. Das Protokoll steht in `logs/update.log`.
- Der Datenordner zieht von `Teams Everywhere` nach `Plenum` um, Dev von `Teams Everywhere (dev)` nach `Plenum (dev)`. Läuft die alte App noch, bittet Plenum darum, sie zu beenden.
- Der MCP-Server heißt jetzt `plenum` (Dev: `plenum-dev`). Alte Einträge `teams-everywhere` funktionieren weiter, weil Port und Schlüssel gleich bleiben. Wer sie loswerden will, entfernt sie mit `claude mcp remove --scope user teams-everywhere` bzw. `codex mcp remove teams-everywhere` und führt den Befehl aus den Einstellungen aus.

Das Repo hieß bis zur Umbenennung `TimSchulzRC/teams-everywhere`. GitHub leitet die alten Adressen weiter, auch API-Aufrufe und Downloads. Alte Installationen fragen genau diese Adresse ab und finden Updates nur über die Weiterleitung. Deshalb unter diesem Konto nie wieder ein Repo `teams-everywhere` anlegen, sonst endet die Weiterleitung.
