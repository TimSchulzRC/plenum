// Medienfenster eines Anrufs (versteckt, Route /media). Hält die WebRTC-Verbindung zu Teams: Mikrofon,
// Kamera, Bildschirmfreigabe, Ton der Gegenseite und in Besprechungen den Datenkanal main-channel.
// Die Signalisierung macht der Hauptprozess (src/main/calling). Er schickt Befehle (media-cmd) und bekommt
// SDP in Chromiums Form zurück; die Umwandlung in den Dialekt von Teams passiert dort.
//
// Die Videos gehen über die Medienbrücke an das Anruffenster und die Pop-outs: je Empfänger eine
// lokale WebRTC-Verbindung, auf der dieses Fenster die gewünschten Tracks sendet.
import { acceptsChannelId, MAIN_CHANNEL_LABEL, MAIN_CHANNEL_OPTIONS, MediaControl } from '@shared/calling/media-control'
import { answerDirection, cameraConstraints, micConstraints, SHARE_CONSTRAINTS, shareDirection } from '@shared/calling/capture'
import { LevelHold } from '@shared/calling/speaking'
import { decodeBotData } from '@shared/calling/transcript'
import { mungeLocal, videoCodecPreferences } from '@shared/calling/sdp-ngc'
import { scaleFor, type SendLimits } from '@shared/calling/video-control'
import {
  remoteStreamId,
  SELF_SCREEN_STREAM,
  SELF_STREAM,
  type LocalDescription,
  type MediaCommand,
  type MediaDevicesChoice,
  type MediaEvent,
  type MediaHostMessage,
  type MediaPlanEntry,
  type MediaSetup,
  type MidInfo,
  type StreamLabel
} from '@shared/calling/media-host'
import type { BridgeMessage, CallDevices, MediaStreamInfo } from '@shared/types'
import { playTeamsSound, type SoundLoop } from '../lib/teams-sound'
import { NotesRecorder } from './notes-recorder'

const ICE_MAX_WAIT = 8000
const ICE_AFTER_RELAY = 1200
const LEVEL_EVERY = 300

function post(msg: MediaHostMessage): void {
  window.teams.mediaSend(msg)
}

function emit(event: MediaEvent): void {
  post({ type: 'event', event })
}

function log(text: string): void {
  emit({ ev: 'log', text })
}

// ---------- Anrufverbindung ----------

// Ersatz-Freiton, falls der Teams-Ton fehlt: 425 Hz, 1 s an, 4 s aus (europäischer Standard)
function beeps(ctx: AudioContext, out: AudioNode): () => void {
  const beep = () => {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const t0 = ctx.currentTime
    osc.frequency.value = 425
    gain.gain.setValueAtTime(0, t0)
    gain.gain.linearRampToValueAtTime(0.08, t0 + 0.02)
    gain.gain.setValueAtTime(0.08, t0 + 0.98)
    gain.gain.linearRampToValueAtTime(0, t0 + 1)
    osc.connect(gain).connect(out)
    osc.start()
    osc.stop(t0 + 1.05)
  }
  beep()
  const timer = setInterval(beep, 5000)
  return () => clearInterval(timer)
}

// Erste Constraints, die ein Gerät liefern. Fehler landen nur mit ihrem Namen im Log.
async function capture(kind: 'audio' | 'video', attempts: MediaTrackConstraints[]): Promise<MediaStreamTrack | null> {
  for (const c of attempts) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ [kind]: c })
      const track = kind === 'audio' ? s.getAudioTracks()[0] : s.getVideoTracks()[0]
      if (track) return track
    } catch (e) {
      log(`${kind === 'audio' ? 'Mikrofon' : 'Kamera'} nicht verfügbar${typeof c.deviceId === 'object' ? ' (gewähltes Gerät)' : ''}: ${(e as Error).name}`)
    }
  }
  return null
}

function setCodecs(t: RTCRtpTransceiver, codecs: RTCRtpCodec[]): void {
  try {
    t.setCodecPreferences(codecs)
  } catch (e) {
    log(`Codec-Vorgabe gescheitert: ${String(e).slice(0, 80)}`)
  }
}

// Ein Schlüsselbild auf jeder aktiven Kodierung. Der Encoder schickt sonst nur auf PLI/FIR eins. Teams nimmt
// dieselbe Option (useKeyFrameApi) oder ändert kurz scaleResolutionDownBy, was auch eins erzwingt; das bleibt der Rückfall.
async function requestKeyFrame(sender: RTCRtpSender): Promise<void> {
  if (!sender.track || sender.track.readyState !== 'live') return
  const p = sender.getParameters()
  if (!p.encodings.length || p.encodings.every((e) => e.active === false)) return
  try {
    const options = { encodingOptions: p.encodings.map((e) => ({ keyFrame: e.active !== false })) }
    await (sender.setParameters as (p: RTCRtpSendParameters, o: unknown) => Promise<void>).call(sender, p, options)
  } catch (err) {
    log(`Schlüsselbild per Option gescheitert, über die Auflösung: ${String(err).slice(0, 80)}`)
    const was = p.encodings.map((e) => e.scaleResolutionDownBy ?? 1)
    const up = sender.getParameters()
    up.encodings.forEach((e, i) => (e.scaleResolutionDownBy = (was[i] ?? 1) * 1.1))
    await sender.setParameters(up)
    const back = sender.getParameters()
    back.encodings.forEach((e, i) => (e.scaleResolutionDownBy = was[i] ?? 1))
    await sender.setParameters(back)
  }
}

// Felder aus media-source, die der eigene Pegel braucht
interface AudioLevelStats {
  type: RTCStatsType
  kind?: string
  audioLevel?: number
}

interface Slot {
  label: string
  transceiver: RTCRtpTransceiver
}

type DeviceKind = Extract<MediaCommand, { op: 'device' }>['kind']

