import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mutedFromAlerts } from '../src/main/engine/parse.ts'
import { usageFor } from '../src/main/usage-events.ts'

test('Stummschaltung aus der Eigenschaft "alerts" der Unterhaltung', () => {
  assert.equal(mutedFromAlerts({ alerts: 'false' }), true)
  assert.equal(mutedFromAlerts({ alerts: 'true' }), false)
  assert.equal(mutedFromAlerts({ alerts: false }), true)
  // Fehlt die Eigenschaft, bleibt der bisherige Stand
  assert.equal(mutedFromAlerts({ consumptionhorizon: '1;2;3' }), undefined)
  assert.equal(mutedFromAlerts(undefined), undefined)
})

test('Stummschalten zählt mit Art der Unterhaltung, ohne ID', () => {
  const ctx = { conversationKind: () => 'group' }
  assert.deepEqual(usageFor('setChatMuted', ['acc', '19:abc@thread.v2', true], ctx), { event: 'chat_muted', props: { conversation_kind: 'group' } })
  assert.equal(usageFor('setChatMuted', ['acc', '19:abc@thread.v2', false], ctx)?.event, 'chat_unmuted')
})
