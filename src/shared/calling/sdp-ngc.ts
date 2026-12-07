// Umwandlung zwischen Chromiums SDP und dem Teams-Dialekt application/sdp-ngc-1.0.
//
// Nachgebaut nach dem Verhalten des Teams-Browser-Stacks (Chunk calling-pluginless). Teams kennt drei Ketten von
// SDP-Modifikatoren, die hier als je eine Funktion stehen:
//   mungeLocal  – Chromiums createOffer/createAnswer-Ergebnis vor setLocalDescription
//   localToNgc  – pc.localDescription nach dem ICE-Sammeln, als Angebot oder Antwort an den Dienst
//   ngcToLocal  – Beschreibung vom Dienst, vor setRemoteDescription
// Standardwerte sind die des Teams-Browserpfads für Chromium (Grundeinstellungen plus Chromium-Vorgaben), ohne
// Werte, die der Dienst zur Laufzeit per ECS setzt. Schalter, die hier fest eingestellt sind, nennt der Kommentar
// am jeweiligen Schritt mit ihrem Teams-Namen.

export type MediaLabel = 'main-audio' | 'main-video' | 'applicationsharing-video' | 'data'
export type Direction = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive'

// Inhaltstyp des SDP-Blobs in mediaContent; eingehend nimmt Teams auch 0.5 an
export const NGC_CONTENT_TYPE = 'application/sdp-ngc-1.0'
export const NGC_CONTENT_TYPES = ['application/sdp-ngc-0.5', 'application/sdp-ngc-1.0']

// Anzahl der Video-m-Zeilen in Besprechungen (numVideoChannelsGvc, mediaAgentSettings der Web-App)
export const MEETING_VIDEO_CHANNELS = 6

// Teams-Vorgaben
const MAX_BANDWIDTH_KBPS = 7000 // maxBandwidthInKbps
const AUDIO_BANDWIDTH_KBPS = 90 // audioBandwidthInKbps
const VIDEO_BANDWIDTH_SHARE = 0.3 // videoBandwidthAllocation, Rest geht ans Teilen
// Eigene Vorgabe, nicht von Teams: Startwert der Bandbreitenschätzung beim Teilen. 1750 ist in Teams' RES_TABLE
// die kleinste Rate für 1080p.
const SHARE_START_BITRATE_KBPS = 1750
const SCTP_PORT = 5000
const H264_SEND_PROFILE = '42C02A' // h264SendProfileOverride, in die Gegenseiten-Beschreibung geschrieben
const H264_PROFILE_MEETING = '64001f' // h264SdpProfileMultiparty, eigene Empfangsangabe in Besprechungen
const AUDIO_SIGNALING_FB = 'app recv:dsh' // webrtcAudioChannelSignalingFeedback
const VIDEO_SIGNALING_FB = 'app send:src recv:src,vc' // webrtcVideoChannelSignalingFeedback
const REDUCED_RTCP_FB = ['goog-remb', 'transport-cc', 'ccm/fir', 'nack', 'nack/pli'] // reduceRtcpFbInSdp
const MSRTC_RED_PT = 97
const FAKE_AUDIO_SSRC = 0xfa17fa17
const DUMMY_IP = '10.10.10.10'

// Empfangsgrenzen für H.264 (max-fs in Makroblöcken, max-fps in Hundertstel): Video 1080p/30, Teilen 1080p/15
const RECV_CAPS = {
  video: { maxFs: 8160, maxMbps: 244800, maxFps: 3000 },
  sharing: { maxFs: 8160, maxMbps: 135000, maxFps: 1500 }
}

const URI_ABS_SEND_TIME = 'http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time'
const URI_TRANSPORT_CC = 'http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01'
const URI_VLA = 'http://www.webrtc.org/experiments/rtp-hdrext/video-layers-allocation00'
const URI_VLA_NON_ADV = URI_VLA + '-non-advertised'
const URIS_DROPPED = ['urn:ietf:params:rtp-hdrext:csrc-audio-level', 'http://www.webrtc.org/experiments/rtp-hdrext/playout-delay']
const ENCODED_URIS = [URI_ABS_SEND_TIME, URI_TRANSPORT_CC]

// Präfix der msid je Label, wenn die Gegenseite keine Stream-ID schickt
const MSID_PREFIX: Record<string, string> = { 'main-audio': 'mainAudio-', 'main-video': 'mainVideo-', 'applicationsharing-video': 'applicationsharingVideo-' }

// Erlaubte Videocodecs in dieser Reihenfolge (allowedVideoCodecs); rtx nur zu einem behaltenen Codec
const VIDEO_CODECS = ['h264', 'av1', 'rtx']

// Audiocodecs, die Chromium kann (für Gegenseiten ohne Codecwechsel)
const CHROMIUM_AUDIO_CODECS = ['opus', 'red', 'g722', 'pcmu', 'pcma', 'cn', 'telephone-event']

// Teams' eigene wasm-Audiocodecs mit festem Payload-Typ; der Browserpfad nutzt sie nicht und entfernt sie
const CUSTOM_AUDIO_CODECS = [
  { codec: 'SATINFB', pt: 109 },
  { codec: 'x-much2', pt: 113 },
  { codec: 'x-much3', pt: 96 }
]

const DIRECTIONS = ['sendrecv', 'sendonly', 'recvonly', 'inactive']

// Reihenfolge der Attribute im Teams-Schreiber (sdp-transform-Grammatik, Teams' x-Attribute vorangestellt).
// Attribute, die die Grammatik nicht kennt, verwirft Teams in ausgehenden m-Zeilen.
const NGC_ORDER = [
  'x-multi-stream', 'x-data-protocol', 'x-mediasettings', 'x-signaling-fb', 'x-caps', 'x-source-streamid', 'x-source',
  'x-ssrc-range', 'x-mediabw', 'x-candidate-ipv6', 'rtcp-fb x-message', 'cryptoscale', 'rtpmap', 'fmtp', 'control', 'rtcp',
  'rtcp-fb trr-int', 'rtcp-fb', 'extmap', 'extmap-allow-mixed', 'crypto', 'setup', 'connection', 'mid', 'msid', 'ptime',
  'maxptime', 'direction', 'ice-lite', 'ice-ufrag', 'ice-pwd', 'fingerprint', 'candidate', 'end-of-candidates',
  'remote-candidates', 'ice-options', 'ssrc', 'ssrc-group', 'msid-semantic', 'group', 'rtcp-mux', 'rtcp-rsize', 'sctpmap',
  'x-google-flag', 'rid', 'imageattr', 'simulcast', 'framerate', 'source-filter', 'bundle-only', 'label', 'sctp-port',
  'max-message-size', 'ts-refclk', 'mediaclk', 'keywords', 'content', 'floorctrl', 'confid', 'userid', 'floorid'
]
const NGC_RANK = new Map(NGC_ORDER.map((n, i) => [n, i]))

// ---------- Optionen und Ergebnis ----------

export interface LocalToNgcOptions {
  type: 'offer' | 'answer'
  // Rolle jeder m-Zeile nach a=mid; fehlt eine mid, gilt die Art (audio, video, Daten)
  labels: Record<string, MediaLabel>
  // Besprechung oder Gruppenanruf (Teams: isConference/multiParty); schaltet die Multiparty-Varianten der Regeln
  meeting?: boolean
  // b=CT der Sitzung; Teams: 7000
  maxBandwidthKbps?: number
  // DTLS-Rolle aus der letzten Aushandlung; ersetzt actpass in Folgeangeboten (Teams merkt sie je m-Zeile)
  dtlsRole?: 'active' | 'passive'
  // Richtung der Daten-m-Zeile; Teams setzt die Daten-Modalität, normal sendrecv
  dataDirection?: Direction
  // SSRC je mid für Simulcast-m-Zeilen ohne a=ssrc (Teams vergibt einen Block von 100 und behält ihn)
  simulcastSsrcs?: Record<string, number>
  // cname der Empfangs-SSRC in Besprechungen
  cname?: string
  // Gegenseite hat VLA schon angeboten (dann keine Umbenennung auf -non-advertised)
  remoteVla?: boolean
  // Zufallsquelle im Bereich [0, 1) für SSRCs und cname; Tests setzen sie fest
  random?: () => number
}

