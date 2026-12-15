// Was das Anruffenster zeigt. Ohne React, damit es sich testen lässt.
import type { CallParticipant, CallState } from '@shared/types'
import { t } from '@shared/i18n'
import type { BridgeStream } from './bridge'

// Das Medienfenster benennt die eigene Bildschirmfreigabe so (siehe media/host.ts).
export const OWN_SCREEN_LABEL = 'Deine Bildschirmfreigabe'

// Eigene und unbekannte Streams benennt das Medienfenster auf Deutsch, Freigaben bekommen " (Bildschirm)".
// Diese Namen bleiben Kennungen für die Logik und werden erst beim Anzeigen übersetzt.
export function tileLabel(label: string): string {
  if (label === OWN_SCREEN_LABEL) return t('Deine Bildschirmfreigabe')
  if (label === 'Du') return t('Du')
  if (label === 'Teilnehmer') return t('Teilnehmer##Stream')
  const screen = label.match(/^(.+) \(Bildschirm\)$/)
  if (screen) return t('{name} (Bildschirm)', { name: screen[1] })
  return label
}

export interface TileModel {
  key: string
  stream?: BridgeStream
  participant?: CallParticipant
  label: string
  kind: 'camera' | 'screen' | 'self'
  speaking: boolean
}

function participantFor(label: string, participants: CallParticipant[]): CallParticipant | undefined {
  const l = label.toLowerCase()
  return participants.find((p) => p.name.toLowerCase() === l) ?? participants.find((p) => l.startsWith(p.name.toLowerCase()))
}

// Person hinter einem Kamera-Stream: über die Stream-ID, die der Hauptprozess zuordnet, sonst über den Namen
function participantOfStream(stream: BridgeStream, participants: CallParticipant[]): CallParticipant | undefined {
  const others = participants.filter((p) => !p.isMe)
  return others.find((p) => p.streamId === stream.streamId) ?? participantFor(stream.label, others)
}

// Rahmen „spricht gerade“ für die Kachel eines Streams, aus der Teilnehmerliste, die der Hauptprozess live hält.
// Das speaking am Stream heißt in Besprechungen „zuletzt dominant“ (für die Sprecheransicht) und taugt dafür nicht.
export function streamSpeaking(stream: BridgeStream, participants: CallParticipant[]): boolean {
  if (stream.kind === 'screen') return false
  if (stream.kind === 'self') return !!participants.find((p) => p.isMe)?.speaking
  return !!participantOfStream(stream, participants)?.speaking
}

// Kacheln mit Avatar für Teilnehmer ohne Video, bis die Galerie so viele Kacheln hat
const MAX_TILES = 16
const STRIP_TILES = 8

function sharerFirst(a: CallParticipant | undefined, b: CallParticipant | undefined): number {
  return Number(!!b?.sharing) - Number(!!a?.sharing)
}

export interface StageModel {
  self?: BridgeStream
  tiles: TileModel[]
  main?: BridgeStream
  strip: TileModel[]
}

export function stageModel(state: CallState, streams: BridgeStream[], view: 'gallery' | 'speaker', pinned: string | null): StageModel {
  const self = streams.find((s) => s.kind === 'self')
  const remoteScreens = streams.filter((s) => s.kind === 'screen' && s.label !== OWN_SCREEN_LABEL)
  const cameras = streams.filter((s) => s.kind === 'camera')

  const tiles: TileModel[] = cameras.map((s) => ({
    key: s.streamId,
    stream: s,
    label: s.label,
    kind: 'camera',
    participant: participantOfStream(s, state.participants),
    speaking: streamSpeaking(s, state.participants)
  }))
  // Alle ohne eigene Videokachel bekommen eine Avatar-Kachel. Wer laut Teams Video hat, wird nur
  // ausgelassen, solange es Videos gibt, die keinem Namen zugeordnet sind (sonst doppelt).
  const matched = new Set(tiles.map((t) => t.participant?.id).filter(Boolean))
  const unnamedVideo = tiles.some((t) => !t.participant)
  // Wer teilt, kommt zuerst: neben der Freigabe ist im Streifen nur für wenige Kacheln Platz, und die Person soll
  // dort mit Sprechanzeige zu sehen sein wie alle anderen
  const placeholders = state.participants.filter((p) => !p.isMe && !matched.has(p.id) && !(p.hasVideo && unnamedVideo)).sort(sharerFirst)
  for (const p of placeholders.slice(0, Math.max(0, MAX_TILES - tiles.length))) tiles.push({ key: `p:${p.id}`, participant: p, label: p.name, kind: 'camera', speaking: !!p.speaking })

  const pinnedStream = pinned ? streams.find((s) => s.streamId === pinned) : undefined
  const speaking = cameras.find((c) => c.speaking) ?? cameras[0]
  const main: BridgeStream | undefined = pinnedStream ?? remoteScreens[0] ?? (view === 'speaker' ? speaking : undefined)
  const strip = main
    ? tiles
        .filter((t) => t.stream?.streamId !== main.streamId)
        .sort((a, b) => sharerFirst(a.participant, b.participant))
        .slice(0, STRIP_TILES)
    : []
  return { self, tiles, main, strip }
}

export function compactMain(streams: BridgeStream[]): BridgeStream | undefined {
  return (
    streams.find((s) => s.kind === 'screen' && s.label !== OWN_SCREEN_LABEL) ??
    streams.find((s) => s.kind === 'camera' && s.speaking) ??
    streams.find((s) => s.kind === 'camera') ??
    streams.find((s) => s.kind === 'self')
  )
}

// Streams, die das Fenster gerade zeigt. Nur diese muss die Engine für die Brücke kodieren.
export function shownStreams(state: CallState | null, streams: BridgeStream[], view: 'gallery' | 'speaker', pinned: string | null, compact: boolean): string[] {
  const ids = new Set<string>()
  if (compact) {
    const m = compactMain(streams)
    if (m) ids.add(m.streamId)
    return [...ids]
  }
  const self = streams.find((s) => s.kind === 'self')
  if (!state) return []
  if (state.phase === 'prejoin') {
    if (self && state.cameraOn) ids.add(self.streamId)
    return [...ids]
  }
  if (state.phase !== 'in-call') return []
  const m = stageModel(state, streams, view, pinned)
  if (m.self && state.cameraOn) ids.add(m.self.streamId)
  if (m.main) {
    ids.add(m.main.streamId)
    for (const t of m.strip) if (t.stream) ids.add(t.stream.streamId)
  } else {
    for (const t of m.tiles) if (t.stream) ids.add(t.stream.streamId)
  }
  return [...ids]
}

