import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchThreadFiles } from '../src/renderer/src/lib/thread-files.ts'
import type { MailThreadFiles } from '../src/shared/types.ts'

const at = (s: string) => new Date(s).getTime()
const file = (name: string) => ({ id: name, name, size: 1000, isInline: false })
const mail = (id: string, from: { name?: string; address: string }, sent: string): MailThreadFiles => ({ id, from, sent: at(sent), attachments: [file(`${id}.pdf`)] })

const kim = { name: 'Kim Fabrik', address: 'kim@example.com' }
const max = { name: 'Max Muster', address: 'max@example.com' }

test('zitierte Nachricht bekommt die Anhänge der Mail mit gleichem Absender und gleicher Minute', () => {
  const mails = [mail('a', kim, '2026-11-24T11:03:41'), mail('b', max, '2026-11-24T12:10:05')]
  const out = matchThreadFiles(
    [undefined, { sender: { name: 'Max Muster', address: 'max@example.com' }, at: at('2026-11-24T12:10') }, { sender: { name: 'Kim Fabrik' }, at: at('2026-11-24T11:03') }],
    mails
  )
  assert.deepEqual(
    out.map((m) => m?.id),
    [undefined, 'b', 'a']
  )
})

test('Name in anderer Reihenfolge oder als Adresse zählt als derselbe Absender', () => {
  const mails = [mail('a', kim, '2026-11-24T11:03:00')]
  assert.equal(matchThreadFiles([{ sender: { name: 'Fabrik, Kim' }, at: at('2026-11-24T11:03') }], mails)[0]?.id, 'a')
  assert.equal(matchThreadFiles([{ sender: { name: 'kim@example.com' }, at: at('2026-11-24T11:03') }], mails)[0]?.id, 'a')
  // Nur der Vorname reicht nicht
  assert.equal(matchThreadFiles([{ sender: { name: 'Kim' }, at: at('2026-11-24T11:03') }], mails)[0], undefined)
})

test('Kopf in der Ortszeit eines anderen Landes: um ganze Zeitzonen versetzt passt', () => {
  const mails = [mail('a', kim, '2026-11-24T11:03:20')]
  assert.equal(matchThreadFiles([{ sender: kim, at: at('2026-11-24T05:03') }], mails)[0]?.id, 'a')
  assert.equal(matchThreadFiles([{ sender: kim, at: at('2026-11-24T16:33') }], mails)[0]?.id, 'a')
  // Sieben Minuten daneben ist eine andere Nachricht
  assert.equal(matchThreadFiles([{ sender: kim, at: at('2026-11-24T11:10') }], mails)[0], undefined)
})

test('anderer Absender, fehlendes Datum oder fehlender Absender: keine Anhänge', () => {
  const mails = [mail('a', kim, '2026-11-24T11:03:00')]
  assert.deepEqual(
    matchThreadFiles([{ sender: max, at: at('2026-11-24T11:03') }, { sender: kim }, { at: at('2026-11-24T11:03') }], mails),
    [undefined, undefined, undefined]
  )
})

test('jede Mail nur an einer Blase, die zeitlich nächste gewinnt', () => {
  const mails = [mail('früh', kim, '2026-11-24T09:00:10'), mail('spät', kim, '2026-11-24T10:00:10')]
  const out = matchThreadFiles(
    [
      { sender: kim, at: at('2026-11-24T10:00') },
      { sender: kim, at: at('2026-11-24T09:00') }
    ],
    mails
  )
  assert.deepEqual(
    out.map((m) => m?.id),
    ['spät', 'früh']
  )
  // Zwei Köpfe zur selben Mail: nur einer bekommt sie
  const twice = matchThreadFiles(
    [
      { sender: kim, at: at('2026-11-24T10:00') },
      { sender: kim, at: at('2026-11-24T10:01') }
    ],
    [mails[1]]
  )
  assert.equal(twice.filter(Boolean).length, 1)
  assert.equal(twice[0]?.id, 'spät')
})
