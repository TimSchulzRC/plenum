import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Roster, admitBody, consentBody, muteOthersBody, publishHandBody, reactionBody, removeHandBody, type CallFrom } from '../src/shared/calling/roster.ts'
import { RECORDER_BOT } from '../src/shared/calling/transcript.ts'

// Ausgedachte IDs und Namen
const SELF = '8:orgid:00000000-0000-0000-0000-0000000000a1'
const ANNA = '8:orgid:00000000-0000-0000-0000-0000000000b2'
const BEN = '8:orgid:00000000-0000-0000-0000-0000000000c3'
const GAST = '8:teamsvisitor:0000000000000000000000000000d4'
const BOT = '28:00000000-0000-0000-0000-0000000000e5'
const TENANT = '00000000-0000-0000-0000-000000000001'

function streams(list: [string, number, string, boolean?][]) {
  return list.map(([type, sourceId, direction, serverMuted]) => ({ type, sourceId, direction, label: `main-${type}`, serverMuted: !!serverMuted }))
}

function inCall(id: string, name: string, extra: Record<string, any> = {}, ms = streams([['audio', 10, 'sendrecv']]), endpointId = `ep-${id.slice(-2)}`) {
  return {
    state: 'active',
    version: 1,
    role: 'user',
    meetingRole: 'attendee',
    details: { id, displayName: name, tenantId: TENANT },
    endpoints: { [endpointId]: { participantId: `leg-${id.slice(-2)}`, endpointCapabilities: 1090, call: { mediaStreams: ms } } },
    ...extra
  }
}

function inLobby(id: string, name: string) {
  return {
    state: 'active',
    version: 1,
    details: { id, displayName: name },
    endpoints: { [`ep-${id.slice(-2)}`]: { participantId: `leg-${id.slice(-2)}`, lobby: { mediaStreams: [] } } }
  }
}

function newRoster() {
  const r = new Roster({ selfMri: SELF })
  r.setSelf({ participantId: 'leg-a1', endpointId: 'ep-a1' })
  return r
}

// Volle Liste, wie sie in der Antwort auf Start oder Beitritt und in conversationUpdate steht
function applyFull(r: Roster, roster: unknown): boolean {
  return r.applyConversationUpdate({ links: {}, roster })
}

test('Volle Liste aus der Beitrittsantwort, ohne einen selbst', () => {
  const r = newRoster()
  const roster = {
    type: 'Delta',
    sequenceNumber: 5,
    participantCounts: { totalParticipants: 3, lobbyParticipants: 1 },
    participants: { [SELF]: inCall(SELF, 'Ich'), [ANNA]: inCall(ANNA, 'Anna Beispiel'), [GAST]: inLobby(GAST, 'Gast Person') }
  }
  assert.equal(applyFull(r, roster), true)
  const ids = r.participants().map((p) => p.id)
  assert.deepEqual(ids, [ANNA, GAST])
  const anna = r.participant(ANNA)!
  assert.equal(anna.displayName, 'Anna Beispiel')
  assert.equal(anna.tenantId, TENANT)
  assert.equal(anna.inLobby, false)
  assert.deepEqual(
    r.lobby().map((p) => p.id),
    [GAST]
  )
  assert.equal(r.self()?.inCall, true)
  assert.equal(r.self()?.inLobby, false)
  // Wiederholung ändert nichts
  assert.equal(applyFull(r, roster), false)
})

test('Deltas fügen hinzu, ändern und entfernen', () => {
  const r = newRoster()
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [BEN]: { ...inCall(BEN, 'Ben'), version: 2 } } }), true)
  assert.equal(r.participants().length, 2)
  // Gleicher Inhalt mit neuer Version ändert nichts Sichtbares
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 3, participants: { [BEN]: { ...inCall(BEN, 'Ben'), version: 3 } } }), false)
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 4, participants: { [BEN]: { ...inCall(BEN, 'Ben B.'), version: 4 } } }), true)
  assert.equal(r.participant(BEN)?.displayName, 'Ben B.')
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 5, participants: { [BEN]: { state: 'inactive', version: 5, details: { id: BEN } } } }), true)
  assert.deepEqual(
    r.participants().map((p) => p.id),
    [ANNA]
  )
})

