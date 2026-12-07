// Nachrichten zwischen Hauptprozess und dem versteckten Medienfenster eines Anrufs (Route /media).
// Das Medienfenster hält die WebRTC-Verbindung zu Teams, Mikrofon, Kamera, Freigabe und den Ton. Die Anruf-
// und Pop-out-Fenster bekommen die Videos wie bisher über die Medienbrücke (BridgeMessage).
import type { BridgeMessage, CallDevices, MediaStreamInfo } from '../types'

export type MediaLabelName = 'main-audio' | 'main-video' | 'applicationsharing-video' | 'data' | string

export interface MediaPlanEntry {
  kind: 'audio' | 'video' | 'application'
  label: MediaLabelName
  direction: 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive'
}

export interface MediaDevicesChoice {
  mic?: string
  camera?: string
  speaker?: string
}

export interface MediaSetup {
  iceServers: { urls: string[]; username?: string; credential?: string }[]
  // m-Zeilen eines eigenen Angebots in dieser Reihenfolge. Fehlt sie, entsteht alles aus dem Angebot der Gegenseite.
  plan?: MediaPlanEntry[]
  // Besprechung oder Gruppenanruf (Regeln der SDP-Umwandlung, mungeLocal)
  meeting: boolean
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
export interface MidInfo {
  mid: string
  label: string
  kind: 'audio' | 'video' | 'application'
  direction: string
  sourceStreamId?: string
  // Abgelehnte m-Zeile (Port 0)
  disabled?: boolean
}

export interface LocalDescription {
  sdp: string
  // Rolle je a=mid, für localToNgc
  labels: Record<string, MediaLabelName>
}

export interface StreamLabel {
  label: string
  kind: 'camera' | 'screen'
  external?: boolean
  speaking?: boolean
}

export interface VideoRequest {
  sourceId: number
  streamMsid: number | string
  mid?: string
  subStreamIndex?: number
  width?: number
  height?: number
  fps?: number
  sharing?: boolean
}

export type MediaCommand =
  | { op: 'setup'; setup: MediaSetup }
  | { op: 'offer'; meeting: boolean }
  | { op: 'applyAnswer'; sdp: string; provisional: boolean; media: MidInfo[] }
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
  | { op: 'requestVideo'; subs: VideoRequest[] }
  | { op: 'sourceId'; id: number }
  | { op: 'ringback'; on: boolean }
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
  ringback: void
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
  | { ev: 'dominantSpeakers'; history: number[] }
  | { ev: 'sendLimits'; limits: unknown }
  | { ev: 'shareEnded' }
  | { ev: 'mcp'; state: string }
  | { ev: 'devicesChanged' }
  | { ev: 'log'; text: string }

export type MediaHostMessage =
  | { type: 'ready' }
  | { type: 'result'; id: number; ok: true; value?: unknown }
  | { type: 'result'; id: number; ok: false; error: string }
  | { type: 'event'; event: MediaEvent }
  | { type: 'bridge'; msg: BridgeMessage }
  | { type: 'streams'; streams: MediaStreamInfo[] }

// Stream-IDs der Brücke: entfernte Videos je m-Zeile, eigene Kamera, eigene Freigabe
export const SELF_STREAM = 'self'
export const SELF_SCREEN_STREAM = 'self-screen'
export function remoteStreamId(mid: string): string {
  return `m${mid}`
}
