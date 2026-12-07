import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  MEETING_VIDEO_CHANNELS,
  NGC_CONTENT_TYPE,
  labelsByOrder,
  localToNgc,
  mungeLocal,
  ngcToLocal,
  offerPlan,
  videoCodecPreferences
} from '../src/shared/calling/sdp-ngc.ts'

// Fixtures: echte SDP aus Electron 45 (Chromium 156), bereinigt; service-* von Hand im Format des Dienstes
function fx(name: string): string {
  return readFileSync(`test/fixtures/calling/${name}`, 'utf8').replace(/\r?\n/g, '\r\n')
}

interface Parts {
  session: string[]
  // je m-Zeile: erste Zeile m=, dann der Rest
  media: string[][]
}

function parts(sdp: string): Parts {
  const p: Parts = { session: [], media: [] }
  for (const l of sdp.split('\r\n')) {
    if (!l) continue
    if (l.startsWith('m=')) p.media.push([l])
    else if (p.media.length) p.media[p.media.length - 1].push(l)
    else p.session.push(l)
  }
  return p
}

function edit(sdp: string, fn: (p: Parts) => void): string {
  const p = parts(sdp)
  fn(p)
  return [...p.session, ...p.media.flat()].join('\r\n') + '\r\n'
}

function attrs(lines: string[], name: string): string[] {
  return lines.filter((l) => l.startsWith(`a=${name}:`) || l === `a=${name}`)
}

const RANDOM = (): number => 0.5
const VLA = 'http://www.webrtc.org/experiments/rtp-hdrext/video-layers-allocation00'

const p2pOffer = mungeLocal(fx('chromium-p2p-offer.sdp'), { type: 'offer' })
const p2pLabels = labelsByOrder(p2pOffer, offerPlan())
const p2pNgc = localToNgc(p2pOffer, { type: 'offer', labels: p2pLabels, random: RANDOM })
const meetingOffer = mungeLocal(fx('chromium-meeting-offer.sdp'), { type: 'offer', meeting: true })
const meetingLabels = labelsByOrder(meetingOffer, offerPlan({ meeting: true }))
const meetingNgc = localToNgc(meetingOffer, { type: 'offer', labels: meetingLabels, meeting: true, cname: 'cnamefixed000000', random: RANDOM })
const simulcastOffer = mungeLocal(fx('chromium-meeting-simulcast-offer.sdp'), { type: 'offer', meeting: true })

// ---------- Plan und Codecs ----------

test('Inhaltstyp ist sdp-ngc-1.0', () => {
  assert.equal(NGC_CONTENT_TYPE, 'application/sdp-ngc-1.0')
})

test('offerPlan: 1:1 mit Audio, inaktivem Video und Teilen, dann Daten', () => {
  assert.deepEqual(offerPlan(), [
    { label: 'main-audio', kind: 'audio', direction: 'sendrecv' },
    { label: 'main-video', kind: 'video', direction: 'inactive' },
    { label: 'applicationsharing-video', kind: 'video', direction: 'inactive' },
    { label: 'data', kind: 'application', direction: 'sendrecv' }
  ])
  assert.equal(offerPlan({ video: 'sendrecv' })[1].direction, 'sendrecv')
  assert.equal(offerPlan({ sharing: 'sendonly' })[2].direction, 'sendonly')
})

test('offerPlan: Besprechung mit sechs Video-Zeilen, nur die erste sendet', () => {
  const plan = offerPlan({ meeting: true, video: 'sendrecv' })
  assert.equal(MEETING_VIDEO_CHANNELS, 6)
  assert.deepEqual(
    plan.map((p) => `${p.label}:${p.direction}`),
    [
      'main-audio:sendrecv',
      'main-video:sendrecv',
      ...Array(5).fill('main-video:recvonly'),
      'applicationsharing-video:recvonly',
      'data:sendrecv'
    ]
  )
  assert.equal(offerPlan({ meeting: true, videoChannels: 3 }).length, 6)
  // Kamera nur senden: die übrigen Video-Zeilen sind dann inaktiv
  assert.deepEqual(offerPlan({ meeting: true, video: 'sendonly', videoChannels: 2 }).slice(1, 3).map((p) => p.direction), ['sendonly', 'inactive'])
})

test('labelsByOrder ordnet die mids der Reihe nach zu', () => {
  assert.deepEqual(meetingLabels, {
    0: 'main-audio',
    1: 'main-video',
    2: 'main-video',
    3: 'main-video',
    4: 'main-video',
    5: 'main-video',
    6: 'main-video',
    7: 'applicationsharing-video',
    8: 'data'
  })
})

test('videoCodecPreferences: H.264 vor AV1, dann rtx, sonst nichts', () => {
  const caps = JSON.parse(readFileSync('test/fixtures/calling/chromium-codec-capabilities.json', 'utf8')) as { video: { mimeType: string }[] }
  const kinds = videoCodecPreferences(caps.video).map((c) => c.mimeType.toLowerCase())
  assert.ok(kinds.length > 2)
  assert.deepEqual([...new Set(kinds)], ['video/h264', 'video/av1', 'video/rtx'])
  assert.equal(kinds.filter((k) => k === 'video/h264').length, caps.video.filter((c) => c.mimeType === 'video/H264').length)
})

// ---------- Vor setLocalDescription ----------

test('mungeLocal: CN/48000 als erster Audiocodec mit freiem Payload-Typ', () => {
  const audio = parts(p2pOffer).media[0]
  assert.equal(audio[0], 'm=audio 37409 UDP/TLS/RTP/SAVPF 105 111 63 9 0 8 13 110 126')
  assert.equal(attrs(audio, 'rtpmap')[0], 'a=rtpmap:105 CN/48000')
})