class CallMedia {
  pc: RTCPeerConnection | null = null
  camera: MediaStreamTrack | null = null
  screen: MediaStreamTrack | null = null
  // Empfing die Freigabe-m-Zeile vor dem eigenen Teilen (Besprechung)? Dann empfängt sie danach wieder.
  private shareRecv = false
  // Letzte Vorgabe des Medienservers für die Kamera; gilt auch nach Kamera- oder Gerätewechsel
  private cameraLimits: SendLimits | null = null
  // setParameters nacheinander: Ein zweiter Aufruf vor dem Ende des ersten scheitert in Chromium (InvalidStateError)
  private paramQueue: Promise<void> = Promise.resolve()
  mcp: MediaControl | null = null
  // Zuletzt gemeldete dominante Sprecher dieser Verbindung
  speakers: number[] = []
  private slots: Slot[] = []
  private mic: MediaStreamTrack | null = null
  private muted = false
  private volume = 100
  private soundMuted = false
  private devices: MediaDevicesChoice = {}
  private noiseSuppression = true
  private dc: RTCDataChannel | null = null
  private audioEls = new Map<string, HTMLAudioElement>()
  // Pegel der Gegenseite direkt am empfangenen Ton. audioLevel aus inbound-rtp misst Chromium erst nach
  // Lautstärke und Stummschaltung des Audio-Elements; mit stummem Anrufton sähe man sonst nie, wer spricht.
  private meterCtx: AudioContext | null = null
  private meters = new Map<string, { track: MediaStreamTrack; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; buf: Float32Array<ArrayBuffer> }>()
  private levelTimer?: ReturnType<typeof setInterval>
  private lastLevels = { remote: -1, self: -1 }
  // Hält den Pegel über die Pausen zwischen Wörtern, sonst flackert die Sprechanzeige
  private holdRemote = new LevelHold()
  private holdSelf = new LevelHold()
  private ring?: SoundLoop

