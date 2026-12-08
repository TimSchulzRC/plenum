// Linux-AppImage. Ohne Electron-Abhängigkeiten, damit `pnpm test` die Logik direkt prüfen kann.

// Entpackt gestartet (--appimage-extract-and-run oder APPIMAGE_EXTRACT_AND_RUN, z. B. ohne FUSE):
// Die Laufzeit legt die App dann unter $TMPDIR/appimage_extracted_<Hash> ab, sonst ist APPDIR
// ein FUSE-Mount wie /tmp/.mount_Plenum…. Die neue Version nach einem Update startet genauso.
export function appImageExtracted(appDir: string | undefined): boolean {
  return /\/appimage_extracted_[^/]+\/?$/.test(appDir ?? '')
}
