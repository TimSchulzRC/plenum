import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isEventType, mapCallLog } from '../src/main/engine/parse.ts'
import { mcpAccount } from '../src/main/mcp/source.ts'

const ME = '8:orgid:me'
const ECHO = '28:cf28171e-fcfd-47e4-a1d6-79460b0b3ca0'
const participant = (id: string, displayName = '') => ({ id, tenantId: '', type: 'default', displayName, applicationType: null, alternateId: '' })

// Aufbau wie im echten 48:calllogs-Verlauf: Text-Nachricht mit call-log als JSON-Zeichenkette
const raw = (log: Record<string, unknown>) => ({
  id: '1765100000000',
  messagetype: 'Text',
  originalarrivaltime: '2026-12-07T10:00:00.000Z',
  properties: {
    'call-log': JSON.stringify({
      startTime: '2026-12-07T10:00:00.000Z',
      connectTime: '2026-12-07T10:00:02.000Z',
      endTime: '2026-12-07T10:00:23.000Z',
      callDirection: 'outgoing',
      callType: 'twoParty',
      callState: 'accepted',
      originator: ME,
      originatorParticipant: participant(ME, 'Ich'),
      participants: null,
      participantList: null,
      threadId: '',
      sessionType: 'default',
      ...log
    })
  }
})

test('Anrufe an den Echo-Bot fehlen im Verlauf wie in Teams', () => {
  assert.equal(mapCallLog(raw({ target: ECHO, targetParticipant: participant(ECHO) }), ME), null)
})

test('Gruppenanruf ohne Ziel, nur mit mir und dem Echo-Bot, fehlt im Verlauf', () => {
  const log = { callType: 'multiParty', target: null, targetParticipant: null, participants: [ME, ECHO], participantList: [participant(ME), participant(ECHO)] }
  assert.equal(mapCallLog(raw(log), ME), null)
})

test('Ausgehender Anruf ohne Ziel und ohne Teilnehmer fehlt im Verlauf', () => {
  assert.equal(mapCallLog(raw({ callType: 'multiParty', target: null, targetParticipant: null, participantList: [] }), ME), null)
})

test('Gruppenanruf ohne Ziel mit mir und einer Dienstnummer fehlt im Verlauf', () => {
  assert.equal(mapCallLog(raw({ callType: 'multiParty', target: null, targetParticipant: null, participantList: [participant(ME), participant('4:*11')] }), ME), null)
})

test('Gruppenanruf ohne Ziel mit einer weiteren Person nimmt sie als Gegenüber', () => {
  const log = { callType: 'multiParty', target: null, targetParticipant: null, participantList: [participant(ME), participant(ECHO), participant('8:orgid:anna')] }
  assert.equal(mapCallLog(raw(log), ME)?.peerMri, '8:orgid:anna')
})

test('Gruppenanruf nennt alle Teilnehmer ohne mich und Bots, ein Anruf zu zweit keine', () => {
  const group = { callType: 'multiParty', target: null, targetParticipant: null, participantList: [participant(ME), participant(ECHO), participant('8:orgid:anna'), participant('8:orgid:bernd')] }
  assert.deepEqual(mapCallLog(raw(group), ME)?.participants, ['8:orgid:anna', '8:orgid:bernd'])
  const two = { target: '8:orgid:anna', targetParticipant: participant('8:orgid:anna'), participantList: [participant(ME), participant('8:orgid:anna')] }
  assert.equal(mapCallLog(raw(two), ME)?.participants, undefined)
})

test('Anruf, Aufzeichnung, Transkript und Systemmeldung sind in der Chatvorschau keine Nachricht', () => {
  for (const type of ['Event/Call', 'RichText/Media_CallRecording', 'RichText/Media_CallTranscript', 'ThreadActivity/AddMember', 'Control/Typing', undefined]) assert.equal(isEventType(type), true, type)
  for (const type of ['Text', 'RichText/Html', 'RichText/Media_Card']) assert.equal(isEventType(type), false, type)
})

test('Normaler ausgehender Anruf bleibt mit Gegenüber und Dauer', () => {
  const e = mapCallLog(raw({ target: '8:orgid:anna', targetParticipant: participant('8:orgid:anna') }), ME)
  assert.equal(e?.peerMri, '8:orgid:anna')
  assert.equal(e?.direction, 'outgoing')
  assert.equal(e?.durationSec, 21)
  // Gespräch ab Annahme bis Auflegen, ohne die Klingelzeit
  assert.equal(e?.connectedAt, Date.parse('2026-12-07T10:00:02.000Z'))
  assert.equal(e?.endedAt, Date.parse('2026-12-07T10:00:23.000Z'))
})

test('Verpasster Anruf hat kein Gespräch, nur den Beginn', () => {
  const log = { callDirection: 'incoming', callState: 'missed', connectTime: null, originator: '8:orgid:anna', originatorParticipant: participant('8:orgid:anna', 'Anna'), target: ME, targetParticipant: participant(ME) }
  const e = mapCallLog(raw(log), ME)
  assert.equal(e?.time, Date.parse('2026-12-07T10:00:00.000Z'))
  assert.equal(e?.connectedAt, undefined)
  assert.equal(e?.endedAt, undefined)
  assert.equal(e?.durationSec, undefined)
})

test('Eingehender Anruf nimmt den Namen des Anrufers aus dem Eintrag', () => {
  const log = { callDirection: 'incoming', callState: 'missed', originator: '8:orgid:anna', originatorParticipant: participant('8:orgid:anna', 'Anna'), target: ME, targetParticipant: participant(ME) }
  const e = mapCallLog(raw(log), ME)
  assert.equal(e?.peerName, 'Anna')
  assert.equal(e?.state, 'missed')
})

// Wie der echte CSA-Anrufverlauf: nach der letzten Seite kommt weiter ein Token und der älteste Eintrag erneut
function fakeCsa(entries: ReturnType<typeof raw>[], pageSize: number) {
  const requests: (string | undefined)[] = []
  const acct = {
    record: { mri: ME },
    people: new Map(),
    getPeople: async () => [],
    api: {
      async callHistory(_size: number, token?: string) {
        requests.push(token)
        const start = token ? Number(token) : 0
        const page = start >= entries.length ? entries.slice(-1) : entries.slice(start, start + pageSize)
        return { messages: page, _metadata: { backwardSyncContinuationToken: String(Math.min(start + pageSize, entries.length)) } }
      }
    }
  }
  return { account: mcpAccount(acct as never), requests }
}

test('MCP-Anrufverlauf endet, wenn CSA nach der letzten Seite den ältesten Eintrag wiederholt', async () => {
  const at = (i: number, log: Record<string, unknown>) => ({ ...raw(log), id: String(1765100000000 - i) })
  const anna = { target: '8:orgid:anna', targetParticipant: participant('8:orgid:anna') }
  for (const last of [anna, { target: ECHO, targetParticipant: participant(ECHO) }]) {
    const { account, requests } = fakeCsa([at(0, anna), at(1, anna), at(2, anna), at(3, last)], 2)
    const ids: string[] = []
    let older: string | undefined
    for (let n = 0; n < 10; n++) {
      const page = await account.callLog(2, older)
      ids.push(...page.items.map((e) => e.id))
      older = page.older
      if (!older) break
    }
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(ids.length, last === anna ? 4 : 3)
    assert.equal(requests.length, 3)
  }
})