test('Ältere Versionen eines Teilnehmers zählen nicht', () => {
  const r = newRoster()
  r.applyDelta({ type: 'Delta', sequenceNumber: 10, participants: { [BEN]: { ...inCall(BEN, 'Ben neu'), version: 10 } } })
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 8, participants: { [BEN]: { ...inCall(BEN, 'Ben alt'), version: 8 } } }), false)
  assert.equal(r.participant(BEN)?.displayName, 'Ben neu')
  // Nach dem Entfernen holt ein verspätetes älteres Delta ihn nicht zurück
  r.applyDelta({ type: 'Delta', sequenceNumber: 12, participants: { [BEN]: { state: 'inactive', version: 12, details: { id: BEN } } } })
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 11, participants: { [BEN]: { ...inCall(BEN, 'Ben'), version: 11 } } }), false)
  assert.equal(r.participant(BEN), undefined)
  // Eine neuere Version darf wieder rein
  r.applyDelta({ type: 'Delta', sequenceNumber: 13, participants: { [BEN]: { ...inCall(BEN, 'Ben'), version: 13 } } })
  assert.ok(r.participant(BEN))
})

test('Deltas, die älter als die letzte volle Liste sind, fallen weg', () => {
  const r = newRoster()
  applyFull(r, { type: 'Delta', sequenceNumber: 20, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 19, participants: { [BEN]: inCall(BEN, 'Ben') } }), false)
  assert.equal(r.participant(BEN), undefined)
})

test('Die volle Liste entfernt Fehlende, außer ein neueres Delta kennt sie', () => {
  const r = newRoster()
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna'), [GAST]: inLobby(GAST, 'Gast') } })
  r.applyDelta({ type: 'Delta', sequenceNumber: 7, participants: { [BEN]: { ...inCall(BEN, 'Ben'), version: 7 } } })
  // Volle Liste mit Stand 5: Ben (Version 7) ist neuer und bleibt, der Gast fehlt und geht
  applyFull(r, { type: 'Delta', sequenceNumber: 5, participants: { [ANNA]: { ...inCall(ANNA, 'Anna'), version: 5 } } })
  assert.deepEqual(r.participants().map((p) => p.id).sort(), [ANNA, BEN].sort())
})

test('Die ältere Form MultiPartyEndpoint ersetzt die ganze Liste', () => {
  const r = newRoster()
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
  const { state: _s, version: _v, ...ben } = inCall(BEN, 'Ben')
  assert.equal(r.applyDelta({ type: 'MultiPartyEndpoint', sequenceNumber: 2, participants: { [BEN]: ben } }), true)
  assert.deepEqual(
    r.participants().map((p) => p.id),
    [BEN]
  )
  assert.equal(r.applyDelta({ type: 'MultiPartyEndpoint', sequenceNumber: 1, participants: {} }), false)
})

test('Unbekannte Roster-Typen und kaputte Daten werden ignoriert', () => {
  const r = newRoster()
  assert.equal(r.applyDelta({ type: 'Other', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } }), false)
  for (const bad of [null, undefined, 42, 'kein json', [], { participants: [1, 2] }, { participants: { [ANNA]: null } }]) {
    assert.doesNotThrow(() => r.applyDelta(bad))
    assert.doesNotThrow(() => r.applyConversationUpdate(bad))
  }
  assert.equal(r.participants().length, 0)
})

test('Ein Body als JSON-Text wird gelesen', () => {
  const r = newRoster()
  r.applyDelta(JSON.stringify({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } }))
  assert.equal(r.participants().length, 1)
})

test('Wer ohne Endpunkt im Anruf oder Wartebereich kommt, fällt aus der Liste', () => {
  const r = newRoster()
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
  r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [ANNA]: { state: 'active', version: 2, details: { id: ANNA }, endpoints: {} } } })
  assert.equal(r.participant(ANNA), undefined)
})

test('Video, Bildschirm und Audio-Quellen in Teams-Reihenfolge', () => {
  const r = newRoster()
  const ms = streams([
    ['audio', 100, 'sendrecv'],
    ['video', 201, 'inactive'],
    ['video', 202, 'sendonly'],
    ['video', 205, 'sendrecv'],
    ['applicationsharing-video', 300, 'sendonly'],
    ['data', 400, 'sendrecv']
  ])
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna', {}, ms), [BEN]: inCall(BEN, 'Ben') } })
  const anna = r.participant(ANNA)!
  assert.equal(anna.hasVideo, true)
  assert.deepEqual(anna.videoSourceIds, [205, 202])
  assert.equal(anna.sharing, true)
  assert.deepEqual(anna.sharingSourceIds, [300])
  assert.deepEqual(anna.audioSourceIds, [100])
  const ben = r.participant(BEN)!
  assert.equal(ben.hasVideo, false)
  assert.equal(ben.sharing, false)
})

