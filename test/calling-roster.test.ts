import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Roster,
  admitAllBody,
  admitBody,
  lowerAllHandsBody,
  muteOthersBody,
  publishHandBody,
  publishStateBody,
  reactionBody,
  removeHandBody,
  type CallFrom
} from '../src/shared/calling/roster.ts'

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
  return new Roster({ selfMri: SELF, selfParticipantId: 'leg-a1', selfEndpointId: 'ep-a1' })
}

test('Volle Liste aus der Beitrittsantwort, ohne einen selbst', () => {
  const r = newRoster()
  const changed = r.applyFull({
    type: 'Delta',
    sequenceNumber: 5,
    participantCounts: { totalParticipants: 3, lobbyParticipants: 1 },
    participants: { [SELF]: inCall(SELF, 'Ich'), [ANNA]: inCall(ANNA, 'Anna Beispiel', { meetingRole: 'organizer' }), [GAST]: inLobby(GAST, 'Gast Person') }
  })
  assert.equal(changed, true)
  const ids = r.participants().map((p) => p.id)
  assert.deepEqual(ids, [ANNA, GAST])
  const anna = r.participant(ANNA)!
  assert.equal(anna.displayName, 'Anna Beispiel')
  assert.equal(anna.tenantId, TENANT)
  assert.equal(anna.meetingRole, 'organizer')
  assert.equal(anna.endpoints[0].capabilities, 1090)
  assert.equal(anna.inLobby, false)
  assert.deepEqual(
    r.lobby().map((p) => p.id),
    [GAST]
  )
  assert.equal(r.participantCounts()?.totalParticipants, 3)
  assert.equal(r.self()?.inCall, true)
  assert.equal(r.self()?.inLobby, false)
})

test('Die ganze Beitrittsantwort mit roster geht auch', () => {
  const r = newRoster()
  r.applyFull({ links: {}, roster: { type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } } })
  assert.equal(r.participants().length, 1)
})

test('Deltas fügen hinzu, ändern und entfernen', () => {
  const r = newRoster()
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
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
  r.applyFull({ type: 'Delta', sequenceNumber: 20, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 19, participants: { [BEN]: inCall(BEN, 'Ben') } }), false)
  assert.equal(r.participant(BEN), undefined)
})

test('Die volle Liste entfernt Fehlende, außer ein neueres Delta kennt sie', () => {
  const r = newRoster()
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna'), [GAST]: inLobby(GAST, 'Gast') } })
  r.applyDelta({ type: 'Delta', sequenceNumber: 7, participants: { [BEN]: { ...inCall(BEN, 'Ben'), version: 7 } } })
  // Volle Liste mit Stand 5: Ben (Version 7) ist neuer und bleibt, der Gast fehlt und geht
  r.applyFull({ type: 'Delta', sequenceNumber: 5, participants: { [ANNA]: { ...inCall(ANNA, 'Anna'), version: 5 } } })
  assert.deepEqual(r.participants().map((p) => p.id).sort(), [ANNA, BEN].sort())
})

test('Die ältere Form MultiPartyEndpoint ersetzt die ganze Liste', () => {
  const r = newRoster()
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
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
    assert.doesNotThrow(() => r.applyLocalParticipantUpdate(bad))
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
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna') } })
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
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna', {}, ms), [BEN]: inCall(BEN, 'Ben') } })
  const anna = r.participant(ANNA)!
  assert.equal(anna.hasVideo, true)
  assert.deepEqual(anna.videoSourceIds, [205, 202])
  assert.equal(anna.sharing, true)
  assert.deepEqual(anna.sharingSourceIds, [300])
  assert.deepEqual(anna.audioSourceIds, [100])
  const ben = r.participant(BEN)!
  assert.equal(ben.hasVideo, false)
  assert.equal(ben.sharing, false)
  assert.equal(r.bySourceId(205)?.id, ANNA)
  assert.equal(r.bySourceId(10)?.id, BEN)
})

