/* eslint-disable @typescript-eslint/no-explicit-any */
// Medienfenster eines Anrufs (versteckt, Route /media). Hält die WebRTC-Verbindung zu Teams: Mikrofon,
// Kamera, Bildschirmfreigabe, Ton der Gegenseite und in Besprechungen den Datenkanal main-channel.
// Die Signalisierung macht der Hauptprozess (src/main/calling). Er schickt Befehle (media-cmd) und bekommt
// SDP in Chromiums Form zurück; die Umwandlung in den Dialekt von Teams passiert dort.
//
// Die Videos gehen wie bisher über die Medienbrücke an das Anruffenster und die Pop-outs: je Empfänger eine
// lokale WebRTC-Verbindung, auf der dieses Fenster die gewünschten Tracks sendet.
import { acceptsChannelId, MAIN_CHANNEL_LABEL, MAIN_CHANNEL_OPTIONS, MediaControl } from '@shared/calling/media-control'
import { cameraConstraints, micConstraints, SHARE_CONSTRAINTS } from '@shared/calling/capture'
import { mungeLocal, videoCodecPreferences } from '@shared/calling/sdp-ngc'
import {
  remoteStreamId,
  SELF_SCREEN_STREAM,
  SELF_STREAM,
  type LocalDescription,
  type MediaCommand,
  type MediaEvent,
  type MediaHostMessage,
  type MediaPlanEntry,
  type MediaSetup,
  type MidInfo,
  type StreamLabel
} from '@shared/calling/media-host'
import type { BridgeMessage, CallDevices, MediaStreamInfo } from '@shared/types'
import { playTeamsSound, type SoundLoop } from '../lib/teams-sound'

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

interface Slot {
  label: string
  transceiver: RTCRtpTransceiver
}

class CallMedia {
  pc: RTCPeerConnection | null = null
  setup?: MediaSetup
  slots: Slot[] = []
  mic: MediaStreamTrack | null = null
  camera: MediaStreamTrack | null = null
  screen: MediaStreamTrack | null = null
  muted = false
  volume = 100
  soundMuted = false
  devices: { mic?: string; camera?: string; speaker?: string } = {}
  noiseSuppression = true
  dc: RTCDataChannel | null = null
  mcp: MediaControl | null = null
  private audioEls = new Map<string, HTMLAudioElement>()
  private levelTimer?: ReturnType<typeof setInterval>
  private lastLevels = { remote: -1, self: -1 }
  private ring?: SoundLoop

  async init(setup: MediaSetup): Promise<void> {
    this.close()
    this.setup = setup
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
    try {
      const prefs = videoCodecPreferences(RTCRtpReceiver.getCapabilities('video')?.codecs ?? [])
      if (prefs.length) t.setCodecPreferences(prefs)
    } catch (e) {
      log(`Codec-Vorgabe gescheitert: ${String(e).slice(0, 80)}`)
    }
  }