test('Abgebildete Endpunkte zählen nicht für Ströme und Stummschaltung', () => {
  const r = newRoster()
  const p = inCall(ANNA, 'Anna', {}, streams([['audio', 10, 'sendrecv']]))
  ;(p.endpoints as Record<string, any>)['ep-phone'] = {
    participantId: 'leg-phone',
    mappedTo: 'ep-b2',
    call: { mediaStreams: streams([['video', 99, 'sendrecv'], ['audio', 98, 'sendrecv', true]]) }
  }
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: p } })
  const anna = r.participant(ANNA)!
  assert.equal(anna.hasVideo, false)
  assert.equal(anna.serverMuted, false)
  assert.equal(anna.endpoints.length, 2)
})

test('Stumm: vom Server, selbst gemeldet und gemischt', () => {
  const r = newRoster()
  const server = inCall(ANNA, 'Anna', {}, streams([['audio', 10, 'sendrecv', true]]))
  const self = inCall(BEN, 'Ben', {}, streams([['audio', 20, 'sendrecv']]))
  ;(self.endpoints as Record<string, any>)['ep-c3'].endpointState = { state: { isMuted: true } }
  // Zwei Geräte, eins spricht: nicht stumm
  const mixed = inCall(GAST, 'Gast', {}, streams([['audio', 30, 'sendrecv']]))
  ;(mixed.endpoints as Record<string, any>)['ep-d4'].endpointState = { state: { isMuted: true } }
  ;(mixed.endpoints as Record<string, any>)['ep-d5'] = { participantId: 'leg-d5', call: { mediaStreams: streams([['audio', 31, 'sendrecv']]) } }
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: server, [BEN]: self, [GAST]: mixed } })
  assert.deepEqual([r.participant(ANNA)!.serverMuted, r.participant(ANNA)!.muted], [true, true])
  assert.deepEqual([r.participant(BEN)!.serverMuted, r.participant(BEN)!.muted], [false, true])
  assert.deepEqual([r.participant(GAST)!.serverMuted, r.participant(GAST)!.muted], [false, false])
})

test('Handzeichen aus den veröffentlichten Zuständen', () => {
  const r = newRoster()
  const anna = inCall(ANNA, 'Anna', {
    publishedStates: [{ stateType: 'raiseHands', stateId: 'state-1', typeRank: 2, content: { skinTone: 'medium' } }]
  })
  const ben = inCall(BEN, 'Ben', { publishedStates: [{ stateType: 'spotlight', stateId: 'state-2', typeRank: 1, content: '{}' }] })
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: anna, [BEN]: ben } })
  const a = r.participant(ANNA)!
  assert.equal(a.handRaised, true)
  assert.equal(a.handStateId, 'state-1')
  assert.equal(r.participant(BEN)!.handRaised, false)
  // Hand gesenkt: Zustand fehlt im nächsten Delta
  r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [ANNA]: { ...inCall(ANNA, 'Anna'), version: 2 } } })
  assert.equal(r.participant(ANNA)!.handRaised, false)
})

test('Eigener Zustand: Wartebereich, Einlass, Stummschaltung durch andere, eigene Hand', () => {
  const r = newRoster()
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [SELF]: inLobby(SELF, 'Ich') } })
  assert.deepEqual([r.self()?.inLobby, r.self()?.inCall], [true, false])
  assert.equal(r.lobby().length, 0)
  const admitted = inCall(SELF, 'Ich', {
    version: 2,
    publishedStates: [{ stateType: 'raiseHands', stateId: 'own-hand', typeRank: 1, content: {} }]
  }, streams([['audio', 10, 'sendrecv', true]]))
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [SELF]: admitted } }), true)
  assert.deepEqual(r.self(), { inLobby: false, inCall: true, serverMuted: true, handRaised: true, handStateId: 'own-hand', consent: undefined })
})

test('Eigenes Gerät im Wartebereich, während ein anderes schon im Anruf ist', () => {
  const r = newRoster()
  const me = inCall(SELF, 'Ich', {}, streams([['audio', 10, 'sendrecv']]), 'ep-other')
  ;(me.endpoints as Record<string, any>)['ep-other'].participantId = 'leg-other'
  ;(me.endpoints as Record<string, any>)['ep-a1'] = { participantId: 'leg-a1', lobby: { mediaStreams: [] } }
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [SELF]: me } })
  assert.equal(r.self()?.inLobby, true)
  assert.equal(r.self()?.inCall, false)
  // Ohne bekannte eigene IDs gilt der Teilnehmer als Ganzes
  const loose = new Roster({ selfMri: SELF })
  applyFull(loose, { type: 'Delta', sequenceNumber: 1, participants: { [SELF]: me } })
  assert.equal(loose.self()?.inLobby, false)
})

