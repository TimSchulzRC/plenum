import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Availability } from '../src/shared/types.ts'
import { KEEP_LAST_MS, PresenceSync, SETTLE_MS, type ForcedStatus } from '../src/main/presence-sync.ts'

// Zwei oder drei Konten mit Status wie beim Präsenzdienst: forceavailability überdeckt den eigenen Status,
// Zurücknehmen zeigt wieder den eigenen.
function harness(own: Record<string, Availability>, saved: Record<string, ForcedStatus> = {}) {
  const forcedOnServer = new Map<string, ForcedStatus>(Object.entries(saved))
  const calls: string[] = []
  const stored: Record<string, ForcedStatus>[] = []
  const failing = new Set<string>()
  const unreadable = new Set<string>()
  const tracked: string[] = []
  const clock = { now: 1_000_000 }
  const sync = new PresenceSync(
    {
      accounts: () => Object.keys(own),
      read: async (id) => {
        if (unreadable.has(id)) throw new Error('Netzfehler')
        return forcedOnServer.get(id) ?? own[id]
      },
      force: async (id, a) => {
        calls.push(`${id}:${a ?? 'Reset'}`)
        if (failing.has(id)) throw new Error('presence 500')
        if (a) forcedOnServer.set(id, a)
        else forcedOnServer.delete(id)
      },
      saveForced: (f) => stored.push(f),
      log: () => undefined,
      track: (event, props) => tracked.push(`${event} ${JSON.stringify(props)}`),
      now: () => clock.now
    },
    saved
  )
  sync.enabled = true
  const shown = (id: string) => forcedOnServer.get(id) ?? own[id]
  const later = async (ms = 15_000) => {
    clock.now += ms
    await sync.tick()
  }
  // Status im Profilmenü gesetzt
  const userSets = (id: string, a: Availability) => {
    forcedOnServer.set(id, a as ForcedStatus)
    sync.userSet(id)
  }
  return { sync, own, calls, stored, failing, unreadable, shown, later, userSets, tracked }
}

test('Anruf in Konto A: B wird rot, nach dem Anruf wieder grün', async () => {
  const h = harness({ a: 'Available', b: 'Available' })
  await h.later()
  assert.deepEqual(h.calls, [])

  h.own.a = 'Busy'
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy'])
  assert.equal(h.shown('b'), 'Busy')
  assert.deepEqual(h.stored.at(-1), { b: 'Busy' })

  // B ist jetzt selbst rot, darf A aber nicht festhalten
  h.own.a = 'Available'
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy', 'b:Reset'])
  assert.equal(h.shown('b'), 'Available')
  assert.deepEqual(h.stored.at(-1), {})
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy', 'b:Reset'])
})

test('Umgekehrt genauso, mit drei Konten', async () => {
  const h = harness({ a: 'Available', b: 'Away', c: 'Available' })
  h.own.b = 'Busy'
  await h.later()
  assert.deepEqual(h.calls.sort(), ['a:Busy', 'c:Busy'])
  h.own.b = 'Available'
  await h.later()
  assert.deepEqual(h.calls.slice(2).sort(), ['a:Reset', 'c:Reset'])
})

test('Nicht stören (Präsentieren) wird übernommen, auch wenn ein anderes Konto nur beschäftigt ist', async () => {
  const h = harness({ a: 'Busy', b: 'Available', c: 'Available' })
  await h.later()
  assert.deepEqual(h.calls.sort(), ['b:Busy', 'c:Busy'])
  h.own.c = 'DoNotDisturb'
  // c ist von der App gesetzt und zählt nicht, sein eigener Status kommt erst nach dem Zurücknehmen durch
  await h.later()
  assert.deepEqual(h.calls.slice(2), [])
  h.own.a = 'DoNotDisturb'
  await h.later()
  assert.deepEqual(h.calls.slice(2).sort(), ['b:DoNotDisturb', 'c:DoNotDisturb'])
})

test('Zwei Konten rot: frei erst, wenn beide frei sind', async () => {
  const h = harness({ a: 'Busy', b: 'Busy', c: 'Available' })
  await h.later()
  assert.deepEqual(h.calls, ['c:Busy'])
  h.own.a = 'Available'
  await h.later()
  // a ist jetzt frei, aber b noch im Termin: a wird rot gesetzt
  assert.deepEqual(h.calls.slice(1), ['a:Busy'])
  h.own.b = 'Available'
  await h.later()
  assert.deepEqual(h.calls.slice(2).sort(), ['a:Reset', 'c:Reset'])
})

test('Bin gleich zurück und Offline bleiben, wie man sie selbst gesetzt hat', async () => {
  const h = harness({ a: 'Busy', b: 'BeRightBack', c: 'Offline' })
  await h.later()
  assert.deepEqual(h.calls, [])
})

test('Nach dem Zurücknehmen zählt der alte Status des Kontos kurz nicht', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  await h.later()
  h.own.a = 'Available'
  // B meldet direkt nach dem Zurücknehmen noch Busy (Verzögerung beim Dienst)
  h.own.b = 'Busy'
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy', 'b:Reset'])
  await h.later(SETTLE_MS - 1)
  assert.deepEqual(h.calls, ['b:Busy', 'b:Reset'])
  h.own.b = 'Available'
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy', 'b:Reset'])
})

test('Selbst gesetzter Status nimmt die App nicht zurück', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  await h.later()
  h.userSets('b', 'Available')
  await h.later()
  h.own.a = 'Available'
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy'])
  assert.equal(h.shown('b'), 'Available')
})

test('Selbst auf rot gesetzt: Das Konto zählt dann als Quelle', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  await h.later()
  h.userSets('b', 'Busy')
  h.own.a = 'Available'
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy', 'a:Busy'])
})

