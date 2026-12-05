import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateRawSync, deflateSync } from 'node:zlib'
import {
  CALL_PATHS,
  CONVERSATION_PATHS,
  END_CANCEL,
  END_DECLINE,
  END_LOCAL_HANGUP,
  ENDPOINT_CAPABILITIES,
  NGC_CONTENT_TYPE,
  acceptanceAckBody,
  acceptanceBody,
  attachBody,
  callEndBody,
  callbackKind,
  callbackUrl,
  conversationKeepAliveBody,
  decodePush,
  joinBody,
  leaveBody,
  parseCallEnd,
  parseIncoming,
  parseMeetingLink,
  progressBody,
  renegotiationAnswerBody,
  renegotiationBody,
  renegotiationRejectBody,
  requestHeaders,
  sessionOfUrl,
  startCallBody,
  type LocalParticipant
} from '../src/main/calling/ngc.ts'

// Ausgedachte Adressen und IDs
const SURL = 'https://trouter.example-01.teams.microsoft.com/v4/f/TESTSURL/'
const SESSION = '00000000-0000-4000-8000-0000000000aa'
const SELF: LocalParticipant = {
  id: '8:orgid:00000000-0000-0000-0000-0000000000a1',
  displayName: 'Erika Beispiel',
  endpointId: '00000000-0000-4000-8000-0000000000e1',
  participantId: '00000000-0000-4000-8000-0000000000f1',
  languageId: 'de-DE'
}
const PEER = '8:orgid:00000000-0000-0000-0000-0000000000b2'
const CONTROLLER = 'https://api.flightproxy.teams.microsoft.com/api/v2/ep/conv-test/controller'

function allStrings(o: unknown, out: string[] = []): string[] {
  if (typeof o === 'string') out.push(o)
  else if (o && typeof o === 'object') for (const v of Object.values(o)) allStrings(v, out)
  return out
}

function callbacks(o: unknown): string[] {
  return allStrings(o).filter((s) => s.includes('/callAgent/'))
}

test('Rückruf-Adresse: surl mit oder ohne Schrägstrich, eigene 8 Hex-Zeichen je Adresse', () => {
  assert.equal(callbackUrl(SURL, SESSION, CALL_PATHS.end, 'abcd0123'), `${SURL}callAgent/${SESSION}/abcd0123/call/end/`)
  assert.equal(callbackUrl(SURL.slice(0, -1), SESSION, CALL_PATHS.end, 'abcd0123'), `${SURL}callAgent/${SESSION}/abcd0123/call/end/`)
  const a = callbackUrl(SURL, SESSION, CALL_PATHS.progress)
  const b = callbackUrl(SURL, SESSION, CALL_PATHS.progress)
  assert.match(a, /\/callAgent\/[^/]+\/[0-9a-f]{8}\/call\/progress\/$/)
  assert.notEqual(a, b)
})

test('Sitzung aus der Rückruf-Adresse, auch als reiner Pfad und kodiert', () => {
  assert.equal(sessionOfUrl(callbackUrl(SURL, SESSION, CALL_PATHS.acceptance)), SESSION)
  assert.equal(sessionOfUrl(`/v4/f/TESTSURL/callAgent/${SESSION}/0badf00d/conversation/rosterUpdate/?x=1`), SESSION)
  assert.equal(sessionOfUrl('/v4/f/TESTSURL/callAgent/a%20b/0badf00d/call/end/'), 'a b')
  assert.equal(sessionOfUrl('/v4/f/TESTSURL/messaging'), undefined)
  assert.equal(sessionOfUrl(undefined), undefined)
})

test('Art des Rückrufs: Schlüssel im Körper vor dem Pfad, sonst der Pfad', () => {
  const end = callbackUrl(SURL, SESSION, CALL_PATHS.end)
  assert.equal(callbackKind(end, { callEnd: { code: 487 } }), 'callEnd')
  // Der Körper entscheidet, auch wenn der Pfad etwas anderes sagt
  assert.equal(callbackKind(callbackUrl(SURL, SESSION, CALL_PATHS.acceptance), { callAcceptanceAcknowledgement: {} }), 'callAcceptanceAcknowledgement')
  assert.equal(callbackKind(`${callbackUrl(SURL, SESSION, CONVERSATION_PATHS.rosterUpdate)}?seq=3`, { participants: {} }), 'rosterUpdate')
  assert.equal(callbackKind(callbackUrl(SURL, SESSION, CONVERSATION_PATHS.conversationUpdate), { sequenceNumber: 4 }), 'conversationUpdate')
  assert.equal(callbackKind(callbackUrl(SURL, SESSION, CALL_PATHS.dominantSpeakerInfo), {}), 'dominantSpeakerInfo')
  assert.equal(callbackKind(callbackUrl(SURL, SESSION, CALL_PATHS.controlVideoStreaming), undefined), 'controlVideoStreaming')
  assert.equal(callbackKind(end, {}), 'unknown')
  assert.equal(callbackKind(undefined, null), 'unknown')
})

