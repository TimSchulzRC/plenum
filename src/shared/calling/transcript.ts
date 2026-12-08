// Live-Transkription ohne Teams-Web-App (docs/research/teams-calls.md, „Live-Transkription“). Microsofts
// Aufnahme-Bot kommt wie eine Person in den Anruf (addParticipant mit participantInvitationData.botData), Start und
// Stopp gehen als Befehl an die commandUrl aus seinen Endpunkt-Metadaten, die Zeilen schickt er über den
// Datenkanal main-channel mit Daten-ID 3. Den Zustand nennt sein Roster-Eintrag (realTimeTranscript.state).
// Rein und ohne Electron, damit die Tests es direkt laden.
import type { TranscriptEntry } from '../types'

// Entra-Ressource des Aufnahmedienstes. Ihr Token geht in die Einladung und in jeden Befehl.
export const RECORDER_RESOURCE = '4580fd1d-e5a3-4f56-9ad1-aab0e3bf8f76'
// Aufnahme-Bot für Aufzeichnung und Transkription, den die Web-App einlädt (callRecording.recordingBotMri)
export const RECORDER_BOT = '28:bdd75849-e0a6-4cce-8fc1-d7c0d4da43e5'
// Bots, denen Plenum den Token schickt und deren Zeilen es zeigt: Aufnahme-Bot und Untertitel-Bot, je auch für GCC
export const TRANSCRIPT_BOTS = new Set([RECORDER_BOT, '28:4b25d9f8-18f5-4d09-a582-cd0a28f63181', '28:b1902c3e-b9f7-4650-9b23-5772bd429747', '28:a8011016-05a6-4f6e-b2b3-26543cf329a0'])

// recorderFeatures wie in Teams' Produktion: nur Folien in der Aufzeichnung an
const RECORDER_FEATURES = {
  meetingOrganiser: false,
  enablePPTSharing: true,
  intermediateLiveCaptions: false,
  actionItemsEnabled: false,
  enableEmailAndMeetingLanguageModel: false,
  ceoSummit: false,
  useUnmixedAudio: false,
  enableTranscriptMeetingChaptering: false
}

interface BotContext {
  callId: string
  // Chat des Anrufs oder der Besprechung
  threadId: string
  title?: string
  // Objekt-ID des Organisators aus dem Besprechungslink
  organizerId?: string
  correlationId: string
}

function organizer(id: string | undefined) {
  return id ? { meetingOrganizer: `8:orgid:${id}` } : {}
}

// participantInvitationData der Einladung (CallingBot.createBotPayload). Wie in der Web-App der kombinierte Bot; was er
// tut, sagt erst der Befehl. clientInfo ohne Ring der Web-App wie dort im Fallback.
export function botInvitation(o: BotContext & { token: string }) {
  return {
    botData: {
      meetingTitle: o.title,
      clientInfo: 'Teams-local',
      callId: o.callId,
      threadId: o.threadId,
      recorderFeatures: RECORDER_FEATURES,
      mode: 'RecordingAndTranscription',
      iCalUid: null,
      consumerType: 'Teams',
      correlationId: o.correlationId,
      initiatorUserToken: o.token,
      ...organizer(o.organizerId)
    }
  }
}

// Dateiname des Transkripts in OneDrive wie bei Teams: <Titel>-<JJJJMMTT_hhmmss>-Meeting Transcript
function fileName(title: string, now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  const suffix = 'Meeting Transcript'
  return `${title.trim().slice(0, 196 - (2 + suffix.length + stamp.length))}-${stamp}-${suffix}`
}

// Befehl an die commandUrl des Bots (CallingBotRestClient.sendCommand), nur Transkription (realTimeTranscript).
// stop hat keine Parameter.
export function botCommand(action: 'start' | 'stop', o: BotContext & { self: { id: string; participantId: string } }, now = new Date()) {
  return {
    timestamp: now.toJSON(),
    participantMri: o.self.id,
    participantLegId: o.self.participantId,
    action,
    mode: 'transcription',
    processingModes: ['realTimeTranscript'],
    actionParameters:
      action === 'start'
        ? {
            recordingFeatures: RECORDER_FEATURES,
            recordingStorageSettings: [{ StorageType: 'OnedriveForBusiness', StorageLocation: 'Recordings', FileName: fileName(o.title ?? '', now) }],
            iCalUid: null,
            correlationId: o.correlationId,
            meetingTitle: o.title,
            ...organizer(o.organizerId),
            type: 'start'
          }
        : undefined,
    participantSkypeToken: ''
  }
}

