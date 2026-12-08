import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapCallLog } from '../src/main/engine/parse.ts'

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

test('Normaler ausgehender Anruf bleibt mit Gegenüber und Dauer', () => {
  const e = mapCallLog(raw({ target: '8:orgid:anna', targetParticipant: participant('8:orgid:anna') }), ME)
  assert.equal(e?.peerMri, '8:orgid:anna')
  assert.equal(e?.direction, 'outgoing')
  assert.equal(e?.durationSec, 21)
})

test('Eingehender Anruf nimmt den Namen des Anrufers aus dem Eintrag', () => {
  const log = { callDirection: 'incoming', callState: 'missed', originator: '8:orgid:anna', originatorParticipant: participant('8:orgid:anna', 'Anna'), target: ME, targetParticipant: participant(ME) }
  const e = mapCallLog(raw(log), ME)
  assert.equal(e?.peerName, 'Anna')
  assert.equal(e?.state, 'missed')
})