  async init(setup: MediaSetup): Promise<void> {
    this.close()
    this.muted = setup.muted
    this.volume = setup.volume
    this.soundMuted = setup.soundMuted
    this.devices = { ...setup.devices }
    this.noiseSuppression = setup.noiseSuppression ?? true
    await this.resolvePreferred(setup.preferred)
    const pc = new RTCPeerConnection({ iceServers: setup.iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require', iceTransportPolicy: 'all' })
    this.pc = pc
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return
      const staged = this === stagedMedia
      emit({ ev: staged ? 'stagedConnection' : 'connection', state: pc.connectionState })
      if (pc.connectionState === 'connected') log(`${staged ? 'Neue Verbindung' : 'Verbindung'} steht (${this.slots.length} Ton- und Bild-m-Zeilen${this.dc ? ', Datenkanal' : ''})`)
    }
    pc.ontrack = (e) => this.onTrack(e)
    pc.ondatachannel = (e) => {
      // Ein Kanal mit gerader ID, den der Server öffnet, ersetzt den eigenen
      if (e.channel.label === MAIN_CHANNEL_LABEL && acceptsChannelId(e.channel.id)) this.attachChannel(e.channel)
    }
    await this.openMic()
    // Gerätenamen sieht die Seite erst nach der ersten Freigabe
    const hadMic = this.devices.mic
    if (await this.resolvePreferred(setup.preferred)) {
      if (this.devices.mic && this.devices.mic !== hadMic) await this.openMic(!this.mic)
    }
    if (setup.camera) await this.openCamera()
    if (setup.plan) {
      for (const entry of setup.plan) if (entry.kind !== 'application') this.addSlot(entry)
      // Datenkanal nach den Transceivern, wie Teams (m=application zuletzt)
      if (setup.plan.some((e) => e.kind === 'application')) this.attachChannel(pc.createDataChannel(MAIN_CHANNEL_LABEL, MAIN_CHANNEL_OPTIONS))
    }
    this.levelTimer = setInterval(() => void this.levels(), LEVEL_EVERY)
  }

  private addSlot(entry: MediaPlanEntry): void {
    const pc = this.pc!
    let track: MediaStreamTrack | null = null
    let direction = entry.direction
    if (entry.label === 'main-audio') track = this.mic
    else if (entry.label === 'main-video' && direction !== 'recvonly' && direction !== 'inactive') {
      track = this.camera
      if (!track) direction = direction === 'sendrecv' ? 'recvonly' : 'inactive'
    }
    const t = pc.addTransceiver(track ?? (entry.kind as 'audio' | 'video'), { direction })
    this.slots.push({ label: entry.label, transceiver: t })
    if (entry.kind === 'video') this.preferCodecs(t)
  }

  // Video nur H.264 (danach AV1) mit rtx, wie Teams es im SDP verlangt
  private preferCodecs(t: RTCRtpTransceiver): void {
    const prefs = videoCodecPreferences(RTCRtpReceiver.getCapabilities('video')?.codecs ?? [])
    if (prefs.length) setCodecs(t, prefs)
  }

  private dropChannel(): void {
    const dc = this.dc
    if (!dc) return
    dc.onopen = dc.onmessage = dc.onclose = null
    if (dc.readyState !== 'closed') dc.close()
    this.dc = null
  }

  private attachChannel(dc: RTCDataChannel): void {
    if (this.dc !== dc) this.dropChannel()
    this.mcp?.close()
    dc.binaryType = 'arraybuffer'
    this.dc = dc
    const mcp = new MediaControl({
      send: (b) => {
        if (dc.readyState === 'open') dc.send(b as Uint8Array<ArrayBuffer>)
        else throw new Error('closed')
      },
      log,
      onDominantSpeakers: (history) => {
        this.speakers = history
        emit({ ev: 'dominantSpeakers', history, staged: this === stagedMedia })
      },
      onBotData: (bytes) => {
        const data = decodeBotData(bytes)
        if (data) emit({ ev: 'botData', data })
      }
    })
    this.mcp = mcp
    dc.onopen = () => {
      if (acceptsChannelId(dc.id)) mcp.open()
    }
    dc.onmessage = (e) => mcp.receive(e.data)
    dc.onclose = () => mcp.close()
    if (dc.readyState === 'open' && acceptsChannelId(dc.id)) mcp.open()
  }

  private onTrack(e: RTCTrackEvent): void {
    const mid = e.transceiver.mid ?? ''
    if (e.track.kind === 'audio') {
      const el = document.createElement('audio')
      el.autoplay = true
      const stream = new MediaStream([e.track])
      el.srcObject = stream
      this.applySoundTo(el)
      document.body.appendChild(el)
      this.audioEls.set(mid || e.track.id, el)
      void el.play().catch(() => undefined)
      this.meter(mid || e.track.id, e.track, stream)
    }
    e.track.onunmute = () => this.tracksChanged()
    e.track.onmute = () => this.tracksChanged()
    e.track.onended = () => this.tracksChanged()
    this.tracksChanged()
  }

  // Chromium liefert entfernten Ton an Web Audio nur, solange er auch an einem Element hängt (siehe onTrack)
  private meter(key: string, track: MediaStreamTrack, stream: MediaStream): void {
    try {
      this.meters.get(key)?.source.disconnect()
      const ctx = (this.meterCtx ??= new AudioContext())
      void ctx.resume().catch(() => undefined)
      const source = ctx.createMediaStreamSource(stream)
      // Gut 0,3 s Ton bei 48 kHz, etwas länger als der Messabstand, damit keine Silbe zwischen zwei Messungen fällt
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 16384
      source.connect(analyser)
      this.meters.set(key, { track, source, analyser, buf: new Float32Array(analyser.fftSize) })
      // Ein beendeter Track misst nichts mehr; ein späteres Ende des alten Tracks entfernt nicht seinen Nachfolger
      track.addEventListener('ended', () => {
        const m = this.meters.get(key)
        if (m?.track !== track) return
        m.source.disconnect()
        this.meters.delete(key)
      })
    } catch (e) {
      log(`Pegelmessung nicht möglich: ${(e as Error).name}`)
    }
  }

  // Spitzenpegel des empfangenen Tons, 0–1 wie audioLevel
  private remotePeak(): number {
    let peak = 0
    for (const m of this.meters.values()) {
      m.analyser.getFloatTimeDomainData(m.buf)
      for (const v of m.buf) if (Math.abs(v) > peak) peak = Math.abs(v)
    }
    return Math.min(1, peak)
  }

  tracksChanged(): void {
    if (!this.pc || this !== media) return
    const tracks = this.pc
      .getTransceivers()
      .filter((t) => t.mid && t.receiver.track)
      .map((t) => ({ mid: t.mid!, kind: t.receiver.track.kind as 'audio' | 'video', label: this.labelOf(t), receiving: !t.receiver.track.muted && t.receiver.track.readyState === 'live' && /recv/.test(t.currentDirection ?? t.direction) }))
    emit({ ev: 'tracks', tracks })
    bridge.scan()
    syncNotes()
  }

  // Für die Mitschrift: eigenes Mikrofon und Tonspuren der Gegenseite
  get micTrack(): MediaStreamTrack | null {
    return this.mic
  }

  remoteAudio(): MediaStreamTrack[] {
    return [...this.audioEls.values()].flatMap((el) => (el.srcObject instanceof MediaStream ? el.srcObject.getAudioTracks() : []))
  }

  labelOf(t: RTCRtpTransceiver): string | undefined {
    return this.slots.find((s) => s.transceiver === t)?.label
  }

  // Geräte aus den Einstellungen (Namen) in IDs umsetzen, nur wo im Anruf noch keins gewählt ist
  private async resolvePreferred(pref: MediaSetup['preferred']): Promise<boolean> {
    if (!pref) return false
    let changed = false
    try {
      const devs = await navigator.mediaDevices.enumerateDevices()
      const kinds = [
        ['mic', 'audioinput'],
        ['camera', 'videoinput'],
        ['speaker', 'audiooutput']
      ] as const
      for (const [key, kind] of kinds) {
        const label = pref[key]
        if (this.devices[key] || !label) continue
        const id = devs.find((d) => d.kind === kind && d.label === label)?.deviceId
        if (id) {
          this.devices[key] = id
          changed = true
        }
      }
    } catch {
      /* ohne Geräteliste die Standardgeräte */
    }
    return changed
  }

  // fallback: fehlt das gewählte Gerät, das Standardgerät nehmen (Anrufstart). Ohne fallback bleibt
  // beim Scheitern das bisherige Mikrofon.
  private async openMic(fallback = true): Promise<boolean> {
    const track = await capture('audio', micConstraints(this.devices.mic, this.noiseSuppression, fallback))
    if (!track) {
      if (fallback) {
        this.mic?.stop()
        this.mic = null
      }
      return false
    }
    if (this.mic !== track) this.mic?.stop()
    this.mic = track
    this.mic.enabled = !this.muted
    return true
  }

  private async openCamera(fallback = true): Promise<boolean> {
    const track = await capture('video', cameraConstraints(this.devices.camera, fallback))
    if (!track) {
      if (fallback) {
        this.camera?.stop()
        this.camera = null
      }
      return false
    }
    if (this.camera !== track) this.camera?.stop()
    this.camera = track
    this.camera.contentHint = 'motion'
    bridge.scan()
    return true
  }

  // Nach einem Angebot der Gegenseite: eigene Tracks den m-Zeilen zuordnen (Rolle aus sdp-ngc)
  private bindRemoteSlots(media: MidInfo[]): void {
    const pc = this.pc!
    for (const t of pc.getTransceivers()) {
      if (!t.mid || this.slots.some((s) => s.transceiver === t)) continue
      const info = media.find((m) => m.mid === t.mid)
      if (!info || info.kind === 'application') continue
      this.slots.push({ label: info.label, transceiver: t })
      if (info.kind === 'video') this.preferCodecs(t)
      if (info.label === 'main-audio') {
        void t.sender.replaceTrack(this.mic)
        t.direction = 'sendrecv'
      } else if (info.label === 'main-video') {
        if (this.camera) {
          void t.sender.replaceTrack(this.camera)
          t.direction = 'sendrecv'
        } else t.direction = 'recvonly'
      } else {
        t.direction = 'recvonly'
      }
    }
  }

  private async gather(): Promise<void> {
    const pc = this.pc!
    if (pc.iceGatheringState === 'complete') return
    await new Promise<void>((resolve) => {
      let relayTimer: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(max)
        clearTimeout(relayTimer)
        pc.removeEventListener('icegatheringstatechange', onState)
        pc.removeEventListener('icecandidate', onCand)
        resolve()
      }
      const onState = () => {
        if (pc.iceGatheringState === 'complete') done()
      }
      const onCand = (e: RTCPeerConnectionIceEvent) => {
        if (!e.candidate) return done()
        if (/ typ relay /.test(e.candidate.candidate) && !relayTimer) relayTimer = setTimeout(done, ICE_AFTER_RELAY)
      }
      const max = setTimeout(done, ICE_MAX_WAIT)
      pc.addEventListener('icegatheringstatechange', onState)
      pc.addEventListener('icecandidate', onCand)
    })
  }