test('conversationUpdate: eigener Teilnehmer aus subscriptionDetails, solange er nicht im Roster steht', () => {
  const r = newRoster()
  assert.equal(r.applyConversationUpdate({ subscriptionDetails: { selfParticipant: inLobby(SELF, 'Ich') } }), true)
  assert.equal(r.self()?.inLobby, true)
  assert.equal(r.applyConversationUpdate({ subscriptionDetails: { selfParticipant: inCall(SELF, 'Ich') } }), false)
})

test('Aufnahme, Transkription und Compliance-Aufnahme über Bot-Metadaten', () => {
  const r = newRoster()
  assert.deepEqual(r.recording(), { recording: false, transcribing: false, compliance: false })
  const bot = inCall(BOT, 'Recorder', {}, streams([['audio', 50, 'recvonly']]))
  ;(bot.endpoints as Record<string, any>)['ep-e5'].endpointMetadata = {
    __platform: { ui: { hidden: true } },
    processingModes: { recording: { state: 'Active', userId: ANNA }, realTimeTranscript: { state: 'Active' }, closedCaptions: { state: 'Inactive' } }
  }
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna'), [BOT]: bot } })
  assert.deepEqual(r.recording(), { recording: true, transcribing: true, compliance: false })
  // Der Bot ist versteckt
  assert.deepEqual(
    r.participants().map((p) => p.id),
    [ANNA]
  )
  // Aufnahme beendet: Bot geht
  r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [BOT]: { state: 'inactive', version: 2, details: { id: BOT } } } })
  assert.equal(r.recording().recording, false)
  // Compliance-Bot mit Metadaten als JSON-Text
  const cr = inCall(BOT, 'Compliance', { version: 3 })
  ;(cr.endpoints as Record<string, any>)['ep-e5'].endpointMetadata = JSON.stringify({ __platform: { recording: { compliance: { state: 'Active', targets: {} } } } })
  r.applyDelta({ type: 'Delta', sequenceNumber: 3, participants: { [BOT]: cr } })
  assert.deepEqual(r.recording(), { recording: false, transcribing: false, compliance: true })
})

test('Transkriptions-Bot: nur bekannte Bots mit Adresse, der transkribierende Endpunkt vor dem neuesten', () => {
  const r = newRoster()
  const fremd = inCall(BOT, 'Bot')
  ;(fremd.endpoints as Record<string, any>)['ep-e5'].endpointMetadata = { commandUrl: 'https://bot.example/cmd' }
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [BOT]: fremd } })
  assert.equal(r.transcriptBot(), undefined)
  // Aufnahme-Bot während der Übergabe an einen neuen Endpunkt, Metadaten teils als JSON-Text
  const ep = (participantId: string, meta: Record<string, unknown>) => ({ participantId, call: { mediaStreams: [] }, endpointMetadata: meta })
  const rec = (version: number, oldState: string) => ({
    state: 'active',
    version,
    details: { id: RECORDER_BOT, displayName: 'Recorder' },
    endpoints: {
      alt: ep('leg-alt', { commandUrl: 'https://alt.example/cmd', joinTime: '2026-12-07T10:00:00Z', processingModes: { realTimeTranscript: { state: oldState } } }),
      neu: ep('leg-neu', { commandUrl: 'https://neu.example/cmd', joinTime: '2026-12-07T10:05:00Z', processingModes: JSON.stringify({ realTimeTranscript: { state: 'Inactive' } }) }),
      ohne: ep('leg-ohne', { joinTime: '2026-12-07T11:00:00Z' })
    }
  })
  r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [RECORDER_BOT]: rec(1, 'Inactive') } })
  assert.deepEqual(r.transcriptBot(), { mri: RECORDER_BOT, participantId: 'leg-neu', commandUrl: 'https://neu.example/cmd', state: 'Inactive' })
  r.applyDelta({ type: 'Delta', sequenceNumber: 3, participants: { [RECORDER_BOT]: rec(2, 'Active') } })
  assert.deepEqual(r.transcriptBot(), { mri: RECORDER_BOT, participantId: 'leg-alt', commandUrl: 'https://alt.example/cmd', state: 'Active' })
  assert.equal(r.recording().transcribing, true)
})