export interface NgcToLocalOptions {
  type: 'offer' | 'answer'
  meeting?: boolean
  // Aktuelle lokale Beschreibung (pc.localDescription.sdp). Bei Antworten nötig für: mid fehlender m-Zeilen,
  // Simulcast-Rückkehr (a=rid/a=simulcast:recv) und Teams' sendonly-Korrektur. Bei Folgeangeboten für Simulcast.
  localSdp?: string
  // Obergrenze für die Video-Bandbreite (b=AS = Grenze − 90 kbit/s); Teams: 7000
  maxBandwidthKbps?: number
  // Simulcast-Ebenen, die pausiert starten (~ in a=simulcast). Teams pausiert anfangs alle und schaltet sie über
  // Nachrichten des Medienservers frei; ohne diese Steuerung bleiben sie hier aktiv.
  pausedRids?: string[]
  // Richtung je Modalität, wie die App sie gesetzt hat (Teams: modalities). Fehlt sie, gilt die Richtung der ersten
  // eigenen m-Zeile des Labels in localSdp.
  modalities?: Partial<Record<MediaLabel, Direction>>
  // cname für SSRCs, die aus a=x-ssrc-range entstehen
  cname?: string
  random?: () => number
}

export interface NgcMediaInfo {
  mid: string
  // a=label der Gegenseite, sonst aus der Art abgeleitet
  label: MediaLabel | string
  kind: 'audio' | 'video' | 'application'
  // Richtung in der umgewandelten Beschreibung (Sicht der Gegenseite)
  direction: string
  // a=x-source-streamid; Teams nimmt ohne Attribut den Index der m-Zeile + 10 als streamMsid
  sourceStreamId?: string
  disabled: boolean
  // H.264-Empfangsgrenzen der Gegenseite aus ihrem fmtp (max-fps in Bildern/s, max-br in bit/s)
  recvCaps?: { maxFs?: number; maxMbps?: number; maxFps?: number; maxBr?: number }
}

export interface NgcToLocalResult {
  sdp: string
  media: NgcMediaInfo[]
}

export interface MungeLocalOptions {
  type: 'offer' | 'answer'
  meeting?: boolean
}

export interface PlannedMedia {
  label: MediaLabel
  kind: 'audio' | 'video' | 'application'
  direction: Direction
}

export interface OfferPlanOptions {
  meeting?: boolean
  // Richtung der Kamera-Modalität: 1:1 Standard inactive, Besprechung recvonly
  video?: Direction
  // Richtung der Teilen-Modalität: Standard inactive (1:1) bzw. recvonly; beim Teilen sendonly
  sharing?: Direction
  // Video-m-Zeilen in Besprechungen; Standard MEETING_VIDEO_CHANNELS
  videoChannels?: number
}

// ---------- Plan für das eigene Angebot ----------

// m-Zeilen in Teams' Reihenfolge: Audio, Video × N, Teilen, Daten. Der Aufrufer legt dafür Transceiver in dieser
// Reihenfolge an (addTransceiver mit der Richtung) und danach den Datenkanal. Teams legt in 1:1-Anrufen Video und
// Teilen immer an (inaktiv, wenn nicht gebraucht); in Besprechungen empfangen alle Video-m-Zeilen, nur die erste
// sendet die eigene Kamera.
export function offerPlan(opts: OfferPlanOptions = {}): PlannedMedia[] {
  const meeting = !!opts.meeting
  const video = opts.video ?? (meeting ? 'recvonly' : 'inactive')
  const sharing = opts.sharing ?? (meeting ? 'recvonly' : 'inactive')
  const channels = meeting ? Math.max(1, opts.videoChannels ?? MEETING_VIDEO_CHANNELS) : 1
  const plan: PlannedMedia[] = [{ label: 'main-audio', kind: 'audio', direction: 'sendrecv' }]
  for (let i = 0; i < channels; i++) plan.push({ label: 'main-video', kind: 'video', direction: i === 0 ? video : withoutSend(video) })
  plan.push({ label: 'applicationsharing-video', kind: 'video', direction: sharing })
  plan.push({ label: 'data', kind: 'application', direction: 'sendrecv' })
  return plan
}

// Labels je mid nach der Reihenfolge der m-Zeilen (Plan oder Labelliste in derselben Reihenfolge)
export function labelsByOrder(sdp: string, plan: (PlannedMedia | MediaLabel)[]): Record<string, MediaLabel> {
  const labels: Record<string, MediaLabel> = {}
  parse(sdp).media.forEach((s, i) => {
    const m = mid(s)
    const p = plan[i]
    if (m !== undefined && p) labels[m] = typeof p === 'string' ? p : p.label
  })
  return labels
}

// Codec-Reihenfolge für setCodecPreferences auf Video-Transceivern: H.264 vor AV1, dazu rtx, sonst nichts.
// Teams filtert dasselbe im SDP (filterCodecsInSdp); mit den Präferenzen ist mungeLocal hierfür ein No-op.
export function videoCodecPreferences<T extends { mimeType: string }>(codecs: T[]): T[] {
  return VIDEO_CODECS.flatMap((c) => codecs.filter((x) => x.mimeType.toLowerCase() === `video/${c}`))
}

// ---------- Chromium → Dienst ----------

// Chromiums lokale Beschreibung (nach setLocalDescription und dem ICE-Sammeln) als sdp-ngc-Blob
export function localToNgc(sdp: string, opts: LocalToNgcOptions): string {
  const d = parse(sdp)
  const offer = opts.type === 'offer'
  const meeting = !!opts.meeting
  const random = opts.random ?? Math.random
  const labelOf = (s: Section): string => opts.labels[mid(s) ?? ''] ?? defaultLabel(s.type)

  // mDNS-Kandidaten raus, Standardadresse auf einen echten Kandidaten (iceCandidateFilterMDns)
  for (const s of d.media) fixLocalCandidates(s, d)
  // bundle-only-Zeilen bekommen Port 9
  for (const s of d.media) if (s.port === 0 && has(s.lines, 'bundle-only')) s.port = 9
  // Schritte, die Teams schon vor setLocalDescription macht und die hier nur entfernen (filterCodecsInSdp,
  // removeRtcpRsizeFromLocalSdp); nach mungeLocal ändern sie nichts mehr
  if (offer) for (const s of d.media) if (s.type === 'video') filterVideoCodecs(s)
  removeAttr(firstOfType(d, 'audio'), 'rtcp-rsize')

  // Datenkanal als m=x-data mit Pseudo-Codecs und eigener SSRC
  for (const s of d.media) {
    if (s.type !== 'application') continue
    s.type = 'x-data'
    s.fmts = ['127', '126']
    if (s.port === 0) continue
    const ssrc = dataSsrc(d, random)
    s.lines = s.lines.filter((l) => !isDirection(l))
    s.lines.push('a=rtpmap:127 x-data/90000', 'a=rtpmap:126 rtx/90000', 'a=fmtp:126 apt=127', `a=x-ssrc-range:${ssrc}-${ssrc}`)
    if (!has(s.lines, 'rtcp-mux')) s.lines.push('a=rtcp-mux')
    s.lines.push('a=x-data-protocol:sctp', `a=${opts.dataDirection ?? 'sendrecv'}`)
  }
  // Bandbreite der Sitzung
  d.session = d.session.filter((l) => !l.startsWith('b='))
  d.session.push(`b=CT:${opts.maxBandwidthKbps ?? MAX_BANDWIDTH_KBPS}`)
  // Labels
  for (const s of d.media) setAttr(s.lines, 'label', labelOf(s))
  // CN/16000 raus
  removeCodec(firstOfType(d, 'audio'), { codec: 'CN', rate: 16000 })
  // Folgeangebot: ausgehandelte DTLS-Rolle statt actpass
  if (offer && opts.dtlsRole) for (const s of d.media) if (s.port !== 0 && value(s.lines, 'setup') === 'actpass') setAttr(s.lines, 'setup', opts.dtlsRole)

  // Simulcast: rid/simulcast raus, eine SSRC rein, später x-ssrc-range über 100 SSRCs
  const simulcast = new Set<Section>()
  for (const s of d.media) {
    if (s.port === 0 || !values(s.lines, 'simulcast').some((v) => v.trim().startsWith('send'))) continue
    removeAttr(s, 'rid')
    removeAttr(s, 'simulcast')
    if (!has(s.lines, 'ssrc')) {
      const ssrc = opts.simulcastSsrcs?.[mid(s) ?? ''] ?? 1 + Math.floor(random() * (0xffffff00 - 100))
      s.lines.push(`a=ssrc:${ssrc} fake_attribute:fake_value`)
    }
    simulcast.add(s)
  }
  // Besprechung: VLA als -non-advertised anbieten, solange die Gegenseite es nicht kennt (enableNonAdvVlaMultiparty)
  if (meeting && !opts.remoteVla) for (const s of d.media) if (isVideoLabel(labelOf(s))) renameExt(s, URI_VLA, URI_VLA_NON_ADV)
  // Besprechung: Empfangs-m-Zeilen tragen genau eine SSRC mit cname (enableOutgoingOutSdpReceiveSsrcFixup)
  if (meeting) {
    const cname = opts.cname ?? randomCname(random)
    for (const s of d.media) {
      const dir = direction(s)
      if (s.port === 0 || (dir !== 'recvonly' && dir !== 'inactive')) continue
      const first = firstSsrc(s)
      const id = first ?? (s.type === 'audio' ? FAKE_AUDIO_SSRC : s.type === 'video' ? 1 : undefined)
      if (id === undefined) continue
      removeAttr(s, 'ssrc')
      s.lines.push(`a=ssrc:${id} cname:${cname}`)
    }
  }
  for (const s of d.media) {
    if (s.port === 0) continue
    // Erweiterungen, die der Dienst nicht will (enableOutgoingExtensionsFixup)
    s.lines = s.lines.filter((l) => !(attrName(l) === 'extmap' && URIS_DROPPED.includes(extUri(l))))
    if (s.type !== 'video') continue
    // sps-pps-idr-in-keyframe nur lokal
    for (const r of rtps(s)) if (r.codec.toLowerCase() === 'h264') editFmtp(s, r.pt, (p) => p.delete('sps-pps-idr-in-keyframe'))
    collapseRtcpFb(s)
  }
  // Besprechung: RED heißt im Dialekt RED/8000 (redReceiveEnabledMultiparty)
  if (meeting) {
    const audio = firstOfType(d, 'audio')
    const red = audio && firstCodec(audio, { codec: 'red', rate: 48000, channels: 2 })
    if (audio && red) replaceRtpmap(audio, red.pt, 'RED/8000')
  }
  setBundle(d)

  toMsSdp(d, offer, labelOf, simulcast)
  addRecvCaps(d, meeting)
  return writeNgc(d)
}