  private describe(): LocalDescription {
    const pc = this.pc!
    const labels: Record<string, string> = {}
    for (const t of pc.getTransceivers()) {
      const l = this.labelOf(t)
      if (t.mid && l) labels[t.mid] = l
    }
    const sdp = pc.localDescription?.sdp ?? ''
    // Datenkanal: m=application bekommt das Label data
    const dataMid = /m=application[^\n]*\n(?:(?!m=)[^\n]*\n)*?a=mid:(\S+)/.exec(sdp.replace(/\r/g, ''))?.[1]
    if (dataMid) labels[dataMid] = 'data'
    return { sdp, labels }
  }

  async offer(meeting: boolean): Promise<LocalDescription> {
    const pc = this.need()
    const offer = await pc.createOffer()
    await pc.setLocalDescription({ type: 'offer', sdp: mungeLocal(offer.sdp ?? '', { type: 'offer', meeting }) })
    await this.gather()
    return this.describe()
  }

  async applyAnswer(sdp: string, provisional: boolean): Promise<void> {
    const pc = this.need()
    await pc.setRemoteDescription({ type: provisional ? 'pranswer' : 'answer', sdp })
    this.tracksChanged()
  }

  async answer(sdp: string, media: MidInfo[], meeting: boolean): Promise<LocalDescription> {
    const pc = this.need()
    if (pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' })
    await pc.setRemoteDescription({ type: 'offer', sdp })
    this.bindRemoteSlots(media)
    for (const s of this.slots) {
      const offered = media.find((m) => m.mid === s.transceiver.mid)
      if (offered && !offered.disabled) s.transceiver.direction = answerDirection(s.transceiver.direction, offered.direction)
    }
    // Wie Teams (PluginlessDataChannel): Bietet die Gegenseite einen Datenkanal an, öffnen wir main-channel selbst.
    // Der Medienserver öffnet keinen. Als DTLS-Client bekommt unserer eine gerade ID.
    if (!this.dc && media.some((m) => m.kind === 'application' && !m.disabled && m.direction !== 'inactive')) {
      this.attachChannel(pc.createDataChannel(MAIN_CHANNEL_LABEL, MAIN_CHANNEL_OPTIONS))
    }
    const answer = await pc.createAnswer()
    await pc.setLocalDescription({ type: 'answer', sdp: mungeLocal(answer.sdp ?? '', { type: 'answer', meeting }) })
    await this.gather()
    this.tracksChanged()
    return this.describe()
  }

  async rollback(): Promise<void> {
    const pc = this.pc
    if (pc && pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' })
  }

  setMuted(m: boolean): void {
    this.muted = m
    if (this.mic) this.mic.enabled = !m
  }

  private slot(label: string): Slot | undefined {
    return this.slots.find((s) => s.label === label)
  }

  // Kamera an/aus. changed: Richtung der m-Zeile geändert, ein neues Angebot ist nötig.
  async setCamera(on: boolean): Promise<{ changed: boolean; on: boolean }> {
    const s = this.slot('main-video')
    if (on) {
      if (!this.camera && !(await this.openCamera())) return { changed: false, on: false }
    } else {
      this.camera?.stop()
      this.camera = null
    }
    bridge.scan()
    if (!s) return { changed: false, on }
    await s.transceiver.sender.replaceTrack(this.camera)
    await this.inOrder(() => this.applyCameraLimits())
    const want: RTCRtpTransceiverDirection = on ? 'sendrecv' : 'recvonly'
    const changed = s.transceiver.direction !== want
    s.transceiver.direction = want
    return { changed, on }
  }

  // Vorgabe des Medienservers: Kamera begrenzen und, wenn verlangt, ein Schlüsselbild senden. Die Freigabe behält
  // ihre Auflösung (SHARE_CONSTRAINTS) und bekommt nur das Schlüsselbild.
  videoControl(target: 'camera' | 'share', limits: SendLimits): Promise<void> {
    return this.inOrder(async () => {
      if (target === 'camera') {
        this.cameraLimits = limits
        await this.applyCameraLimits()
      }
      const s = this.slot(target === 'camera' ? 'main-video' : 'applicationsharing-video')
      if (limits.keyFrame && s) await requestKeyFrame(s.transceiver.sender).catch((e: unknown) => log(`Schlüsselbild gescheitert: ${String(e).slice(0, 80)}`))
    })
  }

  private inOrder(fn: () => Promise<void>): Promise<void> {
    const run = this.paramQueue.then(fn, fn)
    this.paramQueue = run.catch(() => undefined)
    return run
  }

  // Auflösung, Bildrate und Bitrate der Kamera nach der Vorgabe (Teams' updateEncodingsWithCaps)
  private async applyCameraLimits(): Promise<void> {
    const l = this.cameraLimits
    const sender = this.slot('main-video')?.transceiver.sender
    if (!l || !sender || !this.camera) return
    const p = sender.getParameters()
    const e = p.encodings[0]
    if (!e) return
    const { width, height } = this.camera.getSettings()
    // Jede Vorgabe ist vollständig: Was fehlt, ist nicht mehr begrenzt
    e.scaleResolutionDownBy = l.maxFs !== undefined ? scaleFor(l.maxFs, width, height) : 1
    if (l.maxFps) e.maxFramerate = l.maxFps
    else delete e.maxFramerate
    if (l.maxBitrate) e.maxBitrate = l.maxBitrate
    else delete e.maxBitrate
    await sender.setParameters(p).catch((err: unknown) => log(`Kameravorgabe abgelehnt: ${String(err).slice(0, 80)}`))
  }

  async setShare(on: boolean): Promise<{ changed: boolean; on: boolean }> {
    const s = this.slot('applicationsharing-video')
    if (on && !this.screen) {
      // Die Auswahl zeigt das Anruffenster (setDisplayMediaRequestHandler im Hauptprozess)
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: SHARE_CONSTRAINTS, audio: false })
      const track = stream.getVideoTracks()[0]
      if (!track) return { changed: false, on: false }
      // 'motion' statt 'text' wie Teams: Damit wird stehender Text scharf, mit 'text' bleibt er verwaschen
      track.contentHint = 'motion'
      track.onended = () => {
        if (this.screen === track) emit({ ev: 'shareEnded' })
      }
      this.screen = track
    } else if (!on && this.screen) {
      const tr = this.screen
      this.screen = null
      tr.onended = null
      tr.stop()
    }
    bridge.scan()
    if (!s) return { changed: false, on: !!this.screen }
    await s.transceiver.sender.replaceTrack(this.screen)
    if (this.screen && s.transceiver.direction !== 'sendonly') this.shareRecv = /recv/.test(s.transceiver.direction)
    const want = shareDirection(!!this.screen, this.shareRecv)
    const changed = s.transceiver.direction !== want
    s.transceiver.direction = want
    if (this.screen) {
      // Bei wenig Bandbreite lieber weniger Bilder pro Sekunde als eine kleinere Auflösung
      const sender = s.transceiver.sender
      const p = sender.getParameters()
      p.degradationPreference = 'maintain-resolution'
      await sender.setParameters(p).catch((e: unknown) => log(`Teilen: degradationPreference abgelehnt: ${String(e).slice(0, 80)}`))
    }
    return { changed, on: !!this.screen }
  }