test('Abgebildete Endpunkte zählen nicht für Ströme und Stummschaltung', () => {
  const r = newRoster()
  const p = inCall(ANNA, 'Anna', {}, streams([['audio', 10, 'sendrecv']]))
  ;(p.endpoints as Record<string, any>)['ep-phone'] = {
    participantId: 'leg-phone',
    mappedTo: 'ep-b2',
    call: { mediaStreams: streams([['video', 99, 'sendrecv'], ['audio', 98, 'sendrecv', true]]) }
  }
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: p } })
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
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: server, [BEN]: self, [GAST]: mixed } })
  assert.deepEqual([r.participant(ANNA)!.serverMuted, r.participant(ANNA)!.muted], [true, true])
  assert.deepEqual([r.participant(BEN)!.serverMuted, r.participant(BEN)!.muted], [false, true])
  assert.deepEqual([r.participant(GAST)!.serverMuted, r.participant(GAST)!.muted], [false, false])
})

test('Handzeichen und Spotlight aus den veröffentlichten Zuständen', () => {
  const r = newRoster()
  const anna = inCall(ANNA, 'Anna', {
    publishedStates: [{ stateType: 'raiseHands', stateId: 'state-1', typeRank: 2, content: { skinTone: 'medium' } }]
  })
  const ben = inCall(BEN, 'Ben', { publishedStates: [{ stateType: 'spotlight', stateId: 'state-2', typeRank: 1, content: '{}' }] })
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: anna, [BEN]: ben } })
  const a = r.participant(ANNA)!
  assert.equal(a.handRaised, true)
  assert.equal(a.handRank, 2)
  assert.equal(a.handStateId, 'state-1')
  assert.deepEqual(a.publishedStates[0].content, { skinTone: 'medium' })
  assert.equal(a.spotlighted, false)
  const b = r.participant(BEN)!
  assert.equal(b.handRaised, false)
  assert.equal(b.spotlighted, true)
  // Hand gesenkt: Zustand fehlt im nächsten Delta
  r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [ANNA]: { ...inCall(ANNA, 'Anna'), version: 2 } } })
  assert.equal(r.participant(ANNA)!.handRaised, false)
})

test('Eigener Zustand: Wartebereich, Einlass, Stummschaltung durch andere, eigene Hand', () => {
  const r = newRoster()
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [SELF]: inLobby(SELF, 'Ich') } })
  assert.deepEqual([r.self()?.inLobby, r.self()?.inCall], [true, false])
  assert.equal(r.lobby().length, 0)
  const admitted = inCall(SELF, 'Ich', {
    version: 2,
    meetingRole: 'presenter',
    publishedStates: [{ stateType: 'raiseHands', stateId: 'own-hand', typeRank: 1, content: {} }]
  }, streams([['audio', 10, 'sendrecv', true]]))
  assert.equal(r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [SELF]: admitted } }), true)
  const me = r.self()!
  assert.deepEqual([me.inLobby, me.inCall, me.serverMuted, me.meetingRole, me.handRaised, me.handStateId], [false, true, true, 'presenter', true, 'own-hand'])
})

test('Eigenes Gerät im Wartebereich, während ein anderes schon im Anruf ist', () => {
  const r = newRoster()
  const me = inCall(SELF, 'Ich', {}, streams([['audio', 10, 'sendrecv']]), 'ep-other')
  ;(me.endpoints as Record<string, any>)['ep-other'].participantId = 'leg-other'
  ;(me.endpoints as Record<string, any>)['ep-a1'] = { participantId: 'leg-a1', lobby: { mediaStreams: [] } }
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [SELF]: me } })
  assert.equal(r.self()?.inLobby, true)
  assert.equal(r.self()?.inCall, false)
  // Ohne bekannte eigene IDs gilt der Teilnehmer als Ganzes
  const loose = new Roster({ selfMri: SELF })
  loose.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [SELF]: me } })
  assert.equal(loose.self()?.inLobby, false)
})