// Teams' toMsSdp: Profil, Labels, x-ssrc-range, Kandidaten, x-signaling-fb, kodierte Erweiterungs-URIs
function toMsSdp(d: Sdp, offer: boolean, labelOf: (s: Section) => string, simulcast: Set<Section>): void {
  setAttr(d.session, 'msid-semantic', ' WMS *')
  const sessionFp = value(d.session, 'fingerprint')
  d.session = d.session.filter((l) => attrName(l) !== 'fingerprint')
  for (const s of d.media) {
    s.proto = 'RTP/SAVP'
    if (!has(s.lines, 'label')) setAttr(s.lines, 'label', labelOf(s))
    if (s.port === 0) {
      // Abgeschaltete m-Zeile: nur mid und Label, Payload 34
      s.lines = s.lines.filter((l) => attrName(l) === 'mid' || attrName(l) === 'label')
      s.fmts = ['34']
      continue
    }
    const first = firstSsrc(s)
    if (first !== undefined && !has(s.lines, 'x-multi-stream')) {
      const range = simulcast.has(s) && sends(direction(s)) ? 99 : 0
      setAttr(s.lines, 'x-ssrc-range', `${first}-${first + range}`)
    }
    if (sessionFp) setAttr(s.lines, 'fingerprint', sessionFp)
    candidatesToMs(s, d)
    if (offer) s.lines = s.lines.map((l) => (attrName(l) === 'rtcp' ? `a=rtcp:${s.port}` : l))
    else removeAttr(s, 'rtcp')
    // Unbekannte Attribute verwirft Teams' Parser (z. B. a=rtcp-xr)
    s.lines = s.lines.filter((l) => !l.startsWith('a=') ? 'icb'.includes(l[0]) : NGC_RANK.has(rankKey(l)))
    s.lines = s.lines.map((l) => (attrName(l) === 'extmap' && ENCODED_URIS.includes(extUri(l)) ? l.replace(extUri(l), extUri(l).replace(/\//g, '\\')) : l))
    if (s.type === 'audio') setAttr(s.lines, 'x-signaling-fb', `* x-message ${AUDIO_SIGNALING_FB}`)
    else if (s.type === 'video') setAttr(s.lines, 'x-signaling-fb', `* x-message ${VIDEO_SIGNALING_FB}`)
  }
}

// H.264-Empfangsgrenzen an den ersten H.264-Payload jeder Video-m-Zeile (Teams' Empfangs-Capabilities)
function addRecvCaps(d: Sdp, meeting: boolean): void {
  for (const s of d.media) {
    if (s.port === 0 || s.type !== 'video') continue
    const h264 = firstCodec(s, { codec: 'h264', rate: 90000 })
    if (!h264) continue
    const caps = value(s.lines, 'label') === 'applicationsharing-video' ? RECV_CAPS.sharing : RECV_CAPS.video
    editFmtp(s, h264.pt, (p) => {
      if (meeting) {
        p.delete('profile-level-id')
        p.set('profile-level-id', H264_PROFILE_MEETING)
      } else if (!p.has('profile-level-id')) p.set('profile-level-id', H264_SEND_PROFILE)
      if (!p.has('max-fs')) p.set('max-fs', String(caps.maxFs))
      if (!p.has('max-mbps')) p.set('max-mbps', String(caps.maxMbps))
      if (!p.has('max-fps')) p.set('max-fps', String(caps.maxFps))
    })
  }
}

// ---------- Dienst → Chromium ----------

export function ngcToLocal(sdp: string, opts: NgcToLocalOptions): NgcToLocalResult {
  const d = parse(sdp)
  const offer = opts.type === 'offer'
  const meeting = !!opts.meeting
  const local = opts.localSdp ? parse(opts.localSdp) : undefined
  const cname = opts.cname ?? randomCname(opts.random ?? Math.random)

  // Angaben für den Aufrufer, bevor Labels und fmtp-Grenzen verschwinden
  const labels = d.media.map((s) => value(s.lines, 'label') || defaultLabel(s.type))
  const sourceIds = d.media.map((s) => value(s.lines, 'x-source-streamid'))
  const caps = d.media.map((s) => recvCaps(s))
  const labelAt = (s: Section): string => labels[d.media.indexOf(s)] ?? defaultLabel(s.type)
  const localAt = (s: Section): Section | undefined => local?.media[d.media.indexOf(s)]

  // Antwort ohne mid: mid der eigenen m-Zeile an derselben Stelle (sonst lehnt Chromium ab)
  if (!offer) for (const s of d.media) if (!has(s.lines, 'mid') && localAt(s)) setAttr(s.lines, 'mid', mid(localAt(s)!) ?? '')

  fromMsSdp(d, offer, labelAt, cname)
  // Gegenseite kann den Codec nicht wechseln: nur ihren ersten für Chromium brauchbaren Audiocodec behalten
  if (offer && d.media.some((s) => s.type === 'audio' && values(s.lines, 'x-mediasettings').some((v) => v.includes('codecswitchunsupported')))) {
    primaryAudioOnly(firstOfType(d, 'audio'))
  }

  // Abgeschaltete m-Zeilen schlank neu aufbauen
  let nextMid = d.media.reduce((n, s) => Math.max(n, (parseInt(mid(s) ?? '', 10) + 1) || 0), 0)
  for (const s of d.media) {
    if (s.port !== 0) continue
    const m = mid(s) ?? (localAt(s) && mid(localAt(s)!)) ?? String(nextMid++)
    disable(s, m)
  }
  // Teams' Signal-Feedback raus (enableIncomingRemoveMsRTCAttributes)
  for (const s of d.media) if (s.port !== 0) removeAttr(s, 'x-signaling-fb')
  // Ohne BUNDLE-Gruppe nur die erste aktive m-Zeile behalten (enableIncomingNoBundleInAnswerFixup)
  if (!bundleGroup(d)) {
    let kept = false
    for (const s of d.media) {
      if (!kept && s.port !== 0) {
        kept = true
        const m = localAt(s) && mid(localAt(s)!)
        if (m !== undefined) setAttr(s.lines, 'mid', m)
      } else s.port = 0
    }
    if (kept) d.session.push('a=group:BUNDLE')
  }
  // Modalität, die nur sendet (Teilen beim Präsentieren): alle ihre m-Zeilen bekommen von der Gegenseite recvonly
  // (enableIncomingSendOnlyModalityFixup)
  for (const s of d.media) {
    if (s.port === 0) continue
    const label = labelAt(s)
    const own = opts.modalities ? undefined : local && firstLocalOfLabel(d, local, labels, label)
    const sendOnly = opts.modalities ? opts.modalities[label as MediaLabel] === 'sendonly' : !!own && direction(own) === 'sendonly'
    if (sendOnly && direction(s) !== 'recvonly') setDirection(s, 'recvonly')
  }
  // Abgeschaltetes Audio als inaktive m-Zeile mit Transport, damit BUNDLE hält (enableIncomingNoAudioFixup)
  const audio = firstOfType(d, 'audio')
  if (audio && audio.port === 0) {
    const ref = d.media.find((s) => has(s.lines, 'ice-ufrag'))
    if (ref) reviveAudio(audio, ref)
  }
  if (audio) {
    removeCodec(audio, { codec: 'CN', rate: 16000 })
    removeCodec(audio, { codec: 'g722', rate: 8000, channels: 2 })
    // DTX für Opus (enforceOpusFmtp)
    const opus = firstCodec(audio, { codec: 'opus', rate: 48000, channels: 2 })
    if (opus)
      editFmtp(audio, opus.pt, (p) => {
        p.delete('usedtx')
        p.set('usedtx', '1')
      })
    for (const c of CUSTOM_AUDIO_CODECS) {
      removeCodec(audio, { codec: c.codec, rate: 48000, channels: 2, pt: c.pt })
      removeCodec(audio, { codec: 'L16', rate: 48000, channels: 2, pt: c.pt })
    }
  }
  for (const s of d.media) {
    if (s.port === 0 || s.type !== 'video') continue
    // H.264: nur Grundparameter, Profil 42C02A, damit Chromium bis Level 4.2 sendet
    const h264 = firstCodec(s, { codec: 'h264', rate: 90000 })
    if (h264 && fmtpOf(s, h264.pt) !== undefined) {
      editFmtp(s, h264.pt, (p) => {
        const keep = new Map<string, string | undefined>()
        for (const k of ['level-asymmetry-allowed', 'packetization-mode', 'profile-level-id']) if (p.has(k)) keep.set(k, k === 'profile-level-id' ? H264_SEND_PROFILE : p.get(k))
        p.clear()
        for (const [k, v] of keep) p.set(k, v)
      })
    }
  }
  fixReceiveSsrcs(d)
  // Profil UDP/TLS/RTP/SAVPF (bzw. RTP/SAVPF ohne DTLS), SDES weg, wenn DTLS da ist
  const dtls = has(d.session, 'fingerprint') || d.media.some((s) => has(s.lines, 'fingerprint'))
  for (const s of d.media) {
    if (s.type === 'application') continue
    if (has(s.lines, 'fingerprint')) removeAttr(s, 'crypto')
    s.proto = dtls ? 'UDP/TLS/RTP/SAVPF' : 'RTP/SAVPF'
  }
  // Simulcast zurück, wenn die eigene m-Zeile es sendet (enableIncomingSimulcastFromMsSDPMediaFixup)
  if (local) {
    for (const s of d.media) {
      const own = localAt(s)
      if (s.port === 0 || !own || has(s.lines, 'rid') || has(s.lines, 'simulcast')) continue
      if (!values(own.lines, 'simulcast').some((v) => v.trim().startsWith('send'))) continue
      const rids = values(own.lines, 'rid').filter((v) => /\ssend\b/.test(v)).map((v) => v.split(' ')[0])
      if (!rids.length) continue
      for (const r of rids) s.lines.push(`a=rid:${r} recv`)
      s.lines.push(`a=simulcast:recv ${rids.map((r) => (opts.pausedRids?.includes(r) ? '~' : '') + r).join(';')}`)
    }
  }
  if (!has(d.session, 'extmap-allow-mixed')) d.session.push('a=extmap-allow-mixed')
  for (const s of d.media) s.lines = s.lines.map((l) => (attrName(l) === 'extmap' ? l.replace(/\\/g, '/') : l))
  // VLA: in Besprechungen zurück auf den echten Namen und behalten, sonst raus (allowRemoteVla nur Multiparty)
  for (const s of d.media) {
    const video = isVideoLabel(labelAt(s))
    if (meeting && video) renameExt(s, URI_VLA_NON_ADV, URI_VLA)
    if (!(meeting && video)) s.lines = s.lines.filter((l) => !(attrName(l) === 'extmap' && extUri(l) === URI_VLA))
  }
  applyBandwidth(d, opts.maxBandwidthKbps ?? MAX_BANDWIDTH_KBPS, labelAt)
  applyShareStartBitrate(d, labelAt, (s) => {
    const own = opts.modalities ? opts.modalities[labelAt(s) as MediaLabel] : localAt(s) && direction(localAt(s)!)
    return own === 'sendonly' || own === 'sendrecv'
  })
  // m=x-data zurück zu m=application (SCTP über DTLS); ohne BUNDLE-Zugehörigkeit abgelehnt
  const group = bundleGroup(d)
  for (const s of d.media) {
    if (s.type !== 'x-data') continue
    const m = mid(s)
    if (!group || m === undefined || !group.includes(m)) s.port = 0
    s.type = 'application'
    s.proto = 'UDP/DTLS/SCTP'
    s.fmts = ['webrtc-datachannel']
    if (!has(s.lines, 'sctp-port')) s.lines.push(`a=sctp-port:${SCTP_PORT}`)
    s.lines = s.lines.filter((l) => !['x-data-protocol', 'rtpmap', 'fmtp', 'rtcp', 'rtcp-mux', 'extmap', 'ssrc', 'ssrc-group', 'x-ssrc-range'].includes(attrName(l) ?? ''))
  }
  // Angebot der Gegenseite: Videocodecs wie im eigenen Angebot filtern
  if (offer) for (const s of d.media) if (s.type === 'video') filterVideoCodecs(s)
  for (const s of d.media) {
    if (s.port === 0 || s.type !== 'video') continue
    for (const r of rtps(s)) if (r.codec.toLowerCase() === 'rtx') editFmtp(s, r.pt, (p) => p.delete('rtx-time'))
  }
  if (meeting) {
    // transport-cc auch für Opus (webrtcInjectTransportCCAudioMultiparty)
    for (const s of d.media) {
      if (s.port === 0 || s.type !== 'audio' || !s.lines.some((l) => attrName(l) === 'extmap' && extUri(l) === URI_TRANSPORT_CC)) continue
      const opus = rtps(s).find((r) => r.codec.toLowerCase() === 'opus')
      if (opus && !values(s.lines, 'rtcp-fb').includes(`${opus.pt} transport-cc`)) insertAfterCodec(s, opus.pt, `a=rtcp-fb:${opus.pt} transport-cc`)
    }
  }
  for (const s of d.media) removeAttr(s, 'label')
  if (meeting && audio) {
    // RED/8000 des Dialekts → red/48000/2 mit Opus-Redundanz
    const opus = firstCodec(audio, { codec: 'opus', rate: 48000, channels: 2 })
    const red = firstCodec(audio, { codec: 'RED', rate: 8000 })
    if (red) {
      replaceRtpmap(audio, red.pt, `${red.codec}/48000/2`)
      if (opus) setFmtp(audio, red.pt, `${opus.pt}/${opus.pt}`)
      removeCodec(audio, { codec: 'RED', rate: 8000 })
    }
  }
  removeAttr(audio, 'rtcp-rsize')
  setBundle(d)

  const media = d.media.map((s, i) => {
    const info: NgcMediaInfo = {
      mid: mid(s) ?? '',
      label: labels[i],
      kind: s.type === 'audio' || s.type === 'video' ? s.type : 'application',
      direction: direction(s) ?? 'sendrecv',
      disabled: s.port === 0
    }
    if (sourceIds[i] !== undefined) info.sourceStreamId = sourceIds[i]
    if (caps[i]) info.recvCaps = caps[i]
    return info
  })
  return { sdp: write(d), media }
}

// Teams' fromMsSdp: SSRCs aus x-ssrc-range, msid-Präfixe, actpass im Angebot, Kandidaten und URIs zurück
function fromMsSdp(d: Sdp, offer: boolean, labelAt: (s: Section) => string, cname: string): void {
  if (d.media.some((s) => has(s.lines, 'ssrc') || has(s.lines, 'x-ssrc-range'))) setAttr(d.session, 'msid-semantic', ' WMS *')
  for (const s of d.media) {
    if (s.port === 0) {
      if (!direction(s)) s.lines.push('a=inactive')
      continue
    }
    streamsFromMs(s, labelAt(s), cname)
    removeAttr(s, 'cryptoscale')
    if (offer && has(s.lines, 'fingerprint')) setAttr(s.lines, 'setup', 'actpass')
    // SDES: Schlüssel mit MKI raus, Lebensdauer abschneiden
    s.lines = s.lines.filter((l) => !(attrName(l) === 'crypto' && /\|\d+:\d+/.test(l))).map((l) => (attrName(l) === 'crypto' ? l.replace(/\|2\^\d+/, '') : l))
    if (has(s.lines, 'remote-candidates')) s.lines = s.lines.filter((l) => !['candidate', 'x-candidate-ipv6', 'remote-candidates'].includes(attrName(l) ?? ''))
    candidatesFromMs(s)
    s.lines = s.lines.filter((l) => rankKey(l) !== 'rtcp-fb x-message')
    s.lines = s.lines.map((l) => {
      if (attrName(l) !== 'extmap') return l
      const uri = ENCODED_URIS.find((u) => extUri(l) === u.replace(/\//g, '\\'))
      return uri ? l.replace(extUri(l), uri) : l
    })
  }
}

function streamsFromMs(s: Section, label: string, cname: string): void {
  const prefix = MSID_PREFIX[label] ?? ''
  const fix = (stream: string, track: string): string => (stream === '-' ? `${prefix}${stream} ${prefix}${track}` : `${stream} ${track}`)
  const msid = value(s.lines, 'msid')
  if (msid !== undefined) {
    const ssrcLines = s.lines.filter((l) => attrName(l) === 'ssrc')
    if (ssrcLines.length === 1) {
      const p = parseSsrc(ssrcLines[0])
      const at = s.lines.indexOf(ssrcLines[0])
      s.lines.splice(at, 1, `a=ssrc:${p.id} cname:${p.value}`, `a=ssrc:${p.id} msid:${msid}`)
    }
    const [stream, track] = msid.split(' ')
    if (stream === '-') setAttr(s.lines, 'msid', fix(stream, track || stream))
  }
  if (has(s.lines, 'ssrc')) {
    s.lines = s.lines.map((l) => {
      if (attrName(l) !== 'ssrc') return l
      const p = parseSsrc(l)
      if (p.attribute !== 'msid') return l
      const [stream, track] = p.value.split(' ')
      return `a=ssrc:${p.id} msid:${fix(stream, track || stream)}`
    })
  } else {
    const fid = s.type === 'video' ? values(s.lines, 'ssrc-group').find((v) => v.startsWith('FID ')) : undefined
    const ids = fid ? fid.split(' ').slice(1) : []
    const range = value(s.lines, 'x-ssrc-range')
    if (!ids.length && range) ids.push(range.split('-')[0])
    for (const id of ids) s.lines.push(`a=ssrc:${id} cname:${cname}`, `a=ssrc:${id} msid:${prefix}${ids[0]} ${prefix}${ids[0]}`)
  }
  removeAttr(s, 'x-ssrc-range')
}

// Video-Empfangs-m-Zeilen mit einer einzelnen Platzhalter-SSRC verlieren sie (enableIncomingInSdpReceiveSsrcFixup)
function fixReceiveSsrcs(d: Sdp): void {
  const videos = d.media.filter((s) => s.port !== 0 && s.type === 'video')
  const multi = new Set(videos.filter((s) => values(s.lines, 'ssrc').length > 1).map((s) => firstSsrc(s)))
  const sender = videos.find((s) => direction(s) === 'sendrecv' || direction(s) === 'sendonly')
  for (const s of videos) {
    const dir = direction(s)
    const ssrcs = values(s.lines, 'ssrc')
    if ((dir !== 'recvonly' && dir !== 'inactive') || ssrcs.length !== 1) continue
    const id = firstSsrc(s)
    if (id === 1 || (sender && firstSsrc(sender) === id) || (!sender && multi.has(id))) {
      removeAttr(s, 'ssrc')
      removeAttr(s, 'ssrc-group')
    }
  }
}

// Sendebandbreite je Video-m-Zeile als b=AS: Grenze minus Audio, aufgeteilt auf Kamera und Teilen, wenn beide senden.
// Ob die eigene Seite sendet, liest Teams an der Richtung der Gegenseite ab (recvonly oder sendrecv).
function applyBandwidth(d: Sdp, maxKbps: number, labelAt: (s: Section) => string): void {
  let limit = maxKbps
  const ct = d.session.find((l) => l.startsWith('b=CT:'))
  const ctValue = ct ? Number(ct.slice(5)) : NaN
  if (!Number.isNaN(ctValue) && (!limit || limit > ctValue)) limit = ctValue
  const video = Math.max(limit - AUDIO_BANDWIDTH_KBPS, 0)
  const localSends = (label: string): boolean => {
    const first = d.media.find((s) => s.port !== 0 && labelAt(s) === label)
    const dir = first && (direction(first) ?? 'sendrecv')
    return dir === 'recvonly' || dir === 'sendrecv'
  }
  const split = localSends('main-video') && localSends('applicationsharing-video')
  for (const s of d.media) {
    if (s.port === 0 || s.type !== 'video') continue
    s.lines = s.lines.filter((l) => !l.startsWith('b='))
    if (!video) continue
    const share = !split ? 1 : labelAt(s) === 'main-video' ? VIDEO_BANDWIDTH_SHARE : 1 - VIDEO_BANDWIDTH_SHARE
    const at = s.lines.findIndex((l) => l.startsWith('c='))
    s.lines.splice(at + 1, 0, `b=AS:${Math.round(video * share)}`)
  }
}

// Während die eigene Seite teilt, setzt x-google-start-bitrate die Bandbreitenschätzung auf SHARE_START_BITRATE_KBPS.
// Ohne das steht sie nach einem Audioanruf bei ein paar hundert kbit/s und wächst kaum, weil ein ruhiger Bildschirm
// wenig sendet: Das Bild kommt matschig an und wird lange nicht scharf. Chromium setzt die Schätzung nur zurück, wenn
// sich der Wert ändert, also einmal beim Start des Teilens und nicht bei jeder weiteren Aushandlung. Reicht die
// Leitung nicht, regelt Chromium gleich wieder herunter.
function applyShareStartBitrate(d: Sdp, labelAt: (s: Section) => string, ownSends: (s: Section) => boolean): void {
  const s = d.media.find((x) => x.port !== 0 && labelAt(x) === 'applicationsharing-video')
  const h264 = s && ownSends(s) ? firstCodec(s, { codec: 'h264', rate: 90000 }) : undefined
  if (!s || !h264 || fmtpOf(s, h264.pt) === undefined) return
  editFmtp(s, h264.pt, (p) => p.set('x-google-start-bitrate', String(SHARE_START_BITRATE_KBPS)))
}

// ---------- Vor setLocalDescription ----------

// Teams' Änderungen an Chromiums eigener Beschreibung vor setLocalDescription. Optional: localToNgc liefert auch
// ohne sie einen gültigen Blob, dann fehlen CN/48000 (und in Besprechungen VLA und RED auf Payload 97).
export function mungeLocal(sdp: string, opts: MungeLocalOptions): string {
  const d = parse(sdp)
  const offer = opts.type === 'offer'
  const meeting = !!opts.meeting
  for (const s of d.media) {
    if (s.port === 0 || s.type !== 'video') continue
    // Schlüsselbild nur mit SPS/PPS/IDR (enableH264SpsPpsIdrKeyframe)
    for (const r of rtps(s)) {
      if (r.codec.toLowerCase() !== 'h264' || fmtpOf(s, r.pt) === undefined) continue
      editFmtp(s, r.pt, (p) => {
        if (!p.has('sps-pps-idr-in-keyframe')) p.set('sps-pps-idr-in-keyframe', '1')
      })
    }
  }
  // Besprechung: VLA-Erweiterung für Video (enableVlaMultiparty)
  if (meeting) {
    const id = vlaExtId(d)
    for (const s of d.media) {
      if (s.type !== 'video' || s.lines.some((l) => attrName(l) === 'extmap' && extUri(l) === URI_VLA)) continue
      const last = s.lines.map((l) => attrName(l)).lastIndexOf('extmap')
      s.lines.splice(last < 0 ? s.lines.length : last + 1, 0, `a=extmap:${id} ${URI_VLA}`)
    }
  }
  // Komfortrauschen für Opus: CN/48000 vorn
  const audio = firstOfType(d, 'audio')
  if (audio && !firstCodec(audio, { codec: 'CN', rate: 48000 })) {
    const pt = freePt(d)
    if (pt >= 0) {
      audio.fmts.unshift(String(pt))
      const at = audio.lines.findIndex((l) => attrName(l) === 'rtpmap')
      audio.lines.splice(at < 0 ? audio.lines.length : at, 0, `a=rtpmap:${pt} CN/48000`)
    }
  }
  if (offer) for (const s of d.media) if (s.type === 'video') filterVideoCodecs(s)
  // Besprechung: RED auf Payload 97, wie Teams' eigene Clients
  if (meeting && offer && audio) {
    const red = firstCodec(audio, { codec: 'red', rate: 48000, channels: 2 })
    if (red && red.pt !== MSRTC_RED_PT) {
      const pt = freePt(d)
      if (pt >= 0) {
        for (const s of d.media) if (rtps(s).some((r) => r.pt === MSRTC_RED_PT)) renamePt(s, MSRTC_RED_PT, pt)
        renamePt(audio, red.pt, MSRTC_RED_PT)
      }
    }
  }
  removeAttr(audio, 'rtcp-rsize')
  return write(d)
}

// ---------- Kandidaten ----------

interface Candidate {
  foundation: string
  component: number
  transport: string
  priority: string
  ip: string
  port: number
  type: string
  raddr?: string
  rport?: string
  tcptype?: string
}

const CANDIDATE_RE =
  /^(\S*) (\d*) (\S*) (\d*) (\S*) (\d*) typ (\S*)(?: raddr (\S*) rport (\d*))?(?: tcptype (\S*))?(?: generation (\d*))?(?: network-id (\d*))?(?: network-cost (\d*))?/
const TCP_TYPES: [string, string][] = [
  ['active', 'tcp-act'],
  ['passive', 'tcp-pass'],
  ['so', 'tcp-so']
]

function parseCandidate(v: string): Candidate | undefined {
  const m = CANDIDATE_RE.exec(v)
  if (!m) return undefined
  return { foundation: m[1], component: Number(m[2]), transport: m[3], priority: m[4], ip: m[5], port: Number(m[6]), type: m[7], raddr: m[8], rport: m[9], tcptype: m[10] }
}

// Ohne generation, network-id und network-cost (Teams schreibt sie in keine Richtung)
function formatCandidate(c: Candidate): string {
  let l = `a=candidate:${c.foundation} ${c.component} ${c.transport} ${c.priority} ${c.ip} ${c.port} typ ${c.type}`
  if (c.raddr !== undefined) l += ` raddr ${c.raddr} rport ${c.rport}`
  if (c.tcptype !== undefined) l += ` tcptype ${c.tcptype}`
  return l
}

function isMdns(ip: string): boolean {
  return ip.includes('.local') || ip.includes('.encrypted')
}

function connection(s: Section, d: Sdp): { ip: string } | undefined {
  const c = s.lines.find((l) => l.startsWith('c=')) ?? d.session.find((l) => l.startsWith('c='))
  return c ? { ip: c.split(' ')[2] ?? '' } : undefined
}

function setConnection(s: Section, ip: string): void {
  const line = `c=IN ${ip.includes(':') ? 'IP6' : 'IP4'} ${ip}`
  const at = s.lines.findIndex((l) => l.startsWith('c='))
  if (at >= 0) s.lines[at] = line
  else s.lines.unshift(line)
}

function fixLocalCandidates(s: Section, d: Sdp): void {
  const had = has(s.lines, 'candidate')
  if (!had) return
  s.lines = s.lines.filter((l) => !(attrName(l) === 'candidate' && isMdns(parseCandidate(attrValue(l))?.ip ?? '')))
  const conn = connection(s, d)
  if (!conn || !s.lines.some((l) => l.startsWith('c='))) return
  let cands = values(s.lines, 'candidate').map(parseCandidate).filter((c): c is Candidate => !!c)
  if (!cands.length) {
    // Kein Kandidat übrig: Platzhalter, damit die Aushandlung weiterläuft
    const fake: Candidate = { foundation: '1755259772', component: 1, transport: 'UDP', priority: String(0x7e7e28ff), ip: DUMMY_IP, port: s.port !== 9 ? s.port : 1234, type: 'host' }
    s.lines.push(formatCandidate(fake))
    cands = [fake]
  }
  if (isMdns(conn.ip) || !cands.some((c) => c.ip === conn.ip && c.port === s.port)) {
    const rank = (c: Candidate): number => (c.type === 'relay' ? 0 : c.type === 'host' ? 2 : 1)
    const best = cands.slice().sort((a, b) => rank(a) - rank(b))[0]
    setConnection(s, best.ip)
    s.port = best.port
  }
}

function candidatesToMs(s: Section, d: Sdp): void {
  const conn = connection(s, d)
  const isDefault = (c: Candidate): number => (c.component === 1 && !!conn && c.ip === conn.ip && c.port === s.port ? 1 : 0)
  const cands = values(s.lines, 'candidate').map(parseCandidate).filter((c): c is Candidate => !!c)
  // Nach Foundation und Komponente, die Standardadresse zuerst; je Foundation/Komponente nur einer
  cands.sort((a, b) => numDiff(a.foundation, b.foundation) || a.component - b.component || isDefault(b) - isDefault(a))
  const kept = cands.filter((c, i) => i === 0 || cands[i - 1].component !== c.component || cands[i - 1].foundation !== c.foundation)
  for (const c of kept) {
    if (!/tcp/i.test(c.transport) || !c.tcptype) continue
    const map = TCP_TYPES.find(([jsep]) => jsep === c.tcptype!.toLowerCase())
    if (map) {
      c.transport = map[1]
      c.tcptype = undefined
    }
  }
  const at = s.lines.findIndex((l) => attrName(l) === 'candidate')
  s.lines = s.lines.filter((l) => attrName(l) !== 'candidate')
  if (kept.length) s.lines.splice(at, 0, ...kept.map(formatCandidate))
  else {
    // Gebündelte m-Zeile ohne eigene Kandidaten: Port und Adresse der ersten m-Zeile im BUNDLE
    const first = bundleGroup(d)?.[0]
    const ref = d.media.find((m) => mid(m) === first)
    if (ref && ref !== s) {
      s.port = ref.port
      const c = ref.lines.find((l) => l.startsWith('c='))
      s.lines = s.lines.filter((l) => !l.startsWith('c='))
      if (c) s.lines.unshift(c)
    }
  }
}

function candidatesFromMs(s: Section): void {
  const v6 = values(s.lines, 'x-candidate-ipv6')
  s.lines = s.lines.filter((l) => attrName(l) !== 'x-candidate-ipv6')
  const lastCand = s.lines.map((l) => attrName(l)).lastIndexOf('candidate')
  if (v6.length) s.lines.splice(lastCand < 0 ? s.lines.length : lastCand + 1, 0, ...v6.map((v) => `a=candidate:${v}`))
  s.lines = s.lines.map((l) => {
    if (attrName(l) !== 'candidate') return l
    const c = parseCandidate(attrValue(l))
    if (!c) return l
    const map = TCP_TYPES.find(([, ms]) => ms === c.transport.toLowerCase())
    if (map) {
      c.transport = 'tcp'
      c.tcptype = map[0]
    }
    return formatCandidate(c)
  })
}

// ---------- Codecs ----------

interface Rtp {
  pt: number
  codec: string
  rate: number
  channels?: number
}

interface CodecMatch {
  codec: string
  rate: number
  channels?: number
  pt?: number
}

function rtps(s: Section): Rtp[] {
  const out: Rtp[] = []
  for (const v of values(s.lines, 'rtpmap')) {
    const m = /^(\d+) ([\w\-.]*)(?:\s*\/(\d*)(?:\s*\/(\S*))?)?/.exec(v)
    if (!m) continue
    const r: Rtp = { pt: Number(m[1]), codec: m[2], rate: Number(m[3]) }
    if (m[4] !== undefined && m[4] !== '') r.channels = Number(m[4])
    out.push(r)
  }
  return out
}

function codecMatches(r: Rtp, m: CodecMatch): boolean {
  return r.codec.toLowerCase() === m.codec.toLowerCase() && r.rate === m.rate && r.channels === m.channels && (m.pt === undefined || m.pt === r.pt)
}

function firstCodec(s: Section, m: CodecMatch): Rtp | undefined {
  return rtps(s).find((r) => codecMatches(r, m))
}

// Entfernt den letzten passenden Codec samt fmtp, aber nie den letzten Codec der m-Zeile
function removeCodec(s: Section | undefined, m: CodecMatch): void {
  if (!s) return
  const list = rtps(s)
  const hit = list.filter((r) => codecMatches(r, m)).pop()
  if (!hit || list.length < 2) return
  s.fmts = s.fmts.filter((p) => p !== String(hit.pt))
  s.lines = s.lines.filter((l) => !((attrName(l) === 'rtpmap' || attrName(l) === 'fmtp') && attrValue(l).split(' ')[0] === String(hit.pt)))
}

function replaceRtpmap(s: Section, pt: number, encoding: string): void {
  s.lines = s.lines.map((l) => (attrName(l) === 'rtpmap' && attrValue(l).split(' ')[0] === String(pt) ? `a=rtpmap:${pt} ${encoding}` : l))
}

function fmtpOf(s: Section, pt: number): string | undefined {
  const l = s.lines.find((x) => attrName(x) === 'fmtp' && attrValue(x).split(' ')[0] === String(pt))
  return l === undefined ? undefined : attrValue(l).slice(String(pt).length + 1)
}

function setFmtp(s: Section, pt: number, config: string): void {
  const line = `a=fmtp:${pt} ${config}`
  const at = s.lines.findIndex((x) => attrName(x) === 'fmtp' && attrValue(x).split(' ')[0] === String(pt))
  if (at >= 0) s.lines[at] = line
  else insertAfterCodec(s, pt, line)
}

function insertAfterCodec(s: Section, pt: number, line: string): void {
  let at = -1
  s.lines.forEach((l, i) => {
    const n = attrName(l)
    if ((n === 'rtpmap' || n === 'fmtp' || n === 'rtcp-fb') && attrValue(l).split(' ')[0] === String(pt)) at = i
  })
  s.lines.splice(at < 0 ? s.lines.length : at + 1, 0, line)
}

// fmtp als geordnete Parameterliste wie Teams' Parameterklasse ("a=b;c")
function editFmtp(s: Section, pt: number, edit: (p: Map<string, string | undefined>) => void): void {
  const p = new Map<string, string | undefined>()
  const config = fmtpOf(s, pt)
  if (config) {
    for (const part of config.split(';')) {
      if (!part) continue
      const [k, v] = part.split('=')
      p.set(k, v)
    }
  }
  edit(p)
  setFmtp(s, pt, [...p].map(([k, v]) => (v === undefined ? k : `${k}=${v}`)).join(';'))
}

function renamePt(s: Section, from: number, to: number): void {
  s.fmts = s.fmts.map((p) => (p === String(from) ? String(to) : p))
  s.lines = s.lines.map((l) => {
    const n = attrName(l)
    if ((n === 'rtpmap' || n === 'fmtp' || n === 'rtcp-fb') && attrValue(l).split(' ')[0] === String(from)) return `a=${n}:${to}${attrValue(l).slice(String(from).length)}`
    if (n === 'fmtp') return l.replace(new RegExp(`apt=${from}(?!\\d)`), `apt=${to}`)
    return l
  })
}

// Erster freier Payload-Typ über alle m-Zeilen: 96–127, dann 35–64
function freePt(d: Sdp): number {
  const used = new Set(d.media.flatMap((s) => rtps(s).map((r) => r.pt)))
  for (let pt = 96; pt <= 127; pt++) if (!used.has(pt)) return pt
  for (let pt = 35; pt <= 64; pt++) if (!used.has(pt)) return pt
  return -1
}

// Videocodecs auf H.264, AV1 und rtx (zu einem behaltenen Codec) beschränken, in dieser Reihenfolge
function filterVideoCodecs(s: Section): void {
  const base = rtps(s).filter((r) => r.rate === 90000 && r.channels === undefined && VIDEO_CODECS.includes(r.codec.toLowerCase()))
  const allowed = base.filter((r) => {
    const apt = /^apt=(\d+)/.exec(fmtpOf(s, r.pt) ?? '')
    return !apt || base.some((b) => b.pt === Number(apt[1]) && b.codec.toLowerCase() !== 'rtx')
  })
  if (!allowed.length) return
  const keep = VIDEO_CODECS.flatMap((c) => allowed.filter((r) => r.codec.toLowerCase() === c))
  // Codeczeilen (rtpmap, fmtp, rtcp-fb) in der neuen Reihenfolge an die Stelle der ersten Codeczeile, *-Zeilen danach
  const isCodecLine = (l: string): boolean => ['rtpmap', 'fmtp', 'rtcp-fb'].includes(attrName(l) ?? '')
  const ptOf = (l: string): string => attrValue(l).split(' ')[0]
  const first = s.lines.findIndex(isCodecLine)
  const ordered = [...keep.flatMap((r) => s.lines.filter((l) => isCodecLine(l) && ptOf(l) === String(r.pt))), ...s.lines.filter((l) => isCodecLine(l) && ptOf(l) === '*')]
  s.lines = [...s.lines.slice(0, first), ...ordered, ...s.lines.slice(first).filter((l) => !isCodecLine(l))]
  s.fmts = keep.map((r) => String(r.pt))
}

function primaryAudioOnly(s: Section | undefined): void {
  if (!s) return
  const minor = ['cn', 'telephone-event']
  const list = rtps(s)
  const main = list.filter((r) => CHROMIUM_AUDIO_CODECS.includes(r.codec.toLowerCase()) && !minor.includes(r.codec.toLowerCase()))
  if (!main.length) throw new Error('Kein gemeinsamer Audiocodec mit der Gegenseite')
  for (const r of list) if (r !== main[0] && !minor.includes(r.codec.toLowerCase())) removeCodec(s, r)
}

// rtcp-fb der Videocodecs auf eine *-Zeile je Art zusammenfassen
function collapseRtcpFb(s: Section): void {
  const seen = new Set<string>()
  s.lines = s.lines.flatMap((l) => {
    if (attrName(l) !== 'rtcp-fb') return [l]
    const m = /^(\*|\d*) ([\w\-_]*)(?: ([\w\-_]*))?/.exec(attrValue(l))
    if (!m || m[2] === 'x-message' || m[2] === 'trr-int') return [l]
    const key = m[3] ? `${m[2]}/${m[3]}` : m[2]
    if (seen.has(key)) return []
    if (!REDUCED_RTCP_FB.includes(key)) return [l]
    seen.add(key)
    return [`a=rtcp-fb:* ${m[2]}${m[3] ? ' ' + m[3] : ''}`]
  })
}

function recvCaps(s: Section): NgcMediaInfo['recvCaps'] {
  if (s.type !== 'video') return undefined
  const h264 = firstCodec(s, { codec: 'h264', rate: 90000 })
  const config = h264 && fmtpOf(s, h264.pt)
  if (!config) return undefined
  const p = new Map(config.split(';').map((x) => x.split('=') as [string, string]))
  const caps: NonNullable<NgcMediaInfo['recvCaps']> = {}
  if (p.has('max-fs')) caps.maxFs = Number(p.get('max-fs'))
  if (p.has('max-mbps')) caps.maxMbps = Number(p.get('max-mbps'))
  if (p.has('max-fps')) caps.maxFps = Number(p.get('max-fps')) / 100
  if (p.has('max-br')) caps.maxBr = Number(p.get('max-br')) * 1200
  return Object.keys(caps).length ? caps : undefined
}

// ---------- Kleinteile ----------

function withoutSend(d: Direction): Direction {
  return d === 'sendrecv' ? 'recvonly' : d === 'sendonly' ? 'inactive' : d
}

function sends(d: string | undefined): boolean {
  return d === 'sendrecv' || d === 'sendonly'
}

function defaultLabel(type: string): string {
  return type === 'audio' ? 'main-audio' : type === 'video' ? 'main-video' : type === 'application' || type === 'x-data' ? 'data' : 'undefined'
}

function isVideoLabel(label: string): boolean {
  return label === 'main-video' || label === 'applicationsharing-video'
}

function dataSsrc(d: Sdp, random: () => number): number {
  const taken = new Set(d.media.map((s) => firstSsrc(s)))
  for (;;) {
    const id = Math.floor(0xfffffffd * random()) + 2
    if (!taken.has(id)) return id
  }
}

function randomCname(random: () => number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  for (let i = 0; i < 16; i++) s += chars[Math.floor(random() * chars.length)]
  return s
}

// ID für VLA: eine schon vergebene VLA-ID, sonst 10 ohne jede Erweiterung, sonst die erste freie in 2–14
// (One-Byte-Header), sonst die nächste nach der größten (extmapAllowMixed)
function vlaExtId(d: Sdp): number {
  const exts = d.media.flatMap((s) => values(s.lines, 'extmap'))
  const known = exts.find((v) => v.split(' ')[1] === URI_VLA)
  if (known) return parseInt(known, 10)
  const ids = exts.map((v) => parseInt(v, 10))
  if (!ids.length) return 10
  for (let i = 2; i <= 14; i++) if (!ids.includes(i)) return i
  return Math.max(...ids) + 1
}

function renameExt(s: Section, from: string, to: string): void {
  if (s.lines.some((l) => attrName(l) === 'extmap' && extUri(l) === to)) return
  s.lines = s.lines.map((l) => (attrName(l) === 'extmap' && extUri(l) === from ? l.replace(from, to) : l))
}

function extUri(line: string): string {
  return attrValue(line).split(' ')[1] ?? ''
}

function reviveAudio(s: Section, ref: Section): void {
  s.port = 9
  const keep = s.lines.filter((l) => l.startsWith('c=') || attrName(l) === 'mid')
  const copy = ['ice-ufrag', 'ice-pwd', 'fingerprint', 'setup'].flatMap((n) => (n === 'setup' && !has(ref.lines, 'fingerprint') ? [] : ref.lines.filter((l) => attrName(l) === n)))
  s.lines = [...keep, ...copy, 'a=inactive', 'a=rtcp-mux', 'a=rtpmap:0 PCMU/8000']
  s.fmts = ['0']
}

function disable(s: Section, m: string): void {
  const data = s.type === 'x-data' || s.type === 'application'
  s.port = 0
  s.fmts = [data ? 'webrtc-datachannel' : '36']
  s.lines = [`c=IN IP4 ${DUMMY_IP}`, `a=mid:${m}`, 'a=inactive']
}

function firstLocalOfLabel(d: Sdp, local: Sdp, labels: string[], label: string): Section | undefined {
  const i = d.media.findIndex((s, idx) => s.port !== 0 && labels[idx] === label)
  return i < 0 ? undefined : local.media[i]
}

function setBundle(d: Sdp): void {
  const at = d.session.findIndex((l) => l.startsWith('a=group:BUNDLE'))
  if (at < 0) return
  const mids = d.media.filter((s) => s.port !== 0).map(mid).filter((m): m is string => m !== undefined)
  d.session[at] = mids.length ? `a=group:BUNDLE ${mids.join(' ')}` : 'a=group:BUNDLE'
}

function bundleGroup(d: Sdp): string[] | undefined {
  const l = d.session.find((x) => x.startsWith('a=group:BUNDLE'))
  return l === undefined ? undefined : l.slice('a=group:BUNDLE'.length).trim().split(/\s+/).filter(Boolean)
}

function numDiff(a: string, b: string): number {
  const n = Number(a) - Number(b)
  return Number.isNaN(n) ? 0 : n
}

function parseSsrc(line: string): { id: string; attribute: string; value: string } {
  const m = /^a=ssrc:(\d*) ([\w_-]*)(?::(.*))?/.exec(line)
  return { id: m?.[1] ?? '', attribute: m?.[2] ?? '', value: m?.[3] ?? '' }
}

function firstSsrc(s: Section): number | undefined {
  const l = s.lines.find((x) => attrName(x) === 'ssrc')
  return l === undefined ? undefined : Number(parseSsrc(l).id)
}

// ---------- Zeilenmodell ----------

interface Section {
  type: string
  port: number
  proto: string
  fmts: string[]
  // alle Zeilen nach m= (c=, b=, a=)
  lines: string[]
}

interface Sdp {
  session: string[]
  media: Section[]
}

function parse(text: string): Sdp {
  const sdp: Sdp = { session: [], media: [] }
  let cur: Section | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (!line) continue
    if (line.startsWith('m=')) {
      const [type, port, proto, ...fmts] = line.slice(2).split(' ')
      cur = { type, port: parseInt(port, 10) || 0, proto: proto ?? '', fmts: fmts.filter(Boolean), lines: [] }
      sdp.media.push(cur)
    } else if (cur) cur.lines.push(line)
    else sdp.session.push(line)
  }
  return sdp
}

function write(sdp: Sdp): string {
  const out = [...sdp.session]
  for (const s of sdp.media) out.push(`m=${s.type} ${s.port} ${s.proto} ${s.fmts.join(' ')}`.trimEnd(), ...s.lines)
  return out.join('\r\n') + '\r\n'
}

// Wie Teams' Schreiber: Sitzung v,o,s,i,u,e,p,c,b,t,r,z, dann a=; m-Zeile i,c,b, dann a= in Grammatikreihenfolge
function writeNgc(sdp: Sdp): string {
  const order = 'vosiuepcbtrz'
  const rank = (l: string): number => (l.startsWith('a=') ? 100 + (NGC_RANK.get(rankKey(l)) ?? NGC_ORDER.length) : order.indexOf(l[0]))
  const sorted = (lines: string[]): string[] =>
    lines
      .map((l, i) => ({ l, i, r: rank(l) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.l)
  return write({ session: sorted(sdp.session), media: sdp.media.map((s) => ({ ...s, lines: sorted(s.lines) })) })
}

function rankKey(line: string): string {
  const n = attrName(line) ?? ''
  if (n === 'rtcp-fb') {
    const v = attrValue(line)
    if (/^(\*|\d*) x-message /.test(v)) return 'rtcp-fb x-message'
    if (/^(\*|\d*) trr-int /.test(v)) return 'rtcp-fb trr-int'
  }
  return DIRECTIONS.includes(n) ? 'direction' : n
}

function attrName(line: string): string | undefined {
  if (!line.startsWith('a=')) return undefined
  const i = line.indexOf(':')
  return i < 0 ? line.slice(2) : line.slice(2, i)
}

function attrValue(line: string): string {
  const i = line.indexOf(':')
  return i < 0 ? '' : line.slice(i + 1)
}

function isDirection(line: string): boolean {
  return DIRECTIONS.includes(attrName(line) ?? '')
}

function has(lines: string[], name: string): boolean {
  return lines.some((l) => attrName(l) === name)
}

function values(lines: string[], name: string): string[] {
  return lines.filter((l) => attrName(l) === name).map(attrValue)
}

function value(lines: string[], name: string): string | undefined {
  return values(lines, name)[0]
}

// Ersetzt das erste Vorkommen (weitere fallen weg) oder hängt an; value ohne Doppelpunkt-Teil bei undefined
function setAttr(lines: string[], name: string, v?: string): void {
  const line = v === undefined ? `a=${name}` : `a=${name}:${v}`
  const at = lines.findIndex((l) => attrName(l) === name)
  if (at < 0) {
    lines.push(line)
    return
  }
  lines[at] = line
  for (let i = lines.length - 1; i > at; i--) if (attrName(lines[i]) === name) lines.splice(i, 1)
}

function removeAttr(s: Section | undefined, name: string): void {
  if (s) s.lines = s.lines.filter((l) => attrName(l) !== name)
}

function mid(s: Section): string | undefined {
  return value(s.lines, 'mid')
}

function direction(s: Section): Direction | undefined {
  return s.lines.map((l) => attrName(l)).find((n) => DIRECTIONS.includes(n ?? '')) as Direction | undefined
}

function setDirection(s: Section, d: Direction): void {
  const at = s.lines.findIndex(isDirection)
  if (at >= 0) s.lines[at] = `a=${d}`
  else s.lines.push(`a=${d}`)
}

function firstOfType(d: Sdp, type: string): Section | undefined {
  return d.media.find((s) => s.type === type)
}