test('Kopfzeilen: Token, Anruf-ID als Chain-ID, neue Message-ID je Anfrage, JSON nur mit Körper', () => {
  const h1 = requestHeaders({ skypeToken: 'TOKEN-PLATZHALTER', callId: 'call-1', client: 'SkypeSpaces/test' })
  const h2 = requestHeaders({ skypeToken: 'TOKEN-PLATZHALTER', callId: 'call-1', client: 'SkypeSpaces/test', json: false })
  assert.equal(h1['X-Skypetoken'], 'TOKEN-PLATZHALTER')
  assert.equal(h1['X-Microsoft-Skype-Chain-ID'], 'call-1')
  assert.equal(h1['X-Microsoft-Skype-Client'], 'SkypeSpaces/test')
  assert.equal(h1['Content-Type'], 'application/json')
  assert.equal(h2['Content-Type'], undefined)
  assert.notEqual(h1['X-Microsoft-Skype-Message-ID'], h2['X-Microsoft-Skype-Message-ID'])
})

test('Neuer Anruf: Empfänger, Angebot, Fähigkeiten und alle Rückrufe auf der eigenen Sitzung', () => {
  const body: any = startCallBody({
    surl: SURL,
    session: SESSION,
    from: SELF,
    sdp: 'v=0 angebot',
    modalities: ['Audio', 'Video'],
    muted: true,
    to: [{ id: PEER, displayName: 'Max Muster' }, { id: '8:orgid:00000000-0000-0000-0000-0000000000c3' }]
  })
  assert.deepEqual(body.participants.to, [{ id: PEER, displayName: 'Max Muster' }, { id: '8:orgid:00000000-0000-0000-0000-0000000000c3' }])
  assert.equal(body.participants.from.endpointId, SELF.endpointId)
  assert.deepEqual(body.callInvitation.mediaContent, { contentType: NGC_CONTENT_TYPE, blob: 'v=0 angebot' })
  assert.deepEqual(body.callInvitation.callModalities, ['Audio', 'Video'])
  assert.equal(body.endpointCapabilities, ENDPOINT_CAPABILITIES)
  assert.deepEqual(body.endpointState, { endpointStateSequenceNumber: 0, state: { isMuted: true } })
  assert.equal(body.conversationRequest.suppressDialout, false)
  assert.deepEqual(Object.keys(body.callInvitation.links).sort(), ['acceptance', 'end', 'mediaAnswer', 'progress', 'redirection'])
  assert.match(body.callInvitation.links.acceptance, /\/call\/acceptance\/$/)
  assert.match(body.conversationRequest.roster.rosterUpdate, /\/conversation\/rosterUpdate\/$/)
  const urls = callbacks(body)
  assert.ok(urls.length >= 15)
  for (const u of urls) {
    assert.ok(u.startsWith(`${SURL}callAgent/${SESSION}/`), u)
    assert.equal(sessionOfUrl(u), SESSION)
  }
  // Jede Adresse eigene Zufallszeichen
  assert.equal(new Set(urls).size, urls.length)
})

test('Ohne Stummschaltung kein state im endpointState', () => {
  const body: any = startCallBody({ surl: SURL, session: SESSION, from: SELF, sdp: 'x', modalities: ['Audio'], to: [{ id: PEER }] })
  assert.deepEqual(body.endpointState, { endpointStateSequenceNumber: 0 })
  assert.equal(body.groupChat, null)
  assert.equal(body.meetingInfo, null)
})

