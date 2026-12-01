// Signierfunktion für electron-builder (build.mac.sign in package.json).
// Ist MAC_SIGN_IDENTITY gesetzt (SHA-1 des Zertifikats „Plenum Code Signing“, siehe
// scripts/mac-keychain.sh), signiert sie mit diesem Zertifikat, sonst ad hoc wie bisher.
// Mit dem Zertifikat bleibt die Designated Requirement der App über Builds hinweg gleich,
// und macOS behält Freigaben für Mikrofon, Kamera und Bildschirmaufnahme nach Updates.
// electron-builder selbst nimmt nur Zertifikate an, denen der Mac vertraut. Deshalb ruft
// diese Funktion @electron/osx-sign direkt auf. Details: docs/releasing.md
const { createRequire } = require('node:module')

const fromBuilder = createRequire(require.resolve('electron-builder'))
const { signAsync } = createRequire(fromBuilder.resolve('app-builder-lib'))('@electron/osx-sign')

module.exports = async function sign(opts) {
  const identity = process.env.MAC_SIGN_IDENTITY
  if (!identity) return signAsync(opts)
  const forFile = opts.optionsForFile
  const ignore = opts.ignore
  return signAsync({
    ...opts,
    identity,
    identityValidation: false,
    keychain: process.env.MAC_SIGN_KEYCHAIN || opts.keychain,
    // Die dylibs im Electron Framework und ShipIt in Squirrel versiegeln die Frameworks wie
    // Dateien, samt Signatur. Eine Signatur mit Zertifikat enthält die Signierzeit, die Frameworks
    // bekämen so bei jedem Build einen neuen cdhash, und der Updater könnte die Frameworks der
    // installierten App nie übernehmen (src/main/update/frameworks.ts). Diese Dateien behalten
    // ihre Signatur aus Electron. osx-sign folgt den Symlinks, ShipIt kommt auch ohne Versions/A.
    ignore: (file) =>
      /\/Electron Framework\.framework\/.*\.dylib$|\/Squirrel\.framework\/(.*\/)?Resources\/ShipIt$/.test(file) ||
      (typeof ignore === 'function' ? ignore(file) : false),
    // Ein Zeitstempel von Apple hilft einem eigenen Zertifikat nicht und kostet je Datei eine Anfrage.
    optionsForFile: (file) => ({ ...(forFile ? forFile(file) : {}), timestamp: 'none' }),
  })
}
