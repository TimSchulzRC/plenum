// Signierfunktion für electron-builder (build.mac.sign in package.json).
// Mit MAC_SIGN_IDENTITY (SHA-1 des Zertifikats „Plenum Code Signing“, siehe
// scripts/mac-keychain.sh) signiert sie mit diesem Zertifikat, sonst ad hoc. Das Zertifikat hält
// die Designated Requirement über Builds gleich, so behält macOS Freigaben für Mikrofon, Kamera
// und Bildschirmaufnahme nach Updates. electron-builder nimmt nur Zertifikate an, denen der Mac
// vertraut, deshalb direkt @electron/osx-sign. Details: docs/releasing.md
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
    // Die Frameworks versiegeln diese dylibs und ShipIt samt Signatur. Neu signiert (mit
    // Signierzeit) bekämen sie bei jedem Build einen neuen cdhash, und der Updater könnte die
    // Frameworks der installierten App nie übernehmen (src/main/update/frameworks.ts). Daher
    // behalten sie die Signatur aus Electron. osx-sign folgt Symlinks, ShipIt kommt auch ohne Versions/A.
    ignore: (file) =>
      /\/Electron Framework\.framework\/.*\.dylib$|\/Squirrel\.framework\/(.*\/)?Resources\/ShipIt$/.test(file) ||
      (typeof ignore === 'function' ? ignore(file) : false),
    // Ein Zeitstempel von Apple hilft einem eigenen Zertifikat nicht und kostet je Datei eine Anfrage.
    optionsForFile: (file) => ({ ...(forFile ? forFile(file) : {}), timestamp: 'none' }),
  })
}