test('mungeLocal: H.264 bekommt sps-pps-idr-in-keyframe=1', () => {
  const h264 = parts(p2pOffer).media.slice(1, 3).flatMap((m) => {
    const pts = attrs(m, 'rtpmap').filter((l) => l.includes('H264/90000')).map((l) => l.slice(9).split(' ')[0])
    return attrs(m, 'fmtp').filter((l) => pts.includes(l.slice(7).split(' ')[0]))
  })
  assert.equal(h264.length, 12)
  for (const l of h264) assert.match(l, /;sps-pps-idr-in-keyframe=1$/)
})

test('mungeLocal: Angebot filtert Video auf H.264, AV1 und rtx in dieser Reihenfolge', () => {
  const raw = parts(fx('chromium-p2p-offer.sdp')).media[1]
  assert.ok(raw.some((l) => l.includes('VP8/90000')))
  const video = parts(p2pOffer).media[1]
  assert.equal(video[0], 'm=video 9 UDP/TLS/RTP/SAVPF 102 104 108 114 116 39 45 103 107 109 115 117 40 46')
  const codecs = attrs(video, 'rtpmap').map((l) => l.split(' ')[1])
  assert.deepEqual([...new Set(codecs)], ['H264/90000', 'AV1/90000', 'rtx/90000'])
  const pts = video[0].split(' ').slice(3)
  // rtx nur zu behaltenen Codecs, rtcp-fb und fmtp nur zu behaltenen Payload-Typen
  for (const l of attrs(video, 'fmtp')) {
    assert.ok(pts.includes(l.slice(7).split(' ')[0]), l)
    const apt = /apt=(\d+)/.exec(l)
    if (apt) assert.ok(pts.includes(apt[1]), l)
  }
  for (const l of attrs(video, 'rtcp-fb')) assert.ok(pts.includes(l.slice(10).split(' ')[0]), l)
})

test('mungeLocal: Antwort behält alle Videocodecs', () => {
  const answer = mungeLocal(fx('chromium-p2p-answer.sdp'), { type: 'answer' })
  assert.ok(parts(answer).media[1].some((l) => l.includes('VP8/90000')))
  assert.equal(attrs(parts(answer).media[0], 'rtpmap')[0].split(' ')[1], 'CN/48000')
})

test('mungeLocal: Besprechung bringt VLA auf eine freie ID und RED auf Payload 97', () => {
  const p = parts(meetingOffer)
  assert.ok(attrs(p.media[0], 'rtpmap').includes('a=rtpmap:97 red/48000/2'))
  assert.ok(attrs(p.media[0], 'fmtp').includes('a=fmtp:97 111/111'))
  assert.ok(!p.media[0][0].split(' ').includes('63'))
  assert.ok(!p.media[0].some((l) => l.includes(VLA)))
  for (const v of p.media.slice(1, 8)) assert.ok(v.includes(`a=extmap:9 ${VLA}`))
  // 1:1 ohne beides
  assert.ok(!p2pOffer.includes(VLA))
  assert.ok(p2pOffer.includes('a=rtpmap:63 red/48000/2'))
})

test('mungeLocal: eine schon vergebene VLA-ID gilt für alle Video-Zeilen', () => {
  const known = edit(fx('chromium-p2p-offer.sdp'), (p) => {
    p.media[1].push(`a=extmap:12 ${VLA}`)
  })
  const video = parts(mungeLocal(known, { type: 'offer', meeting: true })).media[2]
  assert.ok(video.includes(`a=extmap:12 ${VLA}`))
})

test('mungeLocal: Payload 97 wird für RED frei geräumt', () => {
  const taken = edit(fx('chromium-meeting-offer.sdp'), (p) => {
    p.media[0] = p.media[0].map((l) => l.replace(' 110 ', ' 97 ').replace('a=rtpmap:110 ', 'a=rtpmap:97 '))
  })
  const audio = parts(mungeLocal(taken, { type: 'offer', meeting: true })).media[0]
  assert.ok(audio.includes('a=rtpmap:97 red/48000/2'))
  const te = attrs(audio, 'rtpmap').find((l) => l.includes('telephone-event/48000'))
  assert.ok(te && !te.startsWith('a=rtpmap:97 '), te)
  assert.ok(audio[0].split(' ').includes(te.slice(9).split(' ')[0]))
})

test('mungeLocal: rtcp-rsize nur bei Audio entfernt', () => {
  const p = parts(p2pOffer)
  assert.ok(parts(fx('chromium-p2p-offer.sdp')).media[0].includes('a=rtcp-rsize'))
  assert.ok(!p.media[0].includes('a=rtcp-rsize'))
  assert.ok(p.media[1].includes('a=rtcp-rsize'))
})

test('mungeLocal ändert beim zweiten Mal nichts mehr', () => {
  assert.equal(mungeLocal(p2pOffer, { type: 'offer' }), p2pOffer)
  assert.equal(mungeLocal(meetingOffer, { type: 'offer', meeting: true }), meetingOffer)
})

// ---------- Chromium → Dienst ----------

test('localToNgc: m=application wird m=x-data mit Pseudo-Codecs und eigener SSRC', () => {
  const data = parts(p2pNgc).media[3]
  assert.equal(data[0], 'm=x-data 37409 RTP/SAVP 127 126')
  for (const l of [
    'a=x-data-protocol:sctp',
    'a=x-ssrc-range:2147483648-2147483648',
    'a=rtpmap:127 x-data/90000',
    'a=rtpmap:126 rtx/90000',
    'a=fmtp:126 apt=127',
    'a=sendrecv',
    'a=rtcp-mux',
    'a=label:data',
    'a=sctp-port:5000',
    'a=max-message-size:262144'
  ])
    assert.ok(data.includes(l), l)
  const recv = localToNgc(p2pOffer, { type: 'offer', labels: p2pLabels, random: RANDOM, dataDirection: 'recvonly' })
  assert.ok(parts(recv).media[3].includes('a=recvonly'))
})