test('Gesprächszustand aus conversationUpdate, ältere Nummern zählen nicht', () => {
  const r = newRoster()
  const update = {
    sequenceNumber: 3,
    subject: 'Wochenrunde',
    conversationController: 'https://conv.example.test/controller',
    links: { admit: 'https://conv.example.test/admit', admitAll: 'https://conv.example.test/admitAll', mute: 'https://conv.example.test/mute' },
    state: { isMultiParty: true, isHostless: false, conversationType: 'scheduledMeeting' },
    activeModalities: { groupChat: { threadId: '19:meeting_example@thread.v2', messageId: '0' } },
    meetingStates: { aiInterpreter: { value: { isPaused: false }, sequenceNumber: 1 } },
    roster: { type: 'Delta', sequenceNumber: 4, participants: { [ANNA]: inCall(ANNA, 'Anna') } }
  }
  assert.equal(r.applyConversationUpdate(update), true)
  const c = r.conversation()
  assert.equal(c.isMultiParty, true)
  assert.equal(c.conversationType, 'scheduledMeeting')
  assert.equal(c.subject, 'Wochenrunde')
  assert.equal(c.threadId, '19:meeting_example@thread.v2')
  assert.equal(c.links.admit, 'https://conv.example.test/admit')
  assert.equal(c.links.conversationController, 'https://conv.example.test/controller')
  assert.ok(c.meetingStates?.aiInterpreter)
  assert.equal(r.participants().length, 1)
  // Wiederholung ändert nichts, ältere Nummer wird verworfen
  assert.equal(r.applyConversationUpdate(update), false)
  assert.equal(r.applyConversationUpdate({ ...update, sequenceNumber: 2, subject: 'Alt', roster: undefined }), false)
  assert.equal(r.conversation().subject, 'Wochenrunde')
})

test('Aufnahme, Transkription und Compliance-Aufnahme über Bot-Metadaten', () => {
  const r = newRoster()
  assert.deepEqual(r.recording(), { recording: false, transcribing: false, compliance: false, complianceBannerText: undefined })
  const bot = inCall(BOT, 'Recorder', {}, streams([['audio', 50, 'recvonly']]))
  ;(bot.endpoints as Record<string, any>)['ep-e5'].endpointMetadata = {
    __platform: { ui: { hidden: true } },
    processingModes: { recording: { state: 'Active', userId: ANNA }, realTimeTranscript: { state: 'Active' }, closedCaptions: { state: 'Inactive' } }
  }
  r.applyFull({ type: 'Delta', sequenceNumber: 1, participants: { [ANNA]: inCall(ANNA, 'Anna'), [BOT]: bot } })
  assert.deepEqual(r.recording(), { recording: true, transcribing: true, compliance: false, complianceBannerText: undefined })
  // Der Bot ist versteckt
  assert.deepEqual(
    r.participants().map((p) => p.id),
    [ANNA]
  )
  assert.equal(r.participants({ includeHidden: true }).length, 2)
  // Aufnahme beendet: Bot geht
  r.applyDelta({ type: 'Delta', sequenceNumber: 2, participants: { [BOT]: { state: 'inactive', version: 2, details: { id: BOT } } } })
  assert.equal(r.recording().recording, false)
  // Compliance-Bot mit Metadaten als JSON-Text, Bannertext aus dem conversationUpdate
  const cr = inCall(BOT, 'Compliance', { version: 3 })
  ;(cr.endpoints as Record<string, any>)['ep-e5'].endpointMetadata = JSON.stringify({ __platform: { recording: { compliance: { state: 'Active', targets: {} } } } })
  r.applyDelta({ type: 'Delta', sequenceNumber: 3, participants: { [BOT]: cr } })
  r.applyConversationUpdate({ sequenceNumber: 1, links: {}, complianceRecordingContent: { customBannerContent: { customBannerText: 'Dieser Anruf wird aufgezeichnet.' } } })
  assert.deepEqual(r.recording(), { recording: false, transcribing: false, compliance: true, complianceBannerText: 'Dieser Anruf wird aufgezeichnet.' })
})

test('Breakout-Angaben aus localParticipantUpdate', () => {
  const r = newRoster()
  assert.equal(r.applyLocalParticipantUpdate({ sequenceNumber: 2, breakoutDetails: { assignments: ['raum-1'] } }), true)
  assert.deepEqual(r.conversation().breakoutDetails, { assignments: ['raum-1'] })
  assert.equal(r.applyLocalParticipantUpdate({ sequenceNumber: 1, breakoutDetails: {} }), false)
  assert.equal(r.applyLocalParticipantUpdate({ sequenceNumber: 3, breakoutDetails: { assignments: ['raum-1'] } }), false)
  // Ohne breakoutDetails setzt Teams sie zurück
  assert.equal(r.applyLocalParticipantUpdate({ sequenceNumber: 4 }), true)
  assert.deepEqual(r.conversation().breakoutDetails, {})
})