  setSound(volume: number, muted: boolean): void {
    this.volume = volume
    this.soundMuted = muted
    for (const el of this.audioEls.values()) this.applySoundTo(el)
    this.ring?.setGain(this.ringGain())
  }

  private applySoundTo(el: HTMLAudioElement): void {
    el.volume = Math.max(0, Math.min(1, this.volume / 100))
    el.muted = this.soundMuted
    const sink = this.devices.speaker
    if (sink) el.setSinkId(sink).catch(() => undefined)
  }

  async listDevices(): Promise<CallDevices> {
    const all = await navigator.mediaDevices.enumerateDevices()
    const pick = (kind: MediaDeviceKind, current: string | undefined) => {
      const list = all.filter((d) => d.kind === kind && d.deviceId !== 'communications')
      const sel = current && list.some((d) => d.deviceId === current) ? current : list.find((d) => d.deviceId === 'default')?.deviceId ?? list[0]?.deviceId
      return list.map((d, i) => ({ id: d.deviceId, label: d.label || `${kind} ${i + 1}`, selected: d.deviceId === sel }))
    }
    const micId = this.mic?.getSettings().deviceId ?? this.devices.mic
    const camId = this.camera?.getSettings().deviceId ?? this.devices.camera
    return { mics: pick('audioinput', micId), cameras: pick('videoinput', camId), speakers: pick('audiooutput', this.devices.speaker), noiseSuppression: this.noiseSuppression }
  }

  // Ein Wechsel ändert keine m-Zeile, braucht also nie ein neues Angebot
  async setDevice(kind: DeviceKind, id: string): Promise<{ changed: boolean }> {
    if (kind === 'speaker') {
      this.devices.speaker = id
      for (const el of this.audioEls.values()) this.applySoundTo(el)
      this.ring?.setSink(id)
    } else if (kind === 'camera') {
      const prev = this.devices.camera
      this.devices.camera = id
      if (this.camera) {
        if (!(await this.openCamera(false))) {
          this.devices.camera = prev
          throw new Error('device-unavailable')
        }
        await this.slot('main-video')?.transceiver.sender.replaceTrack(this.camera)
        await this.inOrder(() => this.applyCameraLimits())
      }
    } else {
      const prev = { mic: this.devices.mic, noise: this.noiseSuppression }
      if (kind === 'mic') this.devices.mic = id
      else this.noiseSuppression = id === 'on'
      if (!(await this.openMic(false))) {
        this.devices.mic = prev.mic
        this.noiseSuppression = prev.noise
        throw new Error('device-unavailable')
      }
      await this.slot('main-audio')?.transceiver.sender.replaceTrack(this.mic)
      if (this === media) syncNotes()
    }
    return { changed: false }
  }