test('Beitritt: ohne Empfänger, ohne Anwahl, meetingData nur wenn angegeben', () => {
  const base = { surl: SURL, session: SESSION, from: SELF, sdp: 'x', modalities: ['Audio' as const] }
  const plain: any = joinBody({ ...base, groupChat: { threadId: '19:test-thread@thread.v2', messageId: null }, meetingInfo: { tenantId: 't-1', organizerId: 'o-1' } })
  assert.equal(plain.participants.to, undefined)
  assert.equal(plain.conversationRequest.suppressDialout, true)
  assert.deepEqual(plain.groupChat, { threadId: '19:test-thread@thread.v2', messageId: null })
  assert.deepEqual(plain.meetingInfo, { tenantId: 't-1', organizerId: 'o-1' })
  assert.equal('meetingData' in plain, false)
  const withCode: any = joinBody({ ...base, meetingData: { meetingCode: '1234567890', passcode: 'abc' } })
  assert.deepEqual(withCode.meetingData, { meetingCode: '1234567890', passcode: 'abc' })
  for (const u of callbacks(plain)) assert.equal(sessionOfUrl(u), SESSION)
})

test('attach: Angebot anfordern nach Bedarf, join an den conversationController, end-Rückruf', () => {
  const body: any = attachBody({ surl: SURL, session: SESSION, from: SELF, conversationController: CONTROLLER, requireMediaContent: true })
  assert.equal(body.attach.requireMediaContent, true)
  assert.match(body.attach.links.end, /\/callAgent\/.+\/call\/end\/$/)
  assert.equal(body.additionalActions[0].name, 'join')
  assert.equal(body.additionalActions[0].url, CONTROLLER)
  assert.equal(body.additionalActions[0].waitForResponse, true)
  assert.equal(body.additionalActions[0].input.participants.from.participantId, SELF.participantId)
})

test('progress, Annahme und Bestätigung der Annahme', () => {
  assert.deepEqual(progressBody(SELF), { callProgress: { sender: { ...SELF }, status: 'ringing', phrase: 'ringing' } })
  const acc: any = acceptanceBody({ surl: SURL, session: SESSION, from: SELF, sdp: 'v=0 antwort', modalities: ['Audio'] })
  assert.equal(acc.callAcceptance.mediaContent.blob, 'v=0 antwort')
  assert.deepEqual(acc.callAcceptance.acceptedCallModalities, ['Audio'])
  assert.ok(acc.callAcceptance.links.mediaRenegotiation.includes(`/callAgent/${SESSION}/`))
  const ack: any = acceptanceAckBody(SURL, SESSION)
  assert.match(ack.callAcceptanceAcknowledgement.links.mediaRenegotiation, /\/call\/mediaRenegotiation\/$/)
  assert.match(ack.callAcceptanceAcknowledgement.links.transfer, /\/call\/transfer\/$/)
})

test('Auflegen, Abbrechen und Ablehnen tragen die richtigen Codes', () => {
  assert.equal((leaveBody(SELF, END_LOCAL_HANGUP) as any).callTransactionEnd.code, 0)
  const cancel: any = leaveBody(SELF, END_CANCEL)
  assert.equal(cancel.callTransactionEnd.code, 487)
  assert.equal(cancel.conversationTransactionEnd.code, 0)
  assert.equal(cancel.participants.from.id, SELF.id)
  assert.deepEqual(callEndBody(END_DECLINE), { callEnd: { code: 603, subCode: 0, phrase: 'CallEndReasonLocalUserInitiated', resultCategories: ['Success'] } })
})

test('Neues eigenes Angebot: mediaAnswer und rejection teilen die Zufallszeichen', () => {
  const body: any = renegotiationBody(SURL, SESSION, SELF, 'v=0 neu', ['Audio', 'Video'])
  const { mediaAnswer, rejection } = body.mediaNegotiation.links
  assert.match(mediaAnswer, /\/call\/mediaAnswer\/$/)
  assert.match(rejection, /\/call\/rejection\/$/)
  assert.equal(mediaAnswer.replace('/call/mediaAnswer/', ''), rejection.replace('/call/rejection/', ''))
  assert.deepEqual(body.mediaNegotiation.callModalities, ['Audio', 'Video'])
  const answer: any = renegotiationAnswerBody(SURL, SESSION, SELF, 'v=0 antwort', 'call-1')
  assert.equal(answer.mediaAnswer.mediaContent.blob, 'v=0 antwort')
  assert.deepEqual(answer.debugContent, { callId: 'call-1', endpointId: SELF.endpointId })
  assert.deepEqual(renegotiationRejectBody(SELF, { code: 491, subCode: 0, phrase: 'RenegotiationRejected' }), {
    mediaNegotiationFailure: { sender: { ...SELF }, code: 491, subCode: 0, phrase: 'RenegotiationRejected' }
  })
})

