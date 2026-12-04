/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { parseRealtimeFrame } from '../src/main/engine/realtime.ts'
import {
  authenticateFrame,
  Backoff,
  connectExpiry,
  connectQuery,
  decodeBody,
  eventFrame,
  handshakeUrl,
  parseFrame,
  parseHandshake,
  parseTrouterInfo,
  realtimePayload,
  registrationBody,
  requestTopic,
  responseFrame,
  websocketUrl
} from '../src/main/engine/trouter.ts'

const INFO = {
  socketio: 'https://pub-ent-xx-01-t.trouter.teams.microsoft.com:443/',
  surl: 'https://pub-ent-xx-01-t.trouter.teams.microsoft.com:3443/v4/f/AbC/',
  ccid: 'cc1',
  connectparams: { sr: 'a', issuer: 'prod-2', sp: 'connect', se: '1764000000', st: '1763990000', sig: 'x+y/z' }
}

test('Antwort von /v4/a: Adressen nur bei Microsoft', () => {
  const info = parseTrouterInfo(INFO)
  assert.equal(info?.surl, INFO.surl)
  assert.equal(info?.connectparams.sig, 'x+y/z')
  assert.equal(parseTrouterInfo({ ...INFO, socketio: 'https://trouter.example.com/' }), null)
  assert.equal(parseTrouterInfo({ ...INFO, surl: 'http://x.trouter.teams.microsoft.com/v4/f/a/' }), null)
  assert.equal(parseTrouterInfo({ ...INFO, connectparams: undefined }), null)
  assert.equal(parseTrouterInfo('kaputt'), null)
  // Ohne Schrägstrich am Ende ergänzt
  assert.equal(parseTrouterInfo({ ...INFO, socketio: 'https://a.trouter.teams.microsoft.com' })?.socketio, 'https://a.trouter.teams.microsoft.com/')
})

test('Ablauf der connectparams in ms', () => {
  assert.equal(connectExpiry(parseTrouterInfo(INFO)!), 1764000000_000)
  assert.equal(connectExpiry(parseTrouterInfo({ ...INFO, connectparams: { se: '1764000000000' } })!), 1764000000000)
  assert.equal(connectExpiry(parseTrouterInfo({ ...INFO, connectparams: {} })!), undefined)
})

test('Abfrage für Handshake und WebSocket', () => {
  const info = parseTrouterInfo(INFO)!
  const q = connectQuery(info, 'ep-1', '49/1', '100_1')
  const p = new URLSearchParams(q)
  assert.equal(p.get('v'), 'v4')
  assert.equal(p.get('sig'), 'x+y/z')
  assert.equal(p.get('epid'), 'ep-1')
  assert.equal(p.get('ccid'), 'cc1')
  assert.equal(p.get('auth'), 'true')
  assert.equal(p.get('con_num'), '100_1')
  assert.equal(JSON.parse(p.get('tc')!).v, '49/1')
  assert.ok(handshakeUrl(info, q).startsWith('https://pub-ent-xx-01-t.trouter.teams.microsoft.com:443/socket.io/1/?v=v4&'))
  assert.ok(websocketUrl(info, 'sid-9', q).startsWith('wss://pub-ent-xx-01-t.trouter.teams.microsoft.com:443/socket.io/1/websocket/sid-9?v=v4&'))
})

test('Handshake-Antwort', () => {
  assert.deepEqual(parseHandshake('abc-123:180:180:websocket,xhr-polling'), { sessionId: 'abc-123', heartbeatS: 180, closeS: 180 })
  assert.equal(parseHandshake('abc:1:1:xhr-polling'), null)
  assert.equal(parseHandshake('<html>'), null)
  assert.equal(parseHandshake(''), null)
})

test('Frames zerlegen', () => {
  assert.deepEqual(parseFrame('1::'), { type: 'connect' })
  assert.deepEqual(parseFrame('2::'), { type: 'heartbeat' })
  assert.deepEqual(parseFrame('0::'), { type: 'disconnect' })
  assert.deepEqual(parseFrame('6:::3+["pong"]'), { type: 'ack', id: '3', data: ['pong'] })
  assert.deepEqual(parseFrame('5:::{"name":"trouter.message_loss","args":[{}]}'), { type: 'event', name: 'trouter.message_loss', args: [{}], ack: undefined })
  assert.deepEqual(parseFrame('5:4+::{"name":"x"}'), { type: 'event', name: 'x', args: [], ack: '4' })
  const r = parseFrame('3:::{"id":12,"method":"POST","url":"/v4/f/a/messaging","body":"{}"}')
  assert.equal(r.type, 'request')
  assert.equal(r.type === 'request' && r.request.id, 12)
  assert.deepEqual(parseFrame('3:::kaputt'), { type: 'other' })
  assert.deepEqual(parseFrame('hallo'), { type: 'other' })
})

