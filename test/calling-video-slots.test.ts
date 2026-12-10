import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignVideoSlots } from '../src/shared/calling/video-slots.ts'

interface Cam {
  name: string
  msi: number
}
const julia: Cam = { name: 'Julia', msi: 101 }
const qi: Cam = { name: 'Qi', msi: 102 }
const anna: Cam = { name: 'Anna', msi: 103 }
const ben: Cam = { name: 'Ben', msi: 104 }
const slots = ['1', '2', '3']
const names = (m: Map<string, Cam>) => Object.fromEntries([...m].map(([mid, c]) => [mid, c.name]))
const assign = (current: [string, number][], ranked: Cam[]) => names(assignVideoSlots(slots, new Map(current), ranked, (c) => c.msi))

test('Erste Zuordnung: Kameras der Reihe nach auf die m-Zeilen', () => {
  assert.deepEqual(assign([], [julia, qi]), { 1: 'Julia', 2: 'Qi' })
})

test('Wer spricht, wechselt nicht die m-Zeile, solange alle Platz haben', () => {
  // Qi spricht und steht vorne, Julia und Qi behalten trotzdem ihre m-Zeilen
  assert.deepEqual(
    assign(
      [
        ['1', julia.msi],
        ['2', qi.msi]
      ],
      [qi, julia]
    ),
    { 1: 'Julia', 2: 'Qi' }
  )
})

test('Kamera aus: ihre m-Zeile wird frei, die anderen bleiben', () => {
  assert.deepEqual(
    assign(
      [
        ['1', anna.msi],
        ['2', julia.msi],
        ['3', qi.msi]
      ],
      [qi, julia]
    ),
    { 2: 'Julia', 3: 'Qi' }
  )
})

test('Zu viele Kameras: wer zuletzt gesprochen hat, verdrängt die Kamera, die herausfällt', () => {
  // Ben spricht, Anna hat am längsten nicht gesprochen und fällt heraus. Ben bekommt Annas m-Zeile.
  assert.deepEqual(
    assign(
      [
        ['1', julia.msi],
        ['2', anna.msi],
        ['3', qi.msi]
      ],
      [ben, qi, julia, anna]
    ),
    { 1: 'Julia', 2: 'Ben', 3: 'Qi' }
  )
})

test('Abbestellte m-Zeilen (-1) gelten als frei', () => {
  assert.deepEqual(
    assign(
      [
        ['1', -1],
        ['2', qi.msi]
      ],
      [julia, qi]
    ),
    { 1: 'Julia', 2: 'Qi' }
  )
})