  // Pegel: Gegenseite (in Besprechungen der vom Server gemischte Ton aller) und eigenes Mikrofon, 0–1
  private async levels(): Promise<void> {
    const pc = this.pc
    if (!pc || pc.connectionState === 'closed' || this !== media) return
    const stats = await pc.getStats().catch(() => null)
    if (!stats) return
    const all: AudioLevelStats[] = [...stats.values()]
    const level = (type: RTCStatsType) => Math.max(0, ...all.filter((s) => s.type === type && s.kind === 'audio').map((s) => s.audioLevel ?? 0))
    // Eigenes Mikrofon aus media-source (vor dem Senden), die Gegenseite vor Lautstärke und Stummschaltung
    // Abrunden: So zählt erst ein echter Pegel von 0,05 als Sprechen, nicht schon 0,03
    const step = (v: number) => Math.floor(v * 20) / 20
    const r = this.holdRemote.push(step(this.remotePeak()))
    // Stummschalten löscht die eigene Anzeige sofort, ohne Nachlauf
    if (this.muted) this.holdSelf.reset()
    const m = this.muted ? 0 : this.holdSelf.push(step(level('media-source')))
    if (r !== this.lastLevels.remote || m !== this.lastLevels.self) {
      this.lastLevels = { remote: r, self: m }
      emit({ ev: 'levels', remote: r, self: m })
    }
  }

  // Freiton, solange ein ausgehender Anruf klingelt: der Teams-Ton auf dem gewählten Lautsprecher,
  // mit der Lautstärke des Anrufs
  ringback(on: boolean): void {
    if (!on) {
      if (!this.ring) return
      this.ring.stop()
      this.ring = undefined
      log('Freiton aus')
      return
    }
    if (this.ring) return
    const ring = playTeamsSound('ringback', { gain: this.ringGain(), sink: this.devices.speaker, fallback: beeps })
    this.ring = ring
    void ring.source.then((s) => {
      if (this.ring === ring) log(s === 'teams' ? 'Freiton: Teams-Ton' : 'Freiton: Ersatzton, Teams-Ton fehlt')
    })
  }

  private ringGain(): number {
    return this.soundMuted ? 0 : Math.max(0, Math.min(1, this.volume / 100))
  }

  private need(): RTCPeerConnection {
    if (!this.pc) throw new Error('no-call')
    return this.pc
  }

  close(): void {
    this.ringback(false)
    clearInterval(this.levelTimer)
    this.mcp?.close()
    this.mcp = null
    this.dropChannel()
    for (const el of this.audioEls.values()) {
      el.srcObject = null
      el.remove()
    }
    this.audioEls.clear()
    for (const m of this.meters.values()) m.source.disconnect()
    this.meters.clear()
    void this.meterCtx?.close().catch(() => undefined)
    this.meterCtx = null
    for (const t of [this.mic, this.camera, this.screen]) t?.stop()
    this.mic = this.camera = this.screen = null
    this.cameraLimits = null
    if (this.pc) {
      this.pc.onconnectionstatechange = null
      this.pc.ontrack = null
      this.pc.close()
    }
    this.pc = null
    this.slots = []
    this.lastLevels = { remote: -1, self: -1 }
    this.holdRemote.reset()
    this.holdSelf.reset()
    bridge.scan()
  }
}

let media = new CallMedia()

// Mitschrift: folgt immer der aktuellen Verbindung, auch nach dem Umzug zum Gruppenanruf
const notes = new NotesRecorder((me, others) => post({ type: 'notes', me, others, at: Date.now() }))

function syncNotes(): void {
  if (notes.active) notes.bind(media.micTrack, media.remoteAudio())
}
// Zweite Verbindung, solange der Dienst den Anruf umzieht (Wechsel zum Gruppenanruf). Wie Teams'
// reconnectManager: die bisherige läuft weiter, bis feststeht, ob der Umzug geklappt hat.
let stagedMedia: CallMedia | null = null

async function stage(setup: MediaSetup): Promise<void> {
  stagedMedia?.close()
  const next = new CallMedia()
  stagedMedia = next
  await next.init(setup)
}

// Die neue Verbindung übernimmt, die bisherige endet
function commitStaged(): void {
  const next = stagedMedia
  if (next) {
    stagedMedia = null
    const old = media
    media = next
    old.close()
    if (next.pc) emit({ ev: 'connection', state: next.pc.connectionState })
    next.tracksChanged()
  }
  // Die Mitschrift nimmt ab hier die neue Verbindung auf (tracksChanged hängt sie um): deren Sprecher
  // gelten jetzt, auch wenn sie noch keine gemeldet hat
  emit({ ev: 'notesSpeakers', history: media.speakers })
}

function discardStaged(): void {
  const s = stagedMedia
  stagedMedia = null
  s?.close()
}

// Einstellungen gelten für beide Verbindungen
async function both<T>(fn: (m: CallMedia) => T | Promise<T>): Promise<T> {
  if (stagedMedia) await Promise.resolve(fn(stagedMedia)).catch((e: unknown) => log(`Neue Verbindung: ${String(e).slice(0, 80)}`))
  return fn(media)
}

// ---------- Medienbrücke (Senderseite) ----------

const BRIDGE_BITRATE = 'x-google-start-bitrate=4000;x-google-min-bitrate=1500;x-google-max-bitrate=15000'
const VIDEO_RTPMAP = /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)/i

// Startbitrate anheben, damit das Bild auf der lokalen Strecke sofort scharf ist
function boostBitrate(sdp: string): string {
  const lines = sdp.split('\r\n')
  const videoPts = new Set<string>()
  let inVideo = false
  for (const l of lines) {
    if (l.startsWith('m=')) inVideo = l.startsWith('m=video')
    const pt = inVideo && VIDEO_RTPMAP.exec(l)?.[1]
    if (pt) videoPts.add(pt)
  }
  return lines
    .flatMap((l) => {
      const fmtpPt = /^a=fmtp:(\d+) /.exec(l)?.[1]
      if (fmtpPt && videoPts.has(fmtpPt) && !l.includes('x-google-start-bitrate')) return [`${l};${BRIDGE_BITRATE}`]
      const pt = VIDEO_RTPMAP.exec(l)?.[1]
      return pt && !sdp.includes(`a=fmtp:${pt} `) ? [l, `a=fmtp:${pt} ${BRIDGE_BITRATE}`] : [l]
    })
    .join('\r\n')
}