  private attachChannel(dc: RTCDataChannel): void {
    if (this.dc && this.dc !== dc) {
      this.dc.onopen = this.dc.onmessage = this.dc.onclose = null
      if (this.dc.readyState !== 'closed') this.dc.close()
    }
    this.mcp?.close()
    dc.binaryType = 'arraybuffer'
    this.dc = dc
    const mcp = new MediaControl({
      send: (b) => {
        if (dc.readyState === 'open') dc.send(b as Uint8Array<ArrayBuffer>)
        else throw new Error('closed')
      },
      log,
      onDominantSpeakers: (history) => emit({ ev: 'dominantSpeakers', history }),
      onSendLimits: (limits) => emit({ ev: 'sendLimits', limits }),
      onState: (state) => emit({ ev: 'mcp', state })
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
      el.srcObject = new MediaStream([e.track])
      this.applySoundTo(el)
      document.body.appendChild(el)
      this.audioEls.set(mid || e.track.id, el)
      void el.play().catch(() => undefined)
    }
    e.track.onunmute = () => this.tracksChanged()
    e.track.onmute = () => this.tracksChanged()
    e.track.onended = () => this.tracksChanged()
    this.tracksChanged()
  }

  tracksChanged(): void {
    if (!this.pc || this !== media) return
    const tracks = this.pc
      .getTransceivers()
      .filter((t) => t.mid && t.receiver.track)
      .map((t) => ({ mid: t.mid!, kind: t.receiver.track.kind as 'audio' | 'video', label: this.labelOf(t), receiving: !t.receiver.track.muted && t.receiver.track.readyState === 'live' && /recv/.test(t.currentDirection ?? t.direction) }))
    emit({ ev: 'tracks', tracks })
    bridge.scan()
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
    const want: RTCRtpTransceiverDirection = on ? 'sendrecv' : 'recvonly'
    const changed = s.transceiver.direction !== want
    s.transceiver.direction = want
    return { changed, on }
  }

  async setShare(on: boolean): Promise<{ changed: boolean; on: boolean }> {
    const s = this.slot('applicationsharing-video')
    if (on && !this.screen) {
      // Die Auswahl zeigt das Anruffenster (setDisplayMediaRequestHandler im Hauptprozess)
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: SHARE_CONSTRAINTS, audio: false })
      const track = stream.getVideoTracks()[0]
      if (!track) return { changed: false, on: false }
      // Nicht 'text' wie Teams: Damit kodiert OpenH264 im Bildschirm-Modus, und der geht im Test nie unter QP 26,
      // auch mit 4 Mbit/s nicht. Text und Kanten bleiben verwaschen. Mit 'motion' wird ein ruhiges Bild nach und
      // nach scharf (QP 13). Die Auflösung hält trotzdem degradationPreference unten.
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
    const recv = /recv/.test(s.transceiver.direction)
    const want: RTCRtpTransceiverDirection = this.screen ? (recv ? 'sendrecv' : 'sendonly') : recv ? 'recvonly' : 'inactive'
    const changed = s.transceiver.direction !== want
    s.transceiver.direction = want
    if (this.screen) {
      try {
        const p = s.transceiver.sender.getParameters()
        if (!p.encodings?.length) p.encodings = [{}]
        ;(p as any).degradationPreference = 'maintain-resolution'
        await s.transceiver.sender.setParameters(p)
      } catch {
        /* nicht jede Version kennt es */
      }
      this.checkShare(this.screen, s.transceiver.sender)
    }
    return { changed, on: !!this.screen }
  }

  // Nach 10 s und nach 1 min ins Log, wie das geteilte Bild rausgeht: ob überhaupt Bilder kodiert werden (ein
  // zu großer Bildschirm lieferte stumm 0), in welcher Größe, mit welcher Bitrate und wie stark komprimiert
  // (QP: je höher, desto matschiger; H.264 reicht bis 51). Nur Zahlen.
  private checkShare(track: MediaStreamTrack, sender: RTCRtpSender): void {
    const started = Date.now()
    for (const after of [10_000, 60_000]) {
      setTimeout(() => {
        if (this.screen !== track) return
        void sender
          .getStats()
          .then((stats) => log(`Teilen nach ${after / 1000} s: ${shareStats(stats, (Date.now() - started) / 1000, this.shareLimitKbps())}`))
          .catch(() => undefined)
      }, after)
    }
  }