test('Ausschalten nimmt alles zurück, danach fragt die App nichts mehr ab', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  await h.later()
  h.sync.enabled = false
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy', 'b:Reset'])
  assert.deepEqual(h.sync.forcedIds, [])
})

test('Nach einem Absturz nimmt der nächste Start den gesetzten Status zurück, auch ausgeschaltet', async () => {
  const h = harness({ a: 'Available', b: 'Available' }, { b: 'Busy' })
  h.sync.enabled = false
  await h.later()
  assert.deepEqual(h.calls, ['b:Reset'])
})

test('Fehler beim Setzen: nächstes Mal wieder versuchen, Fehler beim Zurücknehmen auch', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  h.failing.add('b')
  await h.later()
  assert.deepEqual(h.sync.forcedIds, [])
  h.failing.delete('b')
  await h.later()
  assert.deepEqual(h.sync.forcedIds, ['b'])
  h.failing.add('b')
  h.own.a = 'Available'
  await h.later()
  assert.deepEqual(h.sync.forcedIds, ['b'])
  h.failing.delete('b')
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy', 'b:Busy', 'b:Reset', 'b:Reset'])
  assert.deepEqual(h.sync.forcedIds, [])
})

test('Kurz nicht lesbar: der letzte Status gilt weiter, damit nichts hin und her springt', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  await h.later()
  h.unreadable.add('a')
  await h.later()
  assert.deepEqual(h.calls, ['b:Busy'])
  await h.later(KEEP_LAST_MS)
  assert.deepEqual(h.calls, ['b:Busy', 'b:Reset'])
})

test('Beim Beenden alles zurücknehmen', async () => {
  const h = harness({ a: 'Busy', b: 'Available', c: 'Available' })
  await h.later()
  await h.sync.releaseAll()
  assert.deepEqual(h.calls.slice(2).sort(), ['b:Reset', 'c:Reset'])
  assert.deepEqual(h.sync.forcedIds, [])
})

test('Konto entfernen: erst den gesetzten Status zurücknehmen', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  await h.later()
  const resets: string[] = []
  await h.sync.drop('b', async () => void resets.push('b'))
  await h.sync.drop('a', async () => void resets.push('a'))
  assert.deepEqual(h.calls, ['b:Busy'])
  assert.deepEqual(resets, ['b'])
  assert.deepEqual(h.stored.at(-1), {})
})

test('Nutzungsdaten: je Abgleich ein Ereignis mit Zahl der Konten, beim Zurücknehmen mit Dauer', async () => {
  const h = harness({ a: 'Available', b: 'Available', c: 'Away' })
  await h.later()
  assert.deepEqual(h.tracked, [])

  h.own.a = 'Busy'
  await h.later()
  assert.deepEqual(h.tracked, ['presence_synced {"availability":"Busy","accounts":2}'])
  // Bleibt rot: kein neues Ereignis
  await h.later()
  await h.later()
  assert.equal(h.tracked.length, 1)

  // Präsentieren: dieselben Konten auf Nicht stören
  h.own.a = 'DoNotDisturb'
  await h.later()
  assert.equal(h.tracked[1], 'presence_synced {"availability":"DoNotDisturb","accounts":2}')

  // Rot seit dem ersten Setzen: 3 × 15 s, dann 15 min, gerundet 16
  h.own.a = 'Available'
  await h.later(15 * 60_000)
  assert.deepEqual(h.tracked.slice(2), ['presence_sync_released {"accounts":2,"minutes":16}'])
  await h.later()
  assert.equal(h.tracked.length, 3)
})

test('Nutzungsdaten: Fehler melden, gescheiterte Konten zählen nicht mit', async () => {
  const h = harness({ a: 'Busy', b: 'Available', c: 'Available' })
  h.failing.add('c')
  await h.later()
  assert.deepEqual(h.tracked, ['presence_sync_failed {"action":"set","error":"presence 500"}', 'presence_synced {"availability":"Busy","accounts":1}'])

  h.failing.clear()
  h.failing.add('b')
  h.own.a = 'Available'
  await h.later()
  assert.deepEqual(h.tracked.slice(2), ['presence_sync_failed {"action":"reset","error":"presence 500"}'])
  h.failing.clear()
  await h.later()
  assert.deepEqual(h.tracked.slice(3), ['presence_sync_released {"accounts":1,"minutes":1}'])
})

test('Nutzungsdaten: Zurücknehmen nach einem Absturz ohne Dauer', async () => {
  const h = harness({ a: 'Available', b: 'Available' }, { b: 'Busy' })
  h.sync.enabled = false
  await h.later()
  assert.deepEqual(h.tracked, ['presence_sync_released {"accounts":1,"minutes":null}'])
})

test('Nutzungsdaten: Dauer zählt ab der neuen Phase, auch wenn die alte ohne Zurücknehmen endete', async () => {
  const h = harness({ a: 'Busy', b: 'Available' })
  await h.later()
  assert.deepEqual(h.tracked, ['presence_synced {"availability":"Busy","accounts":1}'])
  // b selbst gesetzt: nichts mehr zurückzunehmen
  h.userSets('b', 'Available')
  h.own.a = 'Available'
  await h.later(60 * 60_000)
  assert.equal(h.tracked.length, 1)

  h.own.b = 'Available'
  h.own.a = 'Busy'
  await h.later()
  await h.later()
  h.own.a = 'Available'
  await h.later(2 * 60_000)
  assert.deepEqual(h.tracked.slice(1), ['presence_synced {"availability":"Busy","accounts":1}', 'presence_sync_released {"accounts":1,"minutes":2}'])
})
