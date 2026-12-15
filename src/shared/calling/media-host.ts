// Nachrichten zwischen Hauptprozess und dem versteckten Medienfenster eines Anrufs (Route /media), das
// WebRTC-Verbindung, Geräte und Ton hält. Videos gehen über die Medienbrücke (BridgeMessage) an die Fenster.
import type { BridgeMessage, CallDevices, MediaStreamInfo } from '../types'
import type { VideoSubscription } from './media-control'
import type { SendLimits } from './video-control'
import type { BotData } from './transcript'
import type { NgcMediaInfo, PlannedMedia } from './sdp-ngc'

export type MediaPlanEntry = PlannedMedia

export interface MediaDevicesChoice {
  mic?: string
  camera?: string
  speaker?: string
}

export interface MediaSetup {
  iceServers: { urls: string[]; username?: string; credential?: string }[]
  // m-Zeilen eines eigenen Angebots in dieser Reihenfolge. Fehlt sie, entsteht alles aus dem Angebot der Gegenseite.
  plan?: MediaPlanEntry[]
  camera: boolean
  muted: boolean
  // Im Anruf gewählte Geräte (IDs)
  devices: MediaDevicesChoice
  // Geräte aus den Einstellungen, dort als Name gespeichert
  preferred?: MediaDevicesChoice
  // Rauschunterdrückung des Mikrofons, fehlt sie: an
  noiseSuppression?: boolean
  volume: number
  soundMuted: boolean
}

// Rolle einer m-Zeile nach der Umwandlung aus sdp-ngc (ngcToLocal)
export type MidInfo = NgcMediaInfo

export interface LocalDescription {
  sdp: string
  // Rolle je a=mid, für localToNgc
  labels: Record<string, string>
}

export interface StreamLabel {
  label: string
  kind: 'camera' | 'screen'
  external?: boolean
  speaking?: boolean
}

export type MediaCommand =
  | { op: 'setup'; setup: MediaSetup }
  | { op: 'offer'; meeting: boolean }
  | { op: 'applyAnswer'; sdp: string; provisional: boolean }
  // staged: auf der zweiten Verbindung aus stage beantworten
  | { op: 'answer'; sdp: string; media: MidInfo[]; meeting: boolean; staged?: boolean }
  // Zweite Verbindung neben der bisherigen aufbauen; commit macht sie zur Anrufverbindung, discard verwirft sie
  | { op: 'stage'; setup: MediaSetup }
  | { op: 'commit' }
  | { op: 'discard' }
  | { op: 'rollback' }
  | { op: 'mute'; muted: boolean }
  | { op: 'camera'; on: boolean }
  | { op: 'share'; on: boolean }
  | { op: 'sound'; volume: number; muted: boolean }
  | { op: 'devices' }
  | { op: 'device'; kind: 'camera' | 'mic' | 'speaker' | 'noise'; id: string }
  | { op: 'labels'; labels: Record<string, StreamLabel> }
  | { op: 'requestVideo'; subs: VideoSubscription[] }
  | { op: 'sourceId'; id: number }
  // Vorgabe des Medienservers für das eigene Video (controlVideoStreaming)
  | { op: 'videoControl'; target: 'camera' | 'share'; limits: SendLimits }
  | { op: 'ringback'; on: boolean }
  // Mitschrift: Mikrofon und Ton der Gegenseite aufnehmen und als NotesAudio schicken
  | { op: 'notes'; on: boolean }
  | { op: 'close' }

export type MediaCommandResult = {
  setup: void
  offer: LocalDescription
  applyAnswer: void
  answer: LocalDescription
  stage: void
  commit: void
  discard: void
  rollback: void
  mute: void
  camera: { changed: boolean; on: boolean }
  share: { changed: boolean; on: boolean }
  sound: void
  devices: CallDevices
  device: { changed: boolean }
  labels: void
  requestVideo: void
  sourceId: void
  videoControl: void
  ringback: void
  notes: void
  close: void
}

export interface TrackInfo {
  mid: string
  kind: 'audio' | 'video'
  label?: string
  // Kommen gerade Daten auf dieser m-Zeile an?
  receiving: boolean
}

export type MediaEvent =
  | { ev: 'connection'; state: string }
  | { ev: 'stagedConnection'; state: string }
  | { ev: 'tracks'; tracks: TrackInfo[] }
  | { ev: 'levels'; remote: number; self: number }
  // staged: von der zweiten Verbindung, solange der Dienst den Anruf umzieht
  | { ev: 'dominantSpeakers'; history: number[]; staged?: boolean }
  // Die Mitschrift nimmt ab jetzt diese Verbindung auf (nach commit), mit ihren zuletzt gemeldeten Sprechern
  | { ev: 'notesSpeakers'; history: number[] }
  // Zeilen und Ereignisse eines Transkriptions-Bots vom Datenkanal
  | { ev: 'botData'; data: BotData }
  | { ev: 'shareEnded' }
  | { ev: 'log'; text: string }

export type MediaHostMessage =
  | { type: 'ready' }
  | { type: 'result'; id: number; ok: true; value?: unknown }
  | { type: 'result'; id: number; ok: false; error: string }
  | { type: 'event'; event: MediaEvent }
  | { type: 'bridge'; msg: BridgeMessage }
  | { type: 'streams'; streams: MediaStreamInfo[] }
  // Mitschrift: ein Stück Ton, beide Spuren gleich lang (16 kHz, 16 Bit, mono), at: Zeit am Ende des Stücks
  | { type: 'notes'; me: Int16Array; others: Int16Array; at: number }

// Stream-IDs der Brücke: entfernte Videos je m-Zeile, eigene Kamera, eigene Freigabe
export const SELF_STREAM = 'self'
export const SELF_SCREEN_STREAM = 'self-screen'
export function remoteStreamId(mid: string): string {
  return `m${mid}`
}
