import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSilentMessage, mapChatsvcMessage, parseRecording, previewText } from '../src/main/engine/parse.ts'

// Aufbau wie die Nachrichten, die Teams nach einer Transkription in den Besprechungschat schreibt
const recording = (status: string, extra = '', contentTypes = 'Transcript') =>
  `<URIObject format_version="1.1" type="Video.2/CallRecording.1" uri="" version="1.0">` +
  `<RecordingStatus status="${status}" code="200" shortChunk="False" isOrgRecording="False"><amsErrorResult /></RecordingStatus>` +
  `<Title>Weekly &amp; Planung</Title>${extra}` +
  `<OriginalName v="test-20261204_161509-Besprechungstranskript.mp4" />` +
  `<RecordingContent contentTypes="${contentTypes}" timestamp="2026-12-04T15:15:09.8640444Z" duration="0:02:26.5431921" canVideoExpire="True">` +
  `<item type="amsTranscript" uri="https://de-prod.asyncgw.teams.microsoft.com/v1/objects/0-x/views/transcript" />` +
  (status === 'Success' ? `<item type="onedriveForBusinessVideo" uri="https://contoso-my.sharepoint.com/:v:/g/personal/a_b/IQD?x=1&amp;y=2" driveId="b!x" driveItemId="01X" />` : '') +
  `</RecordingContent></URIObject>`

const raw = (type: string, content: string) => ({
  id: '1796397469671',
  messagetype: type,
  from: 'https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/28:recorder',
  content,
  properties: { s2spartnername: 'recorder' },
  originalarrivaltime: '2026-12-04T15:17:00.000Z'
})

test('Fertiges Transkript: Titel, Dauer und Link auf OneDrive', () => {
  assert.deepEqual(parseRecording(recording('Success', '<a href="https://contoso-my.sharepoint.com/:v:/play">Play</a>')), {
    status: 'ready',
    transcriptOnly: true,
    title: 'Weekly & Planung',
    durationSec: 146,
    url: 'https://contoso-my.sharepoint.com/:v:/g/personal/a_b/IQD?x=1&y=2'
  })
  const msg = mapChatsvcMessage(raw('RichText/Media_CallRecording', recording('Success')), '8:orgid:me', () => undefined)
  assert.equal(msg.kind, 'call')
  assert.equal(msg.systemText, 'Transkript: Weekly & Planung')
  assert.equal(msg.recording?.url, 'https://contoso-my.sharepoint.com/:v:/g/personal/a_b/IQD?x=1&y=2')
})

test('Zwischenstände: gestartet sichtbar, Verarbeitung ausgeblendet', () => {
  const started = mapChatsvcMessage(raw('RichText/Media_CallRecording', recording('Initial')), '8:orgid:me', () => undefined)
  assert.equal(started.systemText, 'Transkription gestartet')
  assert.equal(started.recording?.status, 'started')
  const processing = mapChatsvcMessage(raw('RichText/Media_CallRecording', recording('ChunkFinished')), '8:orgid:me', () => undefined)
  assert.equal(processing.systemText, '')
  assert.equal(processing.recording?.url, undefined)
  assert.equal(previewText(raw('RichText/Media_CallRecording', recording('ChunkFinished'))), '')
})

test('Aufzeichnung mit Video ist keine reine Transkription', () => {
  const rec = parseRecording(recording('Success', '', 'Video,Transcript'))
  assert.equal(rec?.transcriptOnly, false)
  assert.equal(mapChatsvcMessage(raw('RichText/Media_CallRecording', recording('Success', '', 'Video,Transcript')), '8:orgid:me', () => undefined).systemText, 'Aufzeichnung: Weekly & Planung')
})

test('Nur https-Links, Begleitnachricht zum Transkript bleibt unsichtbar', () => {
  const rec = parseRecording(recording('Initial', '<a href="javascript:alert(1)">Play</a>'))
  assert.equal(rec?.url, undefined)
  const meta = mapChatsvcMessage(raw('RichText/Media_CallTranscript', '{"scopeId":"x","isExportedToOdsp":true}'), '8:orgid:me', () => undefined)
  assert.equal(meta.kind, 'call')
  assert.equal(meta.systemText, '')
  assert.equal(parseRecording('kein XML'), undefined)
})

test('Keine Mitteilung für die Begleitnachricht zum Transkript und Zwischenstände', () => {
  // Inhalt wie in der Mitteilung, die statt eines Texts das JSON zeigte
  const meta = raw('RichText/Media_CallTranscript', '{\\"scopeId\\":\\"b0ba9c33\\",\\"storageId\\":\\"d7ebbd24\\"}')
  assert.equal(previewText(meta), '')
  assert.equal(isSilentMessage(meta), true)
  assert.equal(isSilentMessage(raw('RichText/Media_CallRecording', recording('ChunkFinished'))), true)
  assert.equal(isSilentMessage(raw('RichText/Media_CallRecording', recording('Initial'))), false)
  assert.equal(isSilentMessage(raw('RichText/Media_CallRecording', recording('Success'))), false)
  assert.equal(isSilentMessage(raw('RichText/Html', '<p>Hallo</p>')), false)
  assert.equal(isSilentMessage(raw('RichText/Html', '')), false)
})