test('Keepalive der Unterhaltung nennt alle Rückrufe der Unterhaltung erneut', () => {
  const body: any = conversationKeepAliveBody(SURL, SESSION, SELF)
  assert.deepEqual(Object.keys(body.links).sort(), Object.keys(CONVERSATION_PATHS).sort())
  for (const u of callbacks(body)) assert.equal(sessionOfUrl(u), SESSION)
})

// ---------- eingehende Anrufe ----------

const OFFER_VIDEO = ['v=0', 'm=audio 50010 RTP/SAVP 111', 'a=sendrecv', 'a=label:main-audio', 'm=video 50020 RTP/SAVP 108', 'a=sendrecv', 'a=label:main-video', ''].join('\r\n')

function payload(extra: Record<string, any> = {}, notification: Record<string, any> = {}) {
  return {
    callNotification: {
      from: { id: PEER, displayName: 'Max Muster' },
      to: { participantId: 'leg-0001' },
      links: { attach: 'https://api.flightproxy.teams.microsoft.com/api/v2/ep/attach-test' },
      mediaContent: { blob: OFFER_VIDEO, contentType: NGC_CONTENT_TYPE },
      routingTimeout: '00:00:45',
      ...notification
    },
    conversationInvitation: { conversationController: CONTROLLER, isMultiParty: false },
    debugContent: { callId: 'call-incoming-1', participantId: 'leg-0001' },
    ...extra
  }
}

test('Push entpacken: gp als Base64-JSON, als JSON-Text oder Objekt, cp als zlib oder roh komprimiert', () => {
  const p = payload()
  const json = JSON.stringify(p)
  assert.deepEqual(decodePush({ evt: 107, gp: Buffer.from(json).toString('base64') }), p)
  assert.deepEqual(decodePush({ evt: 107, gp: json }), p)
  assert.deepEqual(decodePush({ evt: 107, gp: p }), p)
  assert.deepEqual(decodePush({ evt: 107, cp: deflateSync(json).toString('base64') }), p)
  assert.deepEqual(decodePush({ evt: 107, cp: deflateRawSync(json).toString('base64') }), p)
})

test('Push ohne lesbaren Inhalt: null statt Ausnahme', () => {
  assert.equal(decodePush(null), null)
  assert.equal(decodePush('text'), null)
  assert.equal(decodePush({ evt: 107 }), null)
  assert.equal(decodePush({ evt: 107, gp: '%%%kein json%%%' }), null)
  assert.equal(decodePush({ evt: 107, cp: Buffer.from('nicht komprimiert').toString('base64') }), null)
})

test('Eingehender Anruf: Anrufer, eigene Teilnehmer-ID, Adressen, Angebot und Klingeldauer', () => {
  const inv = parseIncoming(payload({ groupChat: { threadId: '19:test-thread@thread.v2', messageId: '1700000000000' } }))
  assert.ok(inv)
  assert.equal(inv.callId, 'call-incoming-1')
  assert.equal(inv.callerId, PEER)
  assert.equal(inv.callerName, 'Max Muster')
  assert.equal(inv.ownParticipantId, 'leg-0001')
  assert.equal(inv.attachUrl, 'https://api.flightproxy.teams.microsoft.com/api/v2/ep/attach-test')
  assert.equal(inv.conversationController, CONTROLLER)
  assert.equal(inv.multiParty, false)
  assert.equal(inv.offer, OFFER_VIDEO)
  assert.equal(inv.ringFor, 45_000)
  assert.equal(inv.meeting, false)
  assert.deepEqual(inv.groupChat, { threadId: '19:test-thread@thread.v2', messageId: '1700000000000' })
})

test('Video aus callModalities, sonst aus dem Angebot', () => {
  assert.equal(parseIncoming(payload({}, { callModalities: ['Audio'] }))?.video, false)
  assert.equal(parseIncoming(payload({}, { callModalities: ['Audio', 'Video'] }))?.video, true)
  const audioOnly = OFFER_VIDEO.replace('m=video 50020', 'm=video 0')
  assert.equal(parseIncoming(payload({}, { mediaContent: { blob: audioOnly } }))?.video, false)
  assert.equal(parseIncoming(payload({}, { mediaContent: undefined }))?.video, false)
})

// Im Dialekt sdp-ngc steht die Richtung vor a=label (siehe test/fixtures/calling/service-p2p-answer.sdp). Die
// Richtung zählt nur im eigenen m-Abschnitt, nicht die des folgenden (meist x-data).
test('Video-Angebot im Dialekt sdp-ngc (Richtung vor a=label) gilt als Video', () => {
  assert.equal(parseIncoming(payload())?.video, true)
})