interface Src {
  id: string
  track: MediaStreamTrack
  kind: 'camera' | 'screen' | 'self'
}

interface Receiver {
  id: number
  pc: RTCPeerConnection
  want: 'all' | Set<string>
  senders: Map<string, RTCRtpSender>
  free: RTCRtpSender[]
  negotiating: boolean
  again: boolean
}

class Bridge {
  private receivers = new Map<number, Receiver>()
  private sources = new Map<string, Src>()
  private labels: Record<string, StreamLabel> = {}
  private lastStreamsJson = ''
  private scanTimer: ReturnType<typeof setTimeout> | null = null
  private codecOrder: RTCRtpCodec[] | null | undefined
  private codecSet = new WeakSet<RTCRtpTransceiver>()

  scan(): void {
    if (this.scanTimer) return
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null
      this.scanNow()
    }, 100)
  }

  private collect(): Map<string, Src> {
    const out = new Map<string, Src>()
    if (media.camera && media.camera.readyState === 'live') out.set(SELF_STREAM, { id: SELF_STREAM, track: media.camera, kind: 'self' })
    if (media.screen && media.screen.readyState === 'live') out.set(SELF_SCREEN_STREAM, { id: SELF_SCREEN_STREAM, track: media.screen, kind: 'screen' })
    const pc = media.pc
    if (pc) {
      for (const t of pc.getTransceivers()) {
        const tr = t.receiver.track
        if (!t.mid || tr.kind !== 'video' || tr.readyState !== 'live' || tr.muted) continue
        if (!/recv/.test(t.currentDirection ?? t.direction)) continue
        const id = remoteStreamId(t.mid)
        // Nur m-Zeilen, denen der Hauptprozess eine Person zuordnet. In Besprechungen zeigt eine abbestellte
        // m-Zeile sonst das letzte Bild weiter, als Kachel „Teilnehmer“ neben derselben Person auf ihrer neuen m-Zeile.
        const l = this.labels[id]
        if (!l) continue
        out.set(id, { id, track: tr, kind: l.kind })
      }
    }
    return out
  }

  private infos(): MediaStreamInfo[] {
    return [...this.sources.values()].map((s) => {
      const l = this.labels[s.id]
      const st = s.track.getSettings()
      if (s.id === SELF_STREAM) return { streamId: s.id, label: 'Du', kind: 'self', width: st.width, height: st.height }
      if (s.id === SELF_SCREEN_STREAM) return { streamId: s.id, label: 'Deine Bildschirmfreigabe', kind: 'screen', width: st.width, height: st.height }
      return { streamId: s.id, label: l?.label ?? 'Teilnehmer', kind: s.kind === 'screen' ? 'screen' : 'camera', external: l?.external, speaking: l?.speaking, width: st.width, height: st.height }
    })
  }

  private scanNow(): void {
    this.sources = this.collect()
    const info = this.infos()
    const json = JSON.stringify(info.map((i) => ({ ...i, width: undefined, height: undefined })))
    if (json !== this.lastStreamsJson) {
      this.lastStreamsJson = json
      post({ type: 'streams', streams: info })
    }
    for (const r of this.receivers.values()) this.sync(r)
  }

  setLabels(labels: Record<string, StreamLabel>): void {
    this.labels = labels
    this.scan()
  }

  // Transceiver-MID -> Stream-ID
  private mids(r: Receiver): Record<string, string> {
    const mids: Record<string, string> = {}
    for (const t of r.pc.getTransceivers()) {
      if (!t.mid) continue
      for (const [sid, s] of r.senders) if (s === t.sender) mids[t.mid] = sid
    }
    return mids
  }

  private sendMap(r: Receiver): void {
    post({ type: 'bridge', msg: { type: 'map', receiverId: r.id, mids: this.mids(r) } })
  }

  // H.264 vor VP8: macOS kodiert H.264 in Hardware. Jeder Stream wird für die Brücke neu kodiert.
  private preferred(): RTCRtpCodec[] | null {
    if (this.codecOrder !== undefined) return this.codecOrder
    const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? []
    const rank = (c: RTCRtpCodec): number => {
      if (c.mimeType.toLowerCase() !== 'video/h264' || !/packetization-mode=1/.test(c.sdpFmtpLine ?? '')) return 2
      return /profile-level-id=42e0/i.test(c.sdpFmtpLine ?? '') ? 0 : 1
    }
    this.codecOrder = codecs.some((c) => rank(c) < 2) ? [...codecs].sort((a, b) => rank(a) - rank(b)) : null
    return this.codecOrder
  }

  private preferCodecs(pc: RTCPeerConnection): void {
    const codecs = this.preferred()
    if (!codecs) return
    for (const t of pc.getTransceivers()) {
      if (this.codecSet.has(t)) continue
      this.codecSet.add(t)
      setCodecs(t, codecs)
    }
  }

  private tune(sender: RTCRtpSender, kind: Src['kind']): void {
    const p = sender.getParameters()
    if (!p.encodings.length) p.encodings = [{}]
    p.encodings[0].maxBitrate = kind === 'screen' ? 12_000_000 : 4_000_000
    p.degradationPreference = kind === 'screen' ? 'maintain-resolution' : 'balanced'
    sender.setParameters(p).catch(() => undefined)
  }

  private sync(r: Receiver): void {
    if (r.pc.signalingState === 'closed') return
    const wanted = [...this.sources.values()].filter((s) => r.want === 'all' || r.want.has(s.id))
    const ids = new Set(wanted.map((s) => s.id))
    let changed = false
    let needNeg = false
    for (const [sid, sender] of [...r.senders]) {
      if (ids.has(sid) && sender.track === this.sources.get(sid)?.track) continue
      r.senders.delete(sid)
      sender.replaceTrack(null).catch(() => undefined)
      r.free.push(sender)
      changed = true
    }
    for (const s of wanted) {
      if (r.senders.has(s.id)) continue
      const reuse = r.free.shift()
      if (reuse) {
        reuse.replaceTrack(s.track).catch(() => undefined)
        r.senders.set(s.id, reuse)
        this.tune(reuse, s.kind)
      } else {
        const sender = r.pc.addTrack(s.track)
        r.senders.set(s.id, sender)
        this.tune(sender, s.kind)
        needNeg = true
      }
      changed = true
    }
    if (needNeg) void this.negotiate(r)
    else if (changed) this.sendMap(r)
  }

  private async negotiate(r: Receiver): Promise<void> {
    if (r.negotiating) {
      r.again = true
      return
    }
    r.negotiating = true
    r.again = false
    try {
      this.preferCodecs(r.pc)
      const offer = await r.pc.createOffer()
      await r.pc.setLocalDescription(offer)
      post({ type: 'bridge', msg: { type: 'offer', receiverId: r.id, sdp: r.pc.localDescription?.sdp ?? '', mids: this.mids(r) } })
    } catch (e) {
      log(`Brücke: Aushandeln gescheitert ${String(e).slice(0, 80)}`)
      r.negotiating = false
    }
  }

  async onMessage(msg: BridgeMessage): Promise<void> {
    if (msg.type === 'subscribe') {
      this.receivers.get(msg.receiverId)?.pc.close()
      const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' })
      const r: Receiver = { id: msg.receiverId, pc, want: msg.streams === 'all' ? 'all' : new Set(msg.streams), senders: new Map(), free: [], negotiating: false, again: false }
      this.receivers.set(r.id, r)
      pc.onicecandidate = (e) => post({ type: 'bridge', msg: { type: 'ice', receiverId: r.id, from: 'engine', candidate: e.candidate ? e.candidate.toJSON() : null } })
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          pc.close()
          this.receivers.delete(r.id)
          post({ type: 'bridge', msg: { type: 'failed', receiverId: r.id } })
        }
      }
      this.scanNow()
      if (r.senders.size === 0) {
        // Auch ohne Video verbinden, damit spätere Tracks per replaceTrack laufen
        r.free.push(pc.addTransceiver('video', { direction: 'sendonly' }).sender)
        void this.negotiate(r)
      }
      post({ type: 'streams', streams: this.infos() })
      return
    }
    if (msg.type === 'streams') return
    const r = this.receivers.get(msg.receiverId)
    if (!r) return
    if (msg.type === 'unsubscribe') {
      r.pc.close()
      this.receivers.delete(r.id)
    } else if (msg.type === 'want') {
      r.want = msg.streams === 'all' ? 'all' : new Set(msg.streams)
      this.sync(r)
    } else if (msg.type === 'answer') {
      try {
        await r.pc.setRemoteDescription({ type: 'answer', sdp: boostBitrate(msg.sdp) })
      } catch (e) {
        log(`Brücke: Antwort gescheitert ${String(e).slice(0, 80)}`)
      }
      r.negotiating = false
      this.sendMap(r)
      if (r.again) void this.negotiate(r)
    } else if (msg.type === 'ice' && msg.from === 'receiver' && msg.candidate) {
      await r.pc.addIceCandidate(msg.candidate).catch(() => undefined)
    }
  }
}

