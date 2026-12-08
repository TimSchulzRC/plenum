import assert from 'node:assert/strict'
import { test } from 'node:test'
import { botCommand, botInvitation, decodeBotData, LiveTranscript, ticksToMs, type TranscriptContext } from '../src/shared/calling/transcript.ts'

// Ausgedachte IDs und Namen
const ANNA = '8:orgid:00000000-0000-0000-0000-0000000000b2'
const BEN = '8:orgid:00000000-0000-0000-0000-0000000000c3'
const BOT_LEG = 'bot-leg-1'
const AT = Date.UTC(2026, 11, 7, 10, 0, 0)
const ticks = (ms: number) => (ms + 2208988800000) * 1e4

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))

test('Daten-ID 3: nur Zeilen und Ereignisse, kaputtes JSON fällt weg', () => {
  const data = decodeBotData(bytes({ recognitionResults: [{ id: 'x' }], events: [], textTracks: [{ text: 'Übersetzung' }], copilot: {} }))
  assert.deepEqual(data, { recognitionResults: [{ id: 'x' }], events: [] })
  assert.equal(decodeBotData(bytes({ textTracks: [{ text: 'nur Übersetzung' }] })), undefined)
  assert.equal(decodeBotData(new Uint8Array([0x01, 0x7b])), undefined)
  assert.equal(ticksToMs(ticks(AT)), AT)
})

const ctx: TranscriptContext = {
  bot: BOT_LEG,
  nameOf: (mri) => (mri === BEN ? 'Ben Beispiel' : undefined),
  eventText: (started, name) => `${name ?? 'Jemand'} ${started ? 'startet' : 'stoppt'}`
}

let seq = 0
function result(user: string, text: string, isFinal: boolean, extra: Record<string, unknown> = {}) {
  return { id: `${BOT_LEG}/r-${++seq}`, userId: user, text, isFinal, spokenLanguage: 'de-de', timestampAudioSent: ticks(AT), ...extra }
}

test('Zwischenstände ersetzen die offene Zeile einer Person, das Endergebnis schließt sie', () => {
  const tr = new LiveTranscript()
  const a1 = tr.add({ recognitionResults: [result(ANNA, 'Hallo', false, { displayName: 'Anna Beispiel' })], events: [] }, ctx)
  assert.deepEqual(a1, [{ id: 't1', text: 'Hallo', speaker: 'Anna Beispiel', at: AT }])
  // Ben spricht dazwischen, Name aus dem Roster; Anna wächst in ihrer Zeile weiter
  const mixed = tr.add(
    {
      recognitionResults: [
        result(BEN, 'Moin', true, { timestampAudioSent: ticks(AT + 2000) }),
        result(ANNA, 'Hallo zusammen', false, { displayName: 'Anna Beispiel', timestampAudioSent: ticks(AT + 3000) })
      ],
      events: []
    },
    ctx
  )
  assert.deepEqual(mixed, [
    { id: 't2', text: 'Moin', speaker: 'Ben Beispiel', at: AT + 2000 },
    { id: 't1', text: 'Hallo zusammen', speaker: 'Anna Beispiel', at: AT }
  ])
  tr.add({ recognitionResults: [result(ANNA, 'Hallo zusammen.', true, { displayName: 'Anna Beispiel' })], events: [] }, ctx)
  const next = tr.add({ recognitionResults: [result(ANNA, 'Alle da?', true, { displayName: 'Anna Beispiel' })], events: [] }, ctx)
  assert.equal(next[0].id, 't3')
  assert.deepEqual(
    tr.entries.map((e) => e.text),
    ['Hallo zusammen.', 'Moin', 'Alle da?']
  )
})

test('Andere Bot-Endpunkte, leere Texte und fremde Ereignisse fallen weg', () => {
  const tr = new LiveTranscript()
  const changed = tr.add(
    {
      recognitionResults: [{ ...result(ANNA, 'Doppelt', true), id: 'alter-bot/r-1' }, result(ANNA, '   ', true), { text: 'ohne id' }, null],
      events: [
        { id: `${BOT_LEG}/e-1`, type: 'TranscriptStarted', userId: BEN, timestamp: ticks(AT) },
        { id: `${BOT_LEG}/e-2`, type: 'ParticipantJoined', userId: ANNA, timestamp: ticks(AT) },
        { id: 'alter-bot/e-3', type: 'TranscriptStopped', userId: BEN, timestamp: ticks(AT) },
        { id: `${BOT_LEG}/e-4`, type: 'TranscriptStopped', timestamp: ticks(AT + 1000) }
      ]
    },
    ctx
  )
  assert.deepEqual(changed, [
    { id: 't1', text: 'Ben Beispiel startet', at: AT, event: true },
    { id: 't2', text: 'Jemand stoppt', at: AT + 1000, event: true }
  ])
})

test('Einladung und Befehle an den Aufnahme-Bot', () => {
  const base = { callId: 'call-1', threadId: '19:meeting_x@thread.v2', title: 'Planung', organizerId: 'org-1', correlationId: 'corr-1' }
  const invite = botInvitation({ ...base, token: 'tok' })
  assert.deepEqual(invite.botData, {
    meetingTitle: 'Planung',
    clientInfo: 'Teams-local',
    callId: 'call-1',
    threadId: '19:meeting_x@thread.v2',
    recorderFeatures: invite.botData.recorderFeatures,
    mode: 'RecordingAndTranscription',
    iCalUid: null,
    consumerType: 'Teams',
    correlationId: 'corr-1',
    initiatorUserToken: 'tok',
    meetingOrganizer: '8:orgid:org-1'
  })
  assert.equal(invite.botData.recorderFeatures.enablePPTSharing, true)
  const now = new Date(2026, 11, 7, 9, 5, 3)
  const self = { id: ANNA, participantId: 'leg-a' }
  const start = botCommand('start', { ...base, self }, now)
  assert.deepEqual({ ...start, actionParameters: undefined }, {
    timestamp: now.toJSON(),
    participantMri: ANNA,
    participantLegId: 'leg-a',
    action: 'start',
    mode: 'transcription',
    processingModes: ['realTimeTranscript'],
    actionParameters: undefined,
    participantSkypeToken: ''
  })
  assert.deepEqual(start.actionParameters?.recordingStorageSettings, [{ StorageType: 'OnedriveForBusiness', StorageLocation: 'Recordings', FileName: 'Planung-20261207_090503-Meeting Transcript' }])
  assert.equal(start.actionParameters?.type, 'start')
  assert.equal(start.actionParameters?.meetingOrganizer, '8:orgid:org-1')
  assert.equal(botCommand('stop', { ...base, self }, now).actionParameters, undefined)
})