test('localToNgc: RTP/SAVP, Labels, msid-semantic und Fingerprint je m-Zeile', () => {
  const p = parts(p2pNgc)
  assert.deepEqual(
    p.media.map((m) => m[0].split(' ').slice(0, 3).join(' ')),
    ['m=audio 37409 RTP/SAVP', 'm=video 37409 RTP/SAVP', 'm=video 37409 RTP/SAVP', 'm=x-data 37409 RTP/SAVP']
  )
  assert.deepEqual(
    p.media.map((m) => attrs(m, 'label')[0]),
    ['a=label:main-audio', 'a=label:main-video', 'a=label:applicationsharing-video', 'a=label:data']
  )
  assert.ok(p.session.includes('a=msid-semantic: WMS *'))
  // Fingerprint der Sitzung wandert in jede m-Zeile
  const fp = attrs(parts(p2pOffer).media[0], 'fingerprint')[0]
  const sessionFp = edit(p2pOffer, (q) => {
    q.media = q.media.map((m) => m.filter((l) => !l.startsWith('a=fingerprint:')))
    q.session.push(fp)
  })
  const out = parts(localToNgc(sessionFp, { type: 'offer', labels: p2pLabels, random: RANDOM }))
  assert.ok(!out.session.some((l) => l.startsWith('a=fingerprint:')))
  for (const m of out.media) assert.deepEqual(attrs(m, 'fingerprint'), [fp])
})

test('localToNgc: SSRC-Zeilen bleiben, x-ssrc-range kommt dazu', () => {
  const p = parts(p2pNgc)
  assert.ok(p.media[0].includes('a=x-ssrc-range:11111111-11111111'))
  assert.ok(p.media[0].includes('a=ssrc:11111111 cname:cnameo1xxxxxxxxx'))
  assert.ok(p.media[1].includes('a=x-ssrc-range:11112222-11112222'))
  assert.ok(p.media[1].includes('a=ssrc-group:FID 11112222 11113333'))
  // inaktives Teilen ohne SSRC bekommt keinen Bereich
  assert.deepEqual(attrs(p.media[2], 'x-ssrc-range'), [])
})

test('localToNgc: b=CT vor t=, Attribute in der Reihenfolge des Teams-Schreibers', () => {
  const p = parts(p2pNgc)
  assert.deepEqual(p.session.slice(0, 5), ['v=0', 'o=- 1000000000000000001 2 IN IP4 127.0.0.1', 's=-', 'b=CT:7000', 't=0 0'])
  const names = p.media[0].slice(1).map((l) => (l.startsWith('a=') ? /^a=([^:]+)/.exec(l)![1] : l.slice(0, 1)))
  assert.deepEqual([...new Set(names)], [
    'c',
    'x-signaling-fb',
    'x-ssrc-range',
    'rtpmap',
    'fmtp',
    'rtcp',
    'rtcp-fb',
    'extmap',
    'setup',
    'mid',
    'msid',
    'sendrecv',
    'ice-ufrag',
    'ice-pwd',
    'fingerprint',
    'candidate',
    'ice-options',
    'ssrc',
    'rtcp-mux',
    'label'
  ])
  assert.ok(p.media[0].includes('a=x-signaling-fb:* x-message app recv:dsh'))
  assert.ok(p.media[1].includes('a=x-signaling-fb:* x-message app send:src recv:src,vc'))
  assert.equal(localToNgc(p2pOffer, { type: 'offer', labels: p2pLabels, random: RANDOM, maxBandwidthKbps: 2000 }).split('\r\n')[3], 'b=CT:2000')
})

test('localToNgc: Erweiterungs-URIs mit Backslash, playout-delay und csrc-audio-level fallen weg', () => {
  const p = parts(p2pNgc)
  assert.ok(p.media[0].includes(String.raw`a=extmap:2 http:\\www.webrtc.org\experiments\rtp-hdrext\abs-send-time`))
  assert.ok(p.media[0].includes(String.raw`a=extmap:3 http:\\www.ietf.org\id\draft-holmer-rmcat-transport-wide-cc-extensions-01`))
  assert.ok(p.media[1].includes('a=extmap:6 http://www.webrtc.org/experiments/rtp-hdrext/video-content-type'))
  assert.ok(fx('chromium-p2p-offer.sdp').includes('playout-delay'))
  assert.ok(!p2pNgc.includes('playout-delay'))
  const csrc = edit(p2pOffer, (q) => q.media[0].push('a=extmap:7 urn:ietf:params:rtp-hdrext:csrc-audio-level'))
  assert.ok(!localToNgc(csrc, { type: 'offer', labels: p2pLabels, random: RANDOM }).includes('csrc-audio-level'))
})

test('localToNgc: rtcp-fb der Videocodecs als *-Zeilen, Audio unverändert', () => {
  const p = parts(p2pNgc)
  const fb = ['a=rtcp-fb:* goog-remb', 'a=rtcp-fb:* transport-cc', 'a=rtcp-fb:* ccm fir', 'a=rtcp-fb:* nack', 'a=rtcp-fb:* nack pli']
  assert.deepEqual(attrs(p.media[1], 'rtcp-fb'), fb)
  assert.deepEqual(attrs(p.media[2], 'rtcp-fb'), fb)
  assert.deepEqual(attrs(p.media[0], 'rtcp-fb'), ['a=rtcp-fb:111 transport-cc'])
})

test('localToNgc: Kandidaten ohne generation und network-id, TCP als tcp-act', () => {
  assert.deepEqual(attrs(parts(p2pNgc).media[0], 'candidate'), [
    'a=candidate:101 1 udp 2122063615 192.0.2.10 37409 typ host',
    'a=candidate:102 1 udp 2121998079 192.0.2.11 37691 typ host',
    'a=candidate:103 1 udp 2122265343 2001:db8::a 36864 typ host',
    'a=candidate:104 1 tcp-act 1518083839 192.0.2.10 9 typ host',
    'a=candidate:105 1 tcp-act 1518018303 192.0.2.11 9 typ host',
    'a=candidate:106 1 tcp-act 1518285567 2001:db8::a 9 typ host'
  ])
})