test('Zustimmung zur Aufzeichnung: verlangt laut meetingDetails, beantwortet in den eigenen Zuständen', () => {
  const r = newRoster()
  applyFull(r, { type: 'Delta', sequenceNumber: 1, participants: { [SELF]: inCall(SELF, 'Ich') } })
  assert.equal(r.consentMissing(), undefined)
  assert.equal(r.transcriptionAllowed(), true)
  // Eingeschaltet, aber nicht aktiv verlangt: keine Frage
  const details = (consentActivelyRequired: boolean, allowTranscription?: boolean) => ({
    meetingDetails: { recordingConsentDetails: { explicitRecordingConsentEnabled: true, consentActivelyRequired }, meetingCapability: { allowTranscription } }
  })
  assert.equal(r.applyConversationUpdate(details(false, false)), true)
  assert.equal(r.consentMissing(), undefined)
  assert.equal(r.transcriptionAllowed(), false)
  r.applyConversationUpdate(details(true))
  assert.equal(r.consentMissing(), 'needed')
  assert.equal(r.transcriptionAllowed(), true)
  // Ohne meetingDetails bleibt der Stand
  assert.equal(r.applyConversationUpdate({ links: {} }), false)
  assert.equal(r.consentMissing(), 'needed')
  r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [SELF]: inCall(SELF, 'Ich', { version: 2, publishedStates: [{ stateType: 'denyConsentToRecording', stateId: 's-1' }] }) } })
  assert.equal(r.consentMissing(), 'denied')
  r.applyDelta({ type: 'Delta', sequenceNumber: 3, participants: { [SELF]: inCall(SELF, 'Ich', { version: 3, publishedStates: [{ stateType: 'consentToRecording', stateId: 's-2' }] }) } })
  assert.equal(r.consentMissing(), undefined)
  assert.equal(r.self()?.consent, 'given')
})

const FROM: CallFrom = { id: SELF, displayName: 'Ich', endpointId: 'ep-a1', participantId: 'leg-a1', languageId: 'de-de' }
const FROM_JSON = { id: SELF, displayName: 'Ich', endpointId: 'ep-a1', participantId: 'leg-a1', languageId: 'de-de' }

test('Body zum Heben und Senken der Hand', () => {
  assert.deepEqual(publishHandBody(FROM, 1), {
    from: FROM_JSON,
    publishedState: { content: {}, level: 'user', stateType: 'raiseHands', sequenceNumber: 1 }
  })
  assert.deepEqual(removeHandBody(FROM, 3, 'state-1'), { from: FROM_JSON, sequenceNumber: 3, scope: 'specified', stateIds: ['state-1'] })
  assert.deepEqual(consentBody(FROM, 4, false).publishedState, { content: {}, level: 'user', stateType: 'denyConsentToRecording', sequenceNumber: 4 })
})

test('Body für eine Reaktion', () => {
  assert.deepEqual(reactionBody(FROM, { name: 'like', operationId: 'op-1' }), {
    from: FROM_JSON,
    messageContent: [
      {
        operationId: 'op-1',
        payload: { values: [{ id: 'like', name: 'like', count: 1, attributes: {} }] },
        scope: 'all',
        to: [],
        type: 'Reaction'
      }
    ]
  })
  assert.equal(reactionBody({ ...FROM, languageId: undefined }, { name: 'heart', operationId: 'op-2' }).from.languageId, '')
})

test('Bodies zum Einlassen und Stummschalten anderer', () => {
  assert.deepEqual(admitBody(FROM, [{ id: GAST, displayName: 'Gast' }], { admitSuccess: 'https://cb.example.test/ok', admitFailure: 'https://cb.example.test/fail' }), {
    participants: { from: FROM_JSON, to: [{ id: GAST, displayName: 'Gast' }] },
    links: { admitFailure: 'https://cb.example.test/fail', admitSuccess: 'https://cb.example.test/ok' }
  })
  assert.deepEqual(muteOthersBody(FROM, [ANNA, BEN]), {
    from: FROM_JSON,
    scope: 'specified',
    muteParticipants: [{ id: ANNA }, { id: BEN }],
    mediaTypes: ['audio']
  })
  assert.deepEqual(muteOthersBody(FROM, 'all'), { from: FROM_JSON, scope: 'all', muteParticipants: [], mediaTypes: ['audio'] })
})