test('Audio-Angebot mit inaktivem Video und folgendem Datenkanal gilt nicht als Video', () => {
  const offer = [
    'v=0',
    'm=audio 50010 RTP/SAVP 111',
    'a=sendrecv',
    'a=label:main-audio',
    'm=video 50010 RTP/SAVP 108',
    'a=inactive',
    'a=label:main-video',
    'm=x-data 50010 RTP/SAVP 127',
    'a=sendrecv',
    'a=label:data',
    ''
  ].join('\r\n')
  assert.equal(parseIncoming(payload({}, { mediaContent: { blob: offer } }))?.video, false)
})

test('Eingehender Anruf ohne attach oder conversationController: null', () => {
  assert.equal(parseIncoming(payload({}, { links: {} })), null)
  assert.equal(parseIncoming({ callNotification: payload().callNotification }), null)
  assert.equal(parseIncoming(null), null)
})

test('Besprechung und Gruppe werden erkannt, Klingeldauer nur im Format hh:mm:ss', () => {
  const inv = parseIncoming({ ...payload({}, { routingTimeout: '45' }), meetingInfo: {}, conversationInvitation: { conversationController: CONTROLLER, isMultiParty: true } })
  assert.equal(inv?.meeting, true)
  assert.equal(inv?.multiParty, true)
  assert.equal(inv?.ringFor, undefined)
  assert.equal(parseIncoming(payload({}, { routingTimeout: '00:01:30.5' }))?.ringFor, 90_000)
})

test('Ende des Anrufs: Code, Unter-Code, Grund und anderswo angenommen', () => {
  assert.deepEqual(parseCallEnd({ callEnd: { code: 487, subCode: 10003, phrase: 'Cancelled' } }), { code: 487, subCode: 10003, phrase: 'Cancelled', acceptedElsewhere: false })
  assert.equal(parseCallEnd({ callEnd: { code: 0, acceptedElsewhereBy: { id: SELF.id } } }).acceptedElsewhere, true)
  assert.equal(parseCallEnd({ conversationEnd: { code: '410' } }).code, 410)
  assert.equal(parseCallEnd({ code: 603 }).code, 603)
  assert.deepEqual(parseCallEnd(undefined), { code: 0, subCode: undefined, phrase: undefined, acceptedElsewhere: false })
})

// ---------- Besprechungslinks ----------

test('Besprechungslink meetup-join: Thread, Nachricht, Mandant und Organisator', () => {
  const ctx = encodeURIComponent(JSON.stringify({ Tid: '00000000-0000-0000-0000-000000000001', Oid: '00000000-0000-0000-0000-0000000000b2' }))
  const link = `https://teams.microsoft.com/l/meetup-join/19%3ameeting_TESTMEETING%40thread.v2/0?context=${ctx}`
  assert.deepEqual(parseMeetingLink(link), {
    threadId: '19:meeting_TESTMEETING@thread.v2',
    messageId: '0',
    tenantId: '00000000-0000-0000-0000-000000000001',
    organizerId: '00000000-0000-0000-0000-0000000000b2'
  })
})

test('Besprechungslink ohne oder mit kaputtem context: nur Thread und Nachricht', () => {
  const link = parseMeetingLink('https://teams.microsoft.com/l/meetup-join/19%3ameeting_TESTMEETING%40thread.v2/1700000000000?context=%7Bkaputt')
  assert.equal(link?.threadId, '19:meeting_TESTMEETING@thread.v2')
  assert.equal(link?.messageId, '1700000000000')
  assert.equal(link?.tenantId, undefined)
})

test('Besprechungslink /meet/<Code>?p=<Kennwort>', () => {
  const raw = 'https://teams.microsoft.com/meet/1234567890123?p=TestPass'
  assert.deepEqual(parseMeetingLink(raw), { meetingData: { meetingUrl: raw, meetingCode: '1234567890123', passcode: 'TestPass' } })
  assert.equal(parseMeetingLink('https://teams.microsoft.com/meet/1234567890123')?.meetingData?.passcode, undefined)
})

test('Kein Besprechungslink: null', () => {
  assert.equal(parseMeetingLink('kein link'), null)
  assert.equal(parseMeetingLink('https://teams.microsoft.com/l/chat/19:abc@thread.v2/0'), null)
})

test('Besprechungslink mit kaputter Prozent-Kodierung: null statt Ausnahme', () => {
  assert.equal(parseMeetingLink('https://teams.microsoft.com/l/meetup-join/19%3ameeting_%E0%A4%A@thread.v2/0'), null)
})