test('localToNgc: Kandidaten nach Foundation sortiert, Standardadresse zuerst, ohne Doppelte', () => {
  const shuffled = edit(p2pOffer, (q) => {
    const audio = q.media[0]
    const second = audio.findIndex((l) => l.startsWith('a=candidate:102 '))
    const [line] = audio.splice(second, 1)
    audio.splice(audio.findIndex((l) => l.startsWith('a=candidate:105 ')), 0, line)
    audio.splice(audio.findIndex((l) => l.startsWith('a=candidate:101 ')), 0, 'a=candidate:101 1 udp 2122063615 192.0.2.99 40000 typ host generation 0')
  })
  const cands = attrs(parts(localToNgc(shuffled, { type: 'offer', labels: p2pLabels, random: RANDOM })).media[0], 'candidate')
  assert.deepEqual(
    cands.map((l) => l.split(' ')[0]),
    ['a=candidate:101', 'a=candidate:102', 'a=candidate:103', 'a=candidate:104', 'a=candidate:105', 'a=candidate:106']
  )
  assert.equal(cands[0], 'a=candidate:101 1 udp 2122063615 192.0.2.10 37409 typ host')
})

test('localToNgc: nur mDNS-Kandidaten werden zum Platzhalter 10.10.10.10', () => {
  const mdns = edit(p2pOffer, (q) => {
    q.media[0] = q.media[0]
      .filter((l) => !l.startsWith('a=candidate:'))
      .map((l) => (l.startsWith('c=') ? 'c=IN IP4 0f0e0d0c-1111-4222-8333-444455556666.local' : l))
    q.media[0].push('a=candidate:101 1 udp 2122063615 0f0e0d0c-1111-4222-8333-444455556666.local 37409 typ host generation 0 network-id 1')
  })
  const audio = parts(localToNgc(mdns, { type: 'offer', labels: p2pLabels, random: RANDOM })).media[0]
  assert.deepEqual(attrs(audio, 'candidate'), ['a=candidate:1755259772 1 UDP 2122197247 10.10.10.10 37409 typ host'])
  assert.ok(audio.includes('c=IN IP4 10.10.10.10'))
  assert.match(audio[0], /^m=audio 37409 /)
})

test('localToNgc: c= zeigt auf einen echten Kandidaten, Relay zuerst', () => {
  const mixed = edit(p2pOffer, (q) => {
    q.media[0] = q.media[0]
      .filter((l) => !l.startsWith('a=candidate:'))
      .map((l) => (l.startsWith('c=') ? 'c=IN IP4 0f0e0d0c-1111-4222-8333-444455556666.local' : l))
    q.media[0].push(
      'a=candidate:101 1 udp 2122063615 0f0e0d0c-1111-4222-8333-444455556666.local 37409 typ host generation 0 network-id 1',
      'a=candidate:110 1 udp 1686052607 198.51.100.7 50000 typ srflx raddr 0.0.0.0 rport 0 generation 0 network-id 1',
      'a=candidate:111 1 udp 41885439 203.0.113.9 3478 typ relay raddr 198.51.100.7 rport 50000 generation 0 network-id 1'
    )
  })
  const audio = parts(localToNgc(mixed, { type: 'offer', labels: p2pLabels, random: RANDOM })).media[0]
  assert.ok(audio.includes('c=IN IP4 203.0.113.9'))
  assert.match(audio[0], /^m=audio 3478 /)
  assert.deepEqual(attrs(audio, 'candidate'), [
    'a=candidate:110 1 udp 1686052607 198.51.100.7 50000 typ srflx raddr 0.0.0.0 rport 0',
    'a=candidate:111 1 udp 41885439 203.0.113.9 3478 typ relay raddr 198.51.100.7 rport 50000'
  ])
})

test('localToNgc: gebündelte m-Zeilen ohne Kandidaten übernehmen Port und c= der ersten', () => {
  const raw = parts(p2pOffer).media[1]
  assert.match(raw[0], /^m=video 9 /)
  const video = parts(p2pNgc).media[1]
  assert.match(video[0], /^m=video 37409 /)
  assert.equal(video[1], 'c=IN IP4 192.0.2.10')
})

test('localToNgc: a=rtcp im Angebot nur mit Port, in der Antwort weg; rtcp-xr fällt weg', () => {
  assert.ok(parts(p2pNgc).media[0].includes('a=rtcp:37409'))
  assert.ok(fx('chromium-p2p-offer.sdp').includes('a=rtcp-xr:'))
  assert.ok(!p2pNgc.includes('rtcp-xr'))
  const answer = localToNgc(mungeLocal(fx('chromium-p2p-answer.sdp'), { type: 'answer' }), { type: 'answer', labels: p2pLabels, random: RANDOM })
  assert.ok(!answer.split('\r\n').some((l) => l.startsWith('a=rtcp:')))
  assert.ok(answer.includes('a=setup:active'))
})