test('Antwort auf eine Anfrage wie die Web-App', () => {
  const f = responseFrame({ id: 7, headers: { 'ms-cv': 'abc.1', 'Trouter-Request': '{"id":"r"}' } }, 200, 3)
  assert.ok(f.startsWith('3:::'))
  const o = JSON.parse(f.slice(4))
  assert.deepEqual(o, { id: 7, status: 200, headers: { 'MS-CV': 'abc.1.0', 'trouter-request': '{"id":"r"}', 'trouter-client': '{"cd":3}' }, body: '' })
})

test('Anmelde- und Ping-Frame', () => {
  const a = authenticateFrame('TOKEN', { sig: 's' })
  assert.ok(a.startsWith('5:::'))
  const o = JSON.parse(a.slice(4))
  assert.equal(o.name, 'user.authenticate')
  assert.equal(o.args[0].headers.Authorization, 'Bearer TOKEN')
  assert.deepEqual(o.args[0].connectparams, { sig: 's' })
  assert.equal(eventFrame(5, 'ping'), '5:5+::{"name":"ping"}')
})

test('Registrierung nur für den Chat-Dienst, unter der Endpoint-ID', () => {
  const b = registrationBody('ep-1', INFO.surl, '49/1') as any
  assert.equal(b.registrationId, 'ep-1')
  assert.equal(b.clientDescription.appId, 'TeamsCDLWebWorker')
  assert.doesNotMatch(JSON.stringify(b), /NextGenCalling|SkypeSpacesWeb|NGCallManager/)
  assert.equal(b.transports.TROUTER[0].path, INFO.surl)
  assert.equal(b.transports.TROUTER[0].context, '')
})

const MESSAGE = {
  type: 'EventMessage',
  resourceType: 'NewMessage',
  time: '2026-12-04T10:00:00Z',
  resourceLink: 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/19:a@thread.v2/messages/1',
  resource: { id: '1', version: '1', messagetype: 'RichText/Html', conversationLink: 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/conversations/19:a@thread.v2' }
}

test('Chat-Ereignis wird zum Frame, den parseRealtimeFrame kennt', () => {
  const req = { id: 3, method: 'POST', url: '/v4/f/AbC/messaging', headers: {}, body: JSON.stringify(MESSAGE) }
  const p = realtimePayload(req)!
  assert.deepEqual(parseRealtimeFrame(p), [{ kind: 'new-message', conversationId: '19:a@thread.v2' }])
  // Präsenz und alles andere geht nicht an die App
  assert.equal(realtimePayload({ ...req, url: '/v4/f/AbC/unifiedPresenceService' }), null)
  assert.equal(requestTopic('/v4/f/AbC/messaging'), 'messaging')
})

test('gzip-Körper entpacken', () => {
  const body = gzipSync(Buffer.from(JSON.stringify(MESSAGE))).toString('base64')
  const req = { id: 4, url: '/v4/f/AbC/messaging', headers: { 'x-microsoft-skype-content-encoding': 'gzip' }, body }
  assert.equal(decodeBody(req), JSON.stringify(MESSAGE))
  assert.equal(decodeBody({ ...req, body: 'kein gzip' }), undefined)
  assert.ok(parseRealtimeFrame(realtimePayload(req)!))
})

test('Backoff verdoppelt bis zur Grenze und beginnt nach reset von vorn', () => {
  const b = new Backoff(1000, 8000, () => 0.5)
  assert.deepEqual([b.next(), b.next(), b.next(), b.next(), b.next()], [1000, 2000, 4000, 8000, 8000])
  b.reset()
  assert.equal(b.next(), 1000)
  // Streuung ±20 %
  assert.equal(new Backoff(1000, 8000, () => 0).next(), 800)
  assert.equal(new Backoff(1000, 8000, () => 1).next(), 1200)
})
