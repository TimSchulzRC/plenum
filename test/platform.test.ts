import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSettingsShortcut, modKey, shortcutLabel } from '../src/shared/platform.ts'

const key = (k: string, mods: Partial<{ meta: boolean; control: boolean; alt: boolean; shift: boolean }> = {}) => ({
  type: 'keyDown',
  key: k,
  meta: false,
  control: false,
  alt: false,
  shift: false,
  ...mods
})

test('Befehlstaste auf dem Mac, Strg unter Linux und Windows', () => {
  assert.equal(modKey({ metaKey: true, ctrlKey: false }, 'darwin'), true)
  assert.equal(modKey({ metaKey: false, ctrlKey: true }, 'darwin'), false)
  assert.equal(modKey({ metaKey: false, ctrlKey: true }, 'linux'), true)
  // Die Super-Taste zählt unter Linux nicht
  assert.equal(modKey({ metaKey: true, ctrlKey: false }, 'linux'), false)
  assert.equal(modKey({ metaKey: false, ctrlKey: true }, 'win32'), true)
})

test('Kürzel zum Anzeigen', () => {
  assert.equal(shortcutLabel('E', 'darwin'), '⌘E')
  assert.equal(shortcutLabel('1', 'darwin'), '⌘ 1')
  assert.equal(shortcutLabel(',', 'darwin'), '⌘ ,')
  assert.equal(shortcutLabel('Enter', 'darwin'), '⌘ Enter')
  assert.equal(shortcutLabel('E', 'linux'), 'Ctrl+E')
  assert.equal(shortcutLabel('E', 'linux', 'Strg'), 'Strg+E')
})

test('Einstellungen mit ⌘ , auf dem Mac und Strg+, unter Linux', () => {
  assert.equal(isSettingsShortcut(key(',', { meta: true }), 'darwin'), true)
  assert.equal(isSettingsShortcut(key(',', { control: true }), 'darwin'), false)
  assert.equal(isSettingsShortcut(key(',', { control: true }), 'linux'), true)
  assert.equal(isSettingsShortcut(key(',', { meta: true }), 'linux'), false)
  assert.equal(isSettingsShortcut(key(',', { control: true, shift: true }), 'linux'), false)
  assert.equal(isSettingsShortcut({ ...key(',', { control: true }), type: 'keyUp' }, 'linux'), false)
  assert.equal(isSettingsShortcut(key('.', { control: true }), 'linux'), false)
})