test('localToNgc: H.264-Empfangsgrenzen je Rolle, 1:1-Profil nur wenn es fehlt', () => {
  const p = parts(p2pNgc)
  assert.ok(p.media[1].includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f;max-fs=8160;max-mbps=244800;max-fps=3000'))
  assert.ok(p.media[2].includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f;max-fs=8160;max-mbps=135000;max-fps=1500'))
  // nur der erste H.264-Payload, sps-pps-idr-in-keyframe bleibt lokal
  assert.ok(p.media[1].includes('a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f'))
  assert.ok(!p2pNgc.includes('sps-pps-idr-in-keyframe'))
  const noProfile = edit(p2pOffer, (q) => {
    q.media[1] = q.media[1].map((l) => (l.startsWith('a=fmtp:102 ') ? l.replace('profile-level-id=42001f;', '') : l))
  })
  const out = parts(localToNgc(noProfile, { type: 'offer', labels: p2pLabels, random: RANDOM })).media[1]
  assert.ok(out.includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42C02A;max-fs=8160;max-mbps=244800;max-fps=3000'))
})

test('localToNgc: abgeschaltete m-Zeile nur mit mid, Label und Payload 34', () => {
  const off = edit(p2pOffer, (q) => {
    q.media[2][0] = q.media[2][0].replace('m=video 9 ', 'm=video 0 ')
  })
  const p = parts(localToNgc(off, { type: 'offer', labels: p2pLabels, random: RANDOM }))
  assert.deepEqual(p.media[2], ['m=video 0 RTP/SAVP 34', 'a=mid:2', 'a=label:applicationsharing-video'])
  assert.ok(p.session.includes('a=group:BUNDLE 0 1 3'))
  // bundle-only mit Port 0 bleibt dagegen im BUNDLE
  const bundleOnly = edit(p2pOffer, (q) => {
    q.media[2][0] = q.media[2][0].replace('m=video 9 ', 'm=video 0 ')
    q.media[2].push('a=bundle-only')
  })
  const b = parts(localToNgc(bundleOnly, { type: 'offer', labels: p2pLabels, random: RANDOM }))
  assert.match(b.media[2][0], /^m=video 37409 RTP\/SAVP /)
  assert.ok(b.session.includes('a=group:BUNDLE 0 1 2 3'))
})

test('localToNgc: Folgeangebot setzt die ausgehandelte DTLS-Rolle', () => {
  const out = localToNgc(p2pOffer, { type: 'offer', labels: p2pLabels, random: RANDOM, dtlsRole: 'active' })
  assert.equal(out.split('\r\n').filter((l) => l.startsWith('a=setup:')).join(), Array(4).fill('a=setup:active').join())
  assert.ok(p2pNgc.includes('a=setup:actpass'))
})

test('localToNgc: Labels ohne Zuordnung nach Art', () => {
  const answer = localToNgc(fx('chromium-p2p-answer.sdp'), { type: 'answer', labels: {}, random: RANDOM })
  assert.deepEqual(
    parts(answer).media.map((m) => attrs(m, 'label')[0]),
    ['a=label:main-audio', 'a=label:main-video', 'a=label:main-video', 'a=label:data']
  )
})

test('localToNgc: CN/16000 fällt weg', () => {
  const cn = edit(p2pOffer, (q) => {
    q.media[0][0] += ' 106'
    q.media[0].splice(q.media[0].indexOf('a=rtpmap:105 CN/48000') + 1, 0, 'a=rtpmap:106 CN/16000')
  })
  const audio = parts(localToNgc(cn, { type: 'offer', labels: p2pLabels, random: RANDOM })).media[0]
  assert.ok(!audio.some((l) => l.includes('CN/16000')))
  assert.ok(!audio[0].split(' ').includes('106'))
  assert.ok(audio.includes('a=rtpmap:105 CN/48000'))
})

test('localToNgc Besprechung: Profil 64001f und eine Platzhalter-SSRC je Empfangszeile', () => {
  const p = parts(meetingNgc)
  assert.ok(p.media[1].includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f;max-fs=8160;max-mbps=244800;max-fps=3000'))
  for (const m of p.media.slice(2, 8)) {
    assert.deepEqual(attrs(m, 'ssrc'), ['a=ssrc:1 cname:cnamefixed000000'])
    assert.deepEqual(attrs(m, 'x-ssrc-range'), ['a=x-ssrc-range:1-1'])
    assert.ok(m.includes('a=recvonly'))
  }
  assert.ok(p.media[7].includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f;max-fs=8160;max-mbps=135000;max-fps=1500'))
  // die sendende Kamera behält ihre echten SSRCs
  assert.equal(attrs(p.media[1], 'ssrc').length, 4)
})

test('localToNgc Besprechung: Audio-Empfangszeile bekommt die feste Platzhalter-SSRC', () => {
  const recv = edit(meetingOffer, (q) => {
    q.media[0] = q.media[0].filter((l) => !l.startsWith('a=ssrc:') && !l.startsWith('a=msid:')).map((l) => (l === 'a=sendrecv' ? 'a=recvonly' : l))
  })
  const audio = parts(localToNgc(recv, { type: 'offer', labels: meetingLabels, meeting: true, cname: 'cnamefixed000000', random: RANDOM })).media[0]
  assert.deepEqual(attrs(audio, 'ssrc'), ['a=ssrc:4195875351 cname:cnamefixed000000'])
  assert.deepEqual(attrs(audio, 'x-ssrc-range'), ['a=x-ssrc-range:4195875351-4195875351'])
})

test('localToNgc Besprechung: RED heißt RED/8000, VLA wird -non-advertised', () => {
  const p = parts(meetingNgc)
  assert.ok(p.media[0].includes('a=rtpmap:97 RED/8000'))
  for (const m of p.media.slice(1, 8)) assert.ok(m.includes(`a=extmap:9 ${VLA}-non-advertised`))
  const known = localToNgc(meetingOffer, { type: 'offer', labels: meetingLabels, meeting: true, random: RANDOM, remoteVla: true })
  assert.ok(parts(known).media[1].includes(`a=extmap:9 ${VLA}`))
})

test('localToNgc Simulcast: rid und simulcast raus, eine SSRC mit Bereich über 100', () => {
  assert.ok(parts(simulcastOffer).media[1].includes('a=simulcast:send 1;2;3'))
  const ngc = localToNgc(simulcastOffer, { type: 'offer', labels: meetingLabels, meeting: true, random: RANDOM, simulcastSsrcs: { 1: 5000000 } })
  const video = parts(ngc).media[1]
  assert.deepEqual(attrs(video, 'rid'), [])
  assert.deepEqual(attrs(video, 'simulcast'), [])
  assert.deepEqual(attrs(video, 'ssrc'), ['a=ssrc:5000000 fake_attribute:fake_value'])
  assert.deepEqual(attrs(video, 'x-ssrc-range'), ['a=x-ssrc-range:5000000-5000099'])
})

// ---------- Dienst → Chromium ----------

const p2pAnswer = ngcToLocal(fx('service-p2p-answer.sdp'), { type: 'answer', localSdp: p2pOffer, cname: 'remotecname00001' })
const p2pAnswerParts = parts(p2pAnswer.sdp)
const meetingAnswer = ngcToLocal(fx('service-meeting-answer.sdp'), { type: 'answer', meeting: true, localSdp: meetingOffer, cname: 'remotecname00001' })
const meetingAnswerParts = parts(meetingAnswer.sdp)
const serviceOffer = ngcToLocal(fx('service-meeting-offer.sdp'), { type: 'offer', meeting: true, cname: 'remotecname00001' })
const serviceOfferParts = parts(serviceOffer.sdp)

test('ngcToLocal: Profil UDP/TLS/RTP/SAVPF, Teams-Attribute raus, extmap-allow-mixed dazu', () => {
  const p = p2pAnswerParts
  assert.deepEqual(
    p.media.map((m) => m[0]),
    ['m=audio 50010 UDP/TLS/RTP/SAVPF 111 105 0 126', 'm=video 50010 UDP/TLS/RTP/SAVPF 108 109', 'm=video 0 UDP/TLS/RTP/SAVPF 36', 'm=application 50010 UDP/DTLS/SCTP webrtc-datachannel']
  )
  assert.ok(p.session.includes('a=extmap-allow-mixed'))
  assert.ok(p.session.includes('a=msid-semantic: WMS *'))
  for (const bad of ['a=label:', 'x-signaling-fb', ' x-message ', 'x-ssrc-range', 'x-candidate-ipv6', '\\']) assert.ok(!p2pAnswer.sdp.includes(bad), bad)
  assert.ok(p.media[0].includes('a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01'))
})

test('ngcToLocal: SSRCs aus x-ssrc-range, msid mit Präfix je Rolle', () => {
  const [audio, video] = p2pAnswerParts.media
  assert.ok(audio.includes('a=msid:mainAudio-- mainAudio-00000000-0000-4000-8000-0000000000a1'))
  assert.deepEqual(attrs(audio, 'ssrc'), [
    'a=ssrc:3000000001 cname:svcpeercname0001',
    'a=ssrc:3000000001 msid:mainAudio-- mainAudio-00000000-0000-4000-8000-0000000000a1'
  ])
  assert.deepEqual(attrs(video, 'ssrc'), ['a=ssrc:3000000100 cname:remotecname00001', 'a=ssrc:3000000100 msid:mainVideo-3000000100 mainVideo-3000000100'])
  assert.deepEqual(attrs(meetingAnswerParts.media[7], 'ssrc'), [
    'a=ssrc:4000700000 cname:remotecname00001',
    'a=ssrc:4000700000 msid:applicationsharingVideo-4000700000 applicationsharingVideo-4000700000'
  ])
})

test('ngcToLocal: Kandidaten aus x-candidate-ipv6 und tcp-pass zurück', () => {
  assert.deepEqual(attrs(p2pAnswerParts.media[0], 'candidate'), [
    'a=candidate:1 1 UDP 2130706431 198.51.100.20 50010 typ host',
    'a=candidate:2 1 tcp 2130705919 198.51.100.20 50011 typ host tcptype passive',
    'a=candidate:3 1 UDP 16777215 203.0.113.30 3478 typ relay raddr 198.51.100.20 rport 50010',
    'a=candidate:4 1 UDP 2130706175 2001:db8::20 50012 typ host'
  ])
})

test('ngcToLocal: abgeschaltete m-Zeile wird schlank und inaktiv', () => {
  assert.deepEqual(p2pAnswerParts.media[2], ['m=video 0 UDP/TLS/RTP/SAVPF 36', 'c=IN IP4 10.10.10.10', 'a=mid:2', 'a=inactive'])
  assert.ok(p2pAnswerParts.session.includes('a=group:BUNDLE 0 1 3'))
  assert.equal(p2pAnswer.media[2].disabled, true)
  // im Angebot des Dienstes genauso, die mid bleibt
  assert.deepEqual(serviceOfferParts.media[4], ['m=video 0 UDP/TLS/RTP/SAVPF 36', 'c=IN IP4 10.10.10.10', 'a=mid:4', 'a=inactive'])
})

test('ngcToLocal: m=x-data wird m=application mit SCTP', () => {
  const data = p2pAnswerParts.media[3]
  assert.ok(data.includes('a=sctp-port:5000'))
  assert.ok(data.includes('a=max-message-size:262144'))
  for (const name of ['rtpmap', 'fmtp', 'x-data-protocol', 'rtcp-mux', 'ssrc']) assert.deepEqual(attrs(data, name), [], name)
  // ohne sctp-port gilt 5000
  assert.ok(meetingAnswerParts.media[8].includes('a=sctp-port:5000'))
  assert.equal(meetingAnswerParts.media[8][0], 'm=application 3480 UDP/DTLS/SCTP webrtc-datachannel')
})

test('ngcToLocal: Opus mit usedtx=1, H.264 auf Grundparameter mit 42C02A, rtx-time raus', () => {
  const [audio, video] = p2pAnswerParts.media
  assert.ok(audio.includes('a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1'))
  assert.ok(meetingAnswerParts.media[0].includes('a=fmtp:111 useinbandfec=1;usedtx=1'))
  assert.ok(video.includes('a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42C02A'))
  assert.ok(video.includes('a=fmtp:109 apt=108'))
  assert.ok(meetingAnswerParts.media[1].includes('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42C02A'))
})

test('ngcToLocal: b=AS aus b=CT minus Audio, geteilt nur wenn Kamera und Teilen senden', () => {
  const video = p2pAnswerParts.media[1]
  assert.deepEqual(video.slice(1, 3), ['c=IN IP4 198.51.100.20', 'b=AS:3910'])
  assert.equal(video.filter((l) => l.startsWith('b=')).length, 1)
  // b=CT:10000 über der eigenen Grenze von 7000
  for (const m of meetingAnswerParts.media.slice(1, 8)) assert.deepEqual(m.filter((l) => l.startsWith('b=')), ['b=AS:6910'])
  const sharing = edit(fx('service-meeting-answer.sdp'), (q) => {
    q.media[7] = q.media[7].map((l) => (l === 'a=sendonly' ? 'a=recvonly' : l))
  })
  const split = parts(ngcToLocal(sharing, { type: 'answer', meeting: true, localSdp: meetingOffer }).sdp)
  assert.ok(split.media[1].includes('b=AS:2073'))
  assert.ok(split.media[7].includes('b=AS:4837'))
  const low = parts(ngcToLocal(fx('service-p2p-answer.sdp'), { type: 'answer', localSdp: p2pOffer, maxBandwidthKbps: 2000 }).sdp)
  assert.ok(low.media[1].includes('b=AS:1910'))
})

test('ngcToLocal: Startrate für die Bandbreitenschätzung nur auf der Teilen-m-Zeile, solange man selbst teilt', () => {
  const START = 'x-google-start-bitrate'
  assert.ok(!meetingAnswer.sdp.includes(START))
  assert.ok(!p2pAnswer.sdp.includes(START))
  const sharingOffer = edit(meetingOffer, (q) => {
    q.media[7] = q.media[7].map((l) => (l === 'a=recvonly' ? 'a=sendrecv' : l))
  })
  const sharingAnswer = edit(fx('service-meeting-answer.sdp'), (q) => {
    q.media[7] = q.media[7].map((l) => (l === 'a=sendonly' ? 'a=recvonly' : l))
  })
  const sdp = parts(ngcToLocal(sharingAnswer, { type: 'answer', meeting: true, localSdp: sharingOffer }).sdp)
  assert.deepEqual(attrs(sdp.media[7], 'fmtp')[0], `a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42C02A;${START}=1750`)
  for (const m of sdp.media.slice(0, 7)) assert.ok(!m.some((l) => l.includes(START)))
  // Die App gibt ihre Richtung vor (Teams: modalities)
  const byModality = ngcToLocal(sharingAnswer, { type: 'answer', meeting: true, localSdp: meetingOffer, modalities: { 'applicationsharing-video': 'sendonly' } })
  assert.ok(parts(byModality.sdp).media[7].some((l) => l.includes(`${START}=1750`)))
})

test('ngcToLocal: VLA nur in Besprechungen, dort mit echtem Namen', () => {
  assert.ok(fx('service-p2p-answer.sdp').includes(VLA))
  assert.ok(!p2pAnswer.sdp.includes('video-layers-allocation'))
  for (const m of meetingAnswerParts.media.slice(1, 7)) assert.ok(m.includes(`a=extmap:9 ${VLA}`))
  assert.ok(!meetingAnswer.sdp.includes('-non-advertised'))
})

test('ngcToLocal Besprechung: RED/8000 wird red/48000/2 mit Opus-Redundanz, transport-cc für Opus', () => {
  const audio = meetingAnswerParts.media[0]
  assert.ok(audio.includes('a=rtpmap:97 RED/48000/2'))
  assert.ok(audio.includes('a=fmtp:97 111/111'))
  assert.ok(audio.includes('a=rtcp-fb:111 transport-cc'))
  assert.ok(!fx('service-meeting-answer.sdp').includes('a=rtcp-fb:111 transport-cc'))
})

test('ngcToLocal Besprechung: Stream-IDs und Empfangsgrenzen für die Videosteuerung', () => {
  assert.deepEqual(
    meetingAnswer.media.map((m) => [m.mid, m.label, m.kind, m.direction, m.sourceStreamId ?? '']),
    [
      ['0', 'main-audio', 'audio', 'sendrecv', ''],
      ['1', 'main-video', 'video', 'sendrecv', ''],
      ['2', 'main-video', 'video', 'sendonly', '101'],
      ['3', 'main-video', 'video', 'sendonly', '102'],
      ['4', 'main-video', 'video', 'sendonly', '103'],
      ['5', 'main-video', 'video', 'sendonly', '104'],
      ['6', 'main-video', 'video', 'sendonly', '105'],
      ['7', 'applicationsharing-video', 'video', 'sendonly', '200'],
      ['8', 'data', 'application', 'sendrecv', '']
    ]
  )
  assert.deepEqual(meetingAnswer.media[1].recvCaps, { maxFs: 8160, maxMbps: 244800, maxFps: 30, maxBr: 3000000 })
  assert.deepEqual(meetingAnswer.media[7].recvCaps, { maxFs: 8160, maxMbps: 135000, maxFps: 15 })
  // x-source-streamid bleibt für Chromium stehen, es ignoriert das Attribut
  assert.ok(meetingAnswerParts.media[2].includes('a=x-source-streamid:101'))
})

test('ngcToLocal: Simulcast kommt als a=rid recv zurück, pausierte Ebenen mit ~', () => {
  const back = parts(ngcToLocal(fx('service-meeting-answer.sdp'), { type: 'answer', meeting: true, localSdp: simulcastOffer, pausedRids: ['3'] }).sdp)
  assert.deepEqual(attrs(back.media[1], 'rid'), ['a=rid:1 recv', 'a=rid:2 recv', 'a=rid:3 recv'])
  assert.deepEqual(attrs(back.media[1], 'simulcast'), ['a=simulcast:recv 1;2;~3'])
  assert.deepEqual(attrs(meetingAnswerParts.media[1], 'rid'), [])
})

test('ngcToLocal: Modalität, die nur sendet, bekommt recvonly von der Gegenseite', () => {
  const sending = edit(meetingOffer, (q) => {
    q.media[7] = q.media[7].map((l) => (l === 'a=recvonly' ? 'a=sendonly' : l))
  })
  const back = parts(ngcToLocal(fx('service-meeting-answer.sdp'), { type: 'answer', meeting: true, localSdp: sending }).sdp)
  assert.ok(back.media[7].includes('a=recvonly'))
  assert.ok(back.media[2].includes('a=sendonly'))
  const explicit = parts(ngcToLocal(fx('service-meeting-answer.sdp'), { type: 'answer', meeting: true, modalities: { 'applicationsharing-video': 'sendonly' } }).sdp)
  assert.ok(explicit.media[7].includes('a=recvonly'))
  assert.ok(meetingAnswerParts.media[7].includes('a=sendonly'))
})

test('ngcToLocal Angebot: actpass, SDES und Teams-eigene Audiocodecs raus', () => {
  const audio = serviceOfferParts.media[0]
  assert.equal(audio[0], 'm=audio 3480 UDP/TLS/RTP/SAVPF 111 97 0 13 101')
  assert.ok(audio.includes('a=setup:actpass'))
  for (const bad of ['a=crypto:', 'a=cryptoscale:', 'G722', 'CN/16000', 'SATINFB']) assert.ok(!serviceOffer.sdp.includes(bad), bad)
  assert.ok(audio.includes('a=rtpmap:97 RED/48000/2'))
  assert.ok(serviceOfferParts.session.includes('a=group:BUNDLE 0 1 2 3 5 6'))
})

test('ngcToLocal Angebot: Videocodecs gefiltert, Platzhalter-SSRC der Empfangszeile fällt weg', () => {
  const camera = serviceOfferParts.media[1]
  assert.equal(camera[0], 'm=video 3480 UDP/TLS/RTP/SAVPF 122 123')
  assert.ok(!camera.some((l) => l.includes('x-h264uc')))
  assert.deepEqual(attrs(camera, 'ssrc'), [])
  assert.ok(camera.includes('a=recvonly'))
  assert.ok(camera.includes('b=AS:5910'))
  assert.equal(serviceOffer.media[1].direction, 'recvonly')
  assert.equal(attrs(serviceOfferParts.media[2], 'ssrc').length, 2)
})

test('ngcToLocal Angebot: Gegenseite ohne Codecwechsel behält nur ihren ersten Audiocodec', () => {
  const fixed = edit(fx('service-meeting-offer.sdp'), (q) => {
    q.media[0].splice(2, 0, 'a=x-mediasettings:codecswitchunsupported')
  })
  const audio = parts(ngcToLocal(fixed, { type: 'offer', meeting: true }).sdp).media[0]
  assert.equal(audio[0], 'm=audio 3480 UDP/TLS/RTP/SAVPF 111 13 101')
})

test('ngcToLocal: abgeschaltetes Audio bleibt als inaktive PCMU-Zeile im BUNDLE', () => {
  const noAudio = edit(fx('service-p2p-answer.sdp'), (q) => {
    q.media[0] = ['m=audio 0 RTP/SAVP 34', 'a=mid:0', 'a=label:main-audio']
  })
  const back = parts(ngcToLocal(noAudio, { type: 'answer', localSdp: p2pOffer }).sdp)
  assert.deepEqual(back.media[0], [
    'm=audio 9 UDP/TLS/RTP/SAVPF 0',
    'c=IN IP4 10.10.10.10',
    'a=mid:0',
    'a=ice-ufrag:svcp',
    'a=ice-pwd:svcpwd00000000000000p2p',
    'a=fingerprint:sha-256 01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF',
    'a=setup:active',
    'a=inactive',
    'a=rtcp-mux',
    'a=rtpmap:0 PCMU/8000'
  ])
  assert.ok(back.session.includes('a=group:BUNDLE 0 1 3'))
})

test('ngcToLocal: ohne BUNDLE-Gruppe bleibt nur die erste aktive m-Zeile', () => {
  const noBundle = edit(fx('service-p2p-answer.sdp'), (q) => {
    q.session = q.session.filter((l) => !l.startsWith('a=group:'))
  })
  const back = parts(ngcToLocal(noBundle, { type: 'answer', localSdp: p2pOffer }).sdp)
  assert.deepEqual(back.media.map((m) => m[0].split(' ')[1]), ['50010', '0', '0', '0'])
  assert.ok(back.session.includes('a=group:BUNDLE 0'))
})

test('ngcToLocal: Antwort ohne mid übernimmt die eigene mid an derselben Stelle', () => {
  const noMid = fx('service-p2p-answer.sdp').replace(/a=mid:\d+\r\n/g, '')
  const back = ngcToLocal(noMid, { type: 'answer', localSdp: p2pOffer })
  assert.deepEqual(back.media.map((m) => m.mid), ['0', '1', '2', '3'])
})

// ---------- Rundlauf ----------

test('Rundlauf: eigenes Angebot über den Dialekt behält mids, Richtungen, Codecs und ICE', () => {
  for (const [offer, labels, meeting] of [
    [p2pOffer, p2pLabels, false],
    [meetingOffer, meetingLabels, true]
  ] as const) {
    const ngc = localToNgc(offer, { type: 'offer', labels, meeting, random: RANDOM })
    const back = ngcToLocal(ngc, { type: 'offer', meeting })
    const before = parts(offer).media
    const after = parts(back.sdp).media
    assert.deepEqual(
      back.media.map((m) => `${m.mid}:${m.kind}:${m.direction}`),
      before.map((m) => `${attrs(m, 'mid')[0].slice(6)}:${m[0].slice(2).split(' ')[0]}:${m.find((l) => /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(l))?.slice(2) ?? 'sendrecv'}`)
    )
    for (let i = 0; i < before.length; i++) {
      assert.deepEqual(attrs(after[i], 'ice-ufrag'), attrs(before[i], 'ice-ufrag'))
      assert.deepEqual(attrs(after[i], 'fingerprint'), attrs(before[i], 'fingerprint'))
      if (before[i][0].startsWith('m=video')) assert.deepEqual(after[i][0].split(' ').slice(3), before[i][0].split(' ').slice(3))
    }
    assert.equal(attrs(after[0], 'candidate').length, attrs(before[0], 'candidate').length)
  }
})
