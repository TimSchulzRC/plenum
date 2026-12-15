import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fullSizeImage, proxyUrl } from '../src/renderer/src/lib/media.ts'

const AMS = 'https://eu-api.asm.skype.com/v1/objects/0-weu-d1-abc/views/imgo'
const FULL = 'https://eu-api.asm.skype.com/v1/objects/0-weu-d1-abc/views/imgpsh_fullsize_anim'

test('Großansicht lädt statt der Chat-Vorschau das Original aus AMS', () => {
  assert.equal(fullSizeImage(AMS), FULL)
  assert.equal(
    fullSizeImage('https://as-prod.asyncgw.teams.microsoft.com/v1/objects/0-neu-d10-x/views/imgo'),
    'https://as-prod.asyncgw.teams.microsoft.com/v1/objects/0-neu-d10-x/views/imgpsh_fullsize_anim'
  )
})

test('Auch hinter dem Proxy des Hauptprozesses', () => {
  const full = new URL(fullSizeImage(proxyUrl('acc1', AMS)))
  assert.equal(full.protocol, 'tmimg:')
  assert.equal(full.host, 'proxy')
  assert.equal(full.pathname, '/acc1/x')
  assert.equal(full.searchParams.get('u'), FULL)
})

test('Andere Bilder bleiben unverändert', () => {
  for (const src of [
    FULL,
    'https://media.giphy.com/media/abc/giphy.gif',
    'https://evil.example/v1/objects/x/views/imgo',
    proxyUrl('acc1', 'https://graph.microsoft.com/v1.0/x/hostedContents/y/$value'),
    'data:image/png;base64,AAAA',
    'tmimg://avatar/acc1/8%3Aorgid%3Ax?name=A'
  ]) {
    assert.equal(fullSizeImage(src), src)
  }
})