  // b=AS der Teilen-m-Zeile in der Beschreibung der Gegenseite: so viel darf Chromium höchstens senden
  private shareLimitKbps(): number | undefined {
    const sdp = this.pc?.remoteDescription?.sdp
    const mid = this.slot('applicationsharing-video')?.transceiver.mid
    if (!sdp || !mid) return undefined
    const section = sdp.split(/\r?\n(?=m=)/).find((x) => new RegExp(`^a=mid:${mid}\\r?$`, 'm').test(x))
    const as = section && /^b=AS:(\d+)/m.exec(section)
    return as ? Number(as[1]) : undefined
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
    if (sink && (el as any).setSinkId) void (el as any).setSinkId(sink).catch(() => undefined)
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

  async setDevice(kind: string, id: string): Promise<{ changed: boolean }> {
    if (kind === 'speaker') {
      this.devices.speaker = id
      for (const el of this.audioEls.values()) this.applySoundTo(el)
      this.ring?.setSink(id)
      return { changed: false }
    }
    if (kind === 'mic' || kind === 'noise') {
      const prev = { mic: this.devices.mic, noise: this.noiseSuppression }
      if (kind === 'mic') this.devices.mic = id
      else this.noiseSuppression = id === 'on'
      if (!(await this.openMic(false))) {
        this.devices.mic = prev.mic
        this.noiseSuppression = prev.noise
        throw new Error('device-unavailable')
      }
      const s = this.slot('main-audio')
      if (s) await s.transceiver.sender.replaceTrack(this.mic)
      return { changed: false }
    }
    if (kind === 'camera') {
      const prev = this.devices.camera
      this.devices.camera = id
      if (this.camera) {
        if (!(await this.openCamera(false))) {
          this.devices.camera = prev
          throw new Error('device-unavailable')
        }
        const s = this.slot('main-video')
        if (s) await s.transceiver.sender.replaceTrack(this.camera)
      }
      return { changed: false }
    }
    return { changed: false }
  }

  // Pegel: Gegenseite (1:1) und eigenes Mikrofon, 0–1
  private async levels(): Promise<void> {
    const pc = this.pc
    if (!pc || pc.connectionState === 'closed' || this !== media) return
    let remote = 0
    let self = 0
    try {
      const stats = await pc.getStats()
      stats.forEach((s: any) => {
        if (s.type === 'inbound-rtp' && s.kind === 'audio' && typeof s.audioLevel === 'number') remote = Math.max(remote, s.audioLevel)
        if (s.type === 'media-source' && s.kind === 'audio' && typeof s.audioLevel === 'number') self = Math.max(self, s.audioLevel)
      })
    } catch {
      return
    }
    if (this.muted) self = 0
    const r = Math.round(remote * 20) / 20
    const m = Math.round(self * 20) / 20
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
    if (this.dc) {
      this.dc.onopen = this.dc.onmessage = this.dc.onclose = null
      if (this.dc.readyState !== 'closed') this.dc.close()
    }
    this.dc = null
    for (const el of this.audioEls.values()) {
      el.srcObject = null
      el.remove()
    }
    this.audioEls.clear()
    for (const t of [this.mic, this.camera, this.screen]) t?.stop()
    this.mic = this.camera = this.screen = null
    if (this.pc) {
      this.pc.onconnectionstatechange = null
      this.pc.ontrack = null
      this.pc.close()
    }
    this.pc = null
    this.slots = []
    this.lastLevels = { remote: -1, self: -1 }
    bridge.scan()
  }
}

let media = new CallMedia()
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
  if (!next) return
  stagedMedia = null
  const old = media
  media = next
  old.close()
  if (next.pc) emit({ ev: 'connection', state: next.pc.connectionState })
  next.tracksChanged()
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

// Logzeile zum Teilen aus den Statistiken des Senders
function shareStats(stats: RTCStatsReport, seconds: number, limitKbps: number | undefined): string {
  let out: any
  let pair: any
  const codecs = new Map<string, string>()
  stats.forEach((r: any) => {
    if (r.type === 'outbound-rtp') out = r
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r
    if (r.type === 'codec') codecs.set(r.id, String(r.mimeType ?? '').replace(/^video\//, ''))
  })
  if (!out) return 'kein Sendestrom'
  const frames = out.framesEncoded ?? 0
  const kbps = (n: number | undefined) => (typeof n === 'number' ? Math.round(n / 1000) : '?')
  const parts = [
    `${frames} Bilder kodiert`,
    `${out.frameWidth ?? 0}×${out.frameHeight ?? 0}`,
    `${out.framesPerSecond ?? 0} B/s`,
    `${codecs.get(out.codecId) ?? '?'} ${out.encoderImplementation ?? '?'}`,
    `${kbps(((out.bytesSent ?? 0) * 8) / Math.max(seconds, 1))} kbit/s im Mittel`,
    `Ziel ${kbps(out.targetBitrate)} kbit/s`,
    `QP ${frames && typeof out.qpSum === 'number' ? Math.round(out.qpSum / frames) : '?'}`,
    `Grenze ${out.qualityLimitationReason ?? '?'}`,
    `verfügbar ${kbps(pair?.availableOutgoingBitrate)} kbit/s`,
    `b=AS ${limitKbps ?? '-'}`
  ]
  return parts.join(', ')
}

// ---------- Medienbrücke (Senderseite) ----------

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
  labels: Record<string, StreamLabel> = {}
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
        const l = this.labels[id]
        out.set(id, { id, track: tr, kind: l?.kind ?? (media.labelOf(t) === 'applicationsharing-video' ? 'screen' : 'camera') })
      }
    }
    return out
  }

  infos(): MediaStreamInfo[] {
    return [...this.sources.values()].map((s) => {
      const l = this.labels[s.id]
      const st = s.track.getSettings()
      if (s.id === SELF_STREAM) return { streamId: s.id, label: 'Du', kind: 'self', width: st.width, height: st.height }
      if (s.id === SELF_SCREEN_STREAM) return { streamId: s.id, label: 'Deine Bildschirmfreigabe', kind: 'screen', width: st.width, height: st.height }
      return { streamId: s.id, label: l?.label ?? 'Teilnehmer', kind: s.kind === 'screen' ? 'screen' : 'camera', external: l?.external, speaking: l?.speaking, width: st.width, height: st.height }
    })
  }

  scanNow(): void {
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

  private sendMap(r: Receiver): void {
    const mids: Record<string, string> = {}
    for (const t of r.pc.getTransceivers()) {
      if (!t.mid) continue
      for (const [sid, s] of r.senders) if (s === t.sender) mids[t.mid] = sid
    }
    post({ type: 'bridge', msg: { type: 'map', receiverId: r.id, mids } })
  }

  // H.264 vor VP8: macOS kodiert H.264 in Hardware. Jeder Stream wird für die Brücke neu kodiert.
  private preferred(): RTCRtpCodec[] | null {
    if (this.codecOrder !== undefined) return this.codecOrder
    this.codecOrder = null
    try {
      const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? []
      const rank = (c: RTCRtpCodec): number => {
        if (c.mimeType.toLowerCase() !== 'video/h264' || !/packetization-mode=1/.test(c.sdpFmtpLine ?? '')) return 2
        return /profile-level-id=42e0/i.test(c.sdpFmtpLine ?? '') ? 0 : 1
      }
      if (codecs.some((c) => rank(c) < 2)) this.codecOrder = [...codecs].sort((a, b) => rank(a) - rank(b))
    } catch {
      /* ignore */
    }
    return this.codecOrder
  }

  private preferCodecs(pc: RTCPeerConnection): void {
    const codecs = this.preferred()
    if (!codecs) return
    for (const t of pc.getTransceivers()) {
      if (this.codecSet.has(t)) continue
      this.codecSet.add(t)
      try {
        t.setCodecPreferences(codecs)
      } catch {
        /* ignore */
      }
    }
  }

  private tune(sender: RTCRtpSender, kind: string): void {
    try {
      const p = sender.getParameters()
      if (!p.encodings || p.encodings.length === 0) p.encodings = [{}]
      p.encodings[0].maxBitrate = kind === 'screen' ? 12_000_000 : 4_000_000
      ;(p as any).degradationPreference = kind === 'screen' ? 'maintain-resolution' : 'balanced'
      sender.setParameters(p).catch(() => undefined)
    } catch {
      /* ignore */
    }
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
      const mids: Record<string, string> = {}
      for (const t of r.pc.getTransceivers()) {
        if (!t.mid) continue
        for (const [sid, s] of r.senders) if (s === t.sender) mids[t.mid] = sid
      }
      post({ type: 'bridge', msg: { type: 'offer', receiverId: r.id, sdp: r.pc.localDescription?.sdp ?? '', mids } })
    } catch (e) {
      log(`Brücke: Aushandeln gescheitert ${String(e).slice(0, 80)}`)
      r.negotiating = false
    }
  }

  // Startbitrate anheben, damit das Bild auf der lokalen Strecke sofort scharf ist
  private boost(sdp: string): string {
    const lines = sdp.split('\r\n')
    const videoPts = new Set<string>()
    let inVideo = false
    for (const l of lines) {
      if (l.startsWith('m=')) inVideo = l.startsWith('m=video')
      const m = inVideo ? l.match(/^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)/i) : null
      if (m) videoPts.add(m[1])
    }
    const out: string[] = []
    for (const l of lines) {
      const m = l.match(/^a=fmtp:(\d+) (.*)$/)
      if (m && videoPts.has(m[1]) && !/x-google-start-bitrate/.test(l)) {
        out.push(`${l};x-google-start-bitrate=4000;x-google-min-bitrate=1500;x-google-max-bitrate=15000`)
        continue
      }
      out.push(l)
      const rm = l.match(/^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)/i)
      if (rm && !sdp.includes(`a=fmtp:${rm[1]} `)) out.push(`a=fmtp:${rm[1]} x-google-start-bitrate=4000;x-google-min-bitrate=1500;x-google-max-bitrate=15000`)
    }
    return out.join('\r\n')
  }

  async onMessage(msg: BridgeMessage & { receiverId?: number }): Promise<void> {
    if (msg.type === 'subscribe') {
      const old = this.receivers.get(msg.receiverId)
      if (old) old.pc.close()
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
        pc.addTransceiver('video', { direction: 'sendonly' })
        r.free.push(pc.getTransceivers()[0].sender)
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
        await r.pc.setRemoteDescription({ type: 'answer', sdp: this.boost(msg.sdp) })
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
    case 'ringback':
      return media.ringback(cmd.on)
    case 'close':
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
  window.teams.on('bridge-in', (msg) => void bridge.onMessage(msg as BridgeMessage & { receiverId?: number }))
  navigator.mediaDevices.addEventListener('devicechange', () => emit({ ev: 'devicesChanged' }))
  post({ type: 'ready' })
}