// ---------- Zeilen vom Datenkanal ----------

export interface BotData {
  recognitionResults: unknown[]
  events: unknown[]
}

// Nutzdaten der Daten-ID 3: UTF-8-JSON ohne Versionsbyte. Behalten werden nur Zeilen und Ereignisse, Übersetzungen,
// Copilot und der Rest fallen weg.
export function decodeBotData(data: Uint8Array): BotData | undefined {
  let m: { recognitionResults?: unknown; events?: unknown } | null
  try {
    m = JSON.parse(new TextDecoder().decode(data))
  } catch {
    return undefined
  }
  const recognitionResults = Array.isArray(m?.recognitionResults) ? m.recognitionResults : []
  const events = Array.isArray(m?.events) ? m.events : []
  return recognitionResults.length || events.length ? { recognitionResults, events } : undefined
}

// Zeitstempel des Bots: 100-ns-Schritte seit 1900 → Millisekunden seit 1970
export function ticksToMs(ticks: number): number {
  return ticks / 1e4 - 2208988800000
}

interface RawResult {
  id?: unknown
  userId?: unknown
  displayName?: unknown
  text?: unknown
  isFinal?: unknown
  timestampAudioSent?: unknown
  roomId?: unknown
}

interface RawEvent {
  id?: unknown
  type?: unknown
  userId?: unknown
  displayName?: unknown
  timestamp?: unknown
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function time(v: unknown): number | undefined {
  return typeof v === 'number' && v > 0 ? Math.round(ticksToMs(v)) : undefined
}

export interface TranscriptContext {
  // participantId des Bot-Endpunkts, der gerade transkribiert. Andere Endpunkte (Übergabe an einen neuen) fallen weg.
  bot: string
  // Name aus dem Roster, wenn der Bot keinen mitschickt
  nameOf(mri: string): string | undefined
  // Hinweiszeile, wenn jemand die Transkription startet oder beendet
  eventText(started: boolean, name: string | undefined): string
}

// Live-Transkript eines Anrufs. Wie Teams (enrichUtteranceData) hat jede sprechende Person höchstens eine offene
// Zeile: Zwischenstände ersetzen ihren Text, das Endergebnis schließt sie.
export class LiveTranscript {
  readonly entries: TranscriptEntry[] = []
  // Sprecher (roomId oder MRI) → Index seiner offenen Zeile
  private open = new Map<string, number>()
  private seq = 0

  // Neue und geänderte Einträge
  add(data: BotData, ctx: TranscriptContext): TranscriptEntry[] {
    const changed = new Map<string, TranscriptEntry>()
    const ours = (id: unknown) => typeof id === 'string' && id.split('/')[0] === ctx.bot
    for (const raw of data.recognitionResults) {
      const r = (raw ?? {}) as RawResult
      const text = str(r.text)
      if (!text || !ours(r.id)) continue
      const user = str(r.userId)
      const key = str(r.roomId) ?? user ?? ''
      const i = this.open.get(key)
      const prev = i === undefined ? undefined : this.entries[i]
      const entry: TranscriptEntry = { id: prev?.id ?? `t${++this.seq}`, text, speaker: str(r.displayName) ?? (user && ctx.nameOf(user)), at: prev?.at ?? time(r.timestampAudioSent) }
      if (i === undefined) {
        this.entries.push(entry)
        if (r.isFinal === false) this.open.set(key, this.entries.length - 1)
      } else {
        this.entries[i] = entry
        if (r.isFinal === true) this.open.delete(key)
      }
      changed.set(entry.id, entry)
    }
    for (const raw of data.events) {
      const e = (raw ?? {}) as RawEvent
      if ((e.type !== 'TranscriptStarted' && e.type !== 'TranscriptStopped') || !ours(e.id)) continue
      const user = str(e.userId)
      const entry: TranscriptEntry = { id: `t${++this.seq}`, text: ctx.eventText(e.type === 'TranscriptStarted', str(e.displayName) ?? (user && ctx.nameOf(user))), at: time(e.timestamp), event: true }
      this.entries.push(entry)
      changed.set(entry.id, entry)
    }
    return [...changed.values()]
  }
}