const bridge = new Bridge()

// ---------- Befehle ----------

async function run(cmd: MediaCommand): Promise<unknown> {
  switch (cmd.op) {
    case 'setup':
      return media.init(cmd.setup)
    case 'offer':
      return media.offer(cmd.meeting)
    case 'applyAnswer':
      return media.applyAnswer(cmd.sdp, cmd.provisional)
    case 'answer': {
      const target = cmd.staged ? stagedMedia : media
      if (!target) throw new Error('no-staged-call')
      return target.answer(cmd.sdp, cmd.media, cmd.meeting)
    }
    case 'stage':
      return stage(cmd.setup)
    case 'commit':
      return commitStaged()
    case 'discard':
      return discardStaged()
    case 'rollback':
      return media.rollback()
    case 'mute':
      return both((m) => m.setMuted(cmd.muted))
    case 'camera':
      return media.setCamera(cmd.on)
    case 'share':
      return media.setShare(cmd.on)
    case 'sound':
      return both((m) => m.setSound(cmd.volume, cmd.muted))
    case 'devices':
      return media.listDevices()
    case 'device':
      return both((m) => m.setDevice(cmd.kind, cmd.id))
    case 'labels':
      return bridge.setLabels(cmd.labels)
    case 'requestVideo':
      (stagedMedia ?? media).mcp?.requestVideo(cmd.subs)
      return
    case 'sourceId':
      (stagedMedia ?? media).mcp?.setSourceId(cmd.id)
      return
    case 'videoControl': {
      // Beide Verbindungen gleich einreihen: Zieht die neue während des Wartens um, käme eine spätere Vorgabe sonst davor
      const targets = [stagedMedia, media].filter((m): m is CallMedia => !!m)
      await Promise.all(targets.map((m) => m.videoControl(cmd.target, cmd.limits)))
      return
    }
    case 'ringback':
      return media.ringback(cmd.on)
    case 'notes':
      if (!cmd.on) return notes.stop()
      notes.start()
      return syncNotes()
    case 'close':
      notes.stop()
      discardStaged()
      return media.close()
  }
}

export function startMediaHost(): void {
  window.teams.on('media-cmd', ({ id, cmd }) => {
    run(cmd).then(
      (value) => post({ type: 'result', id, ok: true, value }),
      (e: unknown) => post({ type: 'result', id, ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) })
    )
  })
  window.teams.on('bridge-in', (msg) => void bridge.onMessage(msg))
  post({ type: 'ready' })
}
