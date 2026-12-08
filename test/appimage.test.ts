import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appImageExtracted } from '../src/main/update/appimage.ts'

test('Entpackt gestartete AppImage erkennt sich an APPDIR', () => {
  // So setzt die Laufzeit APPDIR mit --appimage-extract-and-run
  assert.equal(appImageExtracted('/home/a/tmp/appimage_extracted_375e536d63b23a7fd906a08a9df65709'), true)
  assert.equal(appImageExtracted('/tmp/appimage_extracted_375e536d63b23a7fd906a08a9df65709/'), true)
  // Über FUSE eingehängt, Debian-Paket oder gar nicht gesetzt
  assert.equal(appImageExtracted('/tmp/.mount_PlenumAbC123'), false)
  assert.equal(appImageExtracted(undefined), false)
  assert.equal(appImageExtracted(''), false)
})