const FROM: CallFrom = { id: SELF, displayName: 'Ich', endpointId: 'ep-a1', participantId: 'leg-a1', languageId: 'de-de' }
const FROM_JSON = { id: SELF, displayName: 'Ich', endpointId: 'ep-a1', participantId: 'leg-a1', languageId: 'de-de' }

test('Body zum Heben und Senken der Hand', () => {
  assert.deepEqual(publishHandBody(FROM, 1), {
    from: FROM_JSON,
    publishedState: { content: {}, level: 'user', stateType: 'raiseHands', sequenceNumber: 1 }
  })
  assert.deepEqual(publishHandBody(FROM, 2, 'dark').publishedState, { content: { skinTone: 'dark' }, level: 'user', stateType: 'raiseHands', sequenceNumber: 2 })
  assert.deepEqual(removeHandBody(FROM, 3, 'state-1'), { from: FROM_JSON, sequenceNumber: 3, scope: 'specified', stateIds: ['state-1'] })
  assert.deepEqual(lowerAllHandsBody(FROM, 4), { from: FROM_JSON, sequenceNumber: 4, scope: 'all', stateType: 'raiseHands' })
})

test('Zustand für bestimmte Personen oder alle veröffentlichen', () => {
  const spot = publishStateBody(FROM, { stateType: 'spotlight', sequenceNumber: 5, to: [ANNA] })
  assert.equal(spot.scope, 'specified')
  assert.deepEqual(spot.to, [{ id: ANNA }])
  assert.equal(publishStateBody(FROM, { stateType: 'spotlight', sequenceNumber: 6, forEveryone: true }).scope, 'all')
})

test('Body für eine Reaktion', () => {
  const body = reactionBody(FROM, { name: 'like', operationId: 'op-1', statusUrl: 'https://trouter.example.test/callAgent/x/op-1/conversation/sendMessageStatus/' })
  assert.deepEqual(body, {
    from: FROM_JSON,
    messageContent: [
      {
        operationId: 'op-1',
        payload: { values: [{ id: 'like', name: 'like', count: 1, attributes: {} }] },
        scope: 'all',
        to: [],
        type: 'Reaction',
        links: { sendMessageStatus: 'https://trouter.example.test/callAgent/x/op-1/conversation/sendMessageStatus/' }
      }
    ]
  })
  const plain = reactionBody({ ...FROM, languageId: undefined }, { name: 'heart', operationId: 'op-2', skinTone: 'light' })
  assert.equal(plain.from.languageId, '')
  assert.equal((plain.messageContent[0] as any).links, undefined)
  assert.deepEqual((plain.messageContent[0] as any).payload.values[0].attributes, { skinTone: 'light' })
})

test('Bodies zum Einlassen und Stummschalten anderer', () => {
  assert.deepEqual(admitBody(FROM, [{ id: GAST, displayName: 'Gast' }], { admitSuccess: 'https://cb.example.test/ok', admitFailure: 'https://cb.example.test/fail' }, 'cause-1'), {
    participants: { from: FROM_JSON, to: [{ id: GAST, displayName: 'Gast' }] },
    links: { admitFailure: 'https://cb.example.test/fail', admitSuccess: 'https://cb.example.test/ok' },
    debugContent: { causeId: 'cause-1' }
  })
  assert.deepEqual(admitAllBody(FROM, 'op-9', 'https://cb.example.test/all'), {
    participants: { from: FROM_JSON },
    links: { admitAllStatus: 'https://cb.example.test/all' },
    operationId: 'op-9',
    debugContent: { causeId: 'op-9' }
  })
  assert.deepEqual(muteOthersBody(FROM, [ANNA, BEN]), {
    from: FROM_JSON,
    scope: 'specified',
    muteParticipants: [{ id: ANNA }, { id: BEN }],
    mediaTypes: ['audio']
  })
  assert.deepEqual(muteOthersBody(FROM, 'all'), { from: FROM_JSON, scope: 'all', muteParticipants: [], mediaTypes: ['audio'] })
})
