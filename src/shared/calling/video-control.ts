// Vorgaben des Medienservers für das eigene Video (Rückruf controlVideoStreaming), wie Teams' Browser-Client sie
// befolgt (StreamConfigurationHandler.handleSignalingMessage). Der Server schickt sie, wenn sich ändert, wer das
// eigene Bild in welcher Größe sehen will, etwa wenn jemand das Bild neu abonniert. Teams erzeugt darauf ein
// Schlüsselbild und begrenzt Auflösung, Bildrate und Bitrate. Ohne Schlüsselbild kann ein neuer Zuschauer nichts
// dekodieren und sieht nur den Ladekreis, bis zufällig ein Schlüsselbild kommt; der Encoder sendet von selbst keins.
//
// Körper des Rückrufs:
//   { controlVideoStreaming: { sequenceNumber, controlInfo: [{ sourceId, fmtParams | fmtParamsList }] } }
// fmtParams ist eine Zeichenkette wie "max-fs=920;max-mbps=27600;max-fps=1500;max-br=575;KeyFrame=1".

export interface SendLimits {
  // Größte Bildfläche in Makroblöcken (16 × 16)
  maxFs?: number
  // Bilder pro Sekunde
  maxFps?: number
  // Bit pro Sekunde
  maxBitrate?: number
  // Ein neues Schlüsselbild ist nötig
  keyFrame: boolean
}

export interface VideoControl extends SendLimits {
  // MSI des eigenen Stroms, für den die Vorgabe gilt (Kamera oder Freigabe)
  sourceId?: number
  sequence?: number
}

// Teams' Sendestufen (RES_TABLE.SEND_234P) als Höhe und Fläche in Makroblöcken
const SEND_LADDER = [
  { height: 180, fs: 240 },
  { height: 234, fs: 390 },
  { height: 360, fs: 920 },
  { height: 540, fs: 2040 },
  { height: 720, fs: 3600 },
  { height: 1080, fs: 8160 }
]

function params(s: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of s.split(';')) {
    const at = part.indexOf('=')
    if (at > 0) out.set(part.slice(0, at).trim(), part.slice(at + 1).trim())
  }
  return out
}

function num(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

// Eine Vorgabe aus dem Rückruf. Bei mehreren fmtParams (Simulcast) gilt die größte Stufe, denn Plenum sendet eine.
// Fehlt KeyFrame, erzeugt Teams trotzdem ein Schlüsselbild (webrtcAllowRestoreKeyframe).
export function parseVideoControl(body: unknown): VideoControl | null {
  const cvs = obj(obj(body)?.controlVideoStreaming)
  if (!cvs) return null
  const infos = Array.isArray(cvs.controlInfo) ? cvs.controlInfo : [cvs.controlInfo]
  const info = obj(infos[0])
  if (!info) return null
  const raw = Array.isArray(info.fmtParamsList) ? info.fmtParamsList : [info.fmtParams]
  const list = raw.filter((p): p is string => typeof p === 'string').map(params)
  let best: Map<string, string> | undefined
  for (const p of list) if (!best || (num(p.get('max-fs')) ?? 0) > (num(best.get('max-fs')) ?? 0)) best = p
  const keyFlags = list.map((p) => p.get('KeyFrame')).filter((k) => k !== undefined)
  const maxFps = num(best?.get('max-fps'))
  const maxBr = num(best?.get('max-br'))
  const sequence = list.map((p) => num(p.get('sequence-number'))).find((n) => n !== undefined) ?? (typeof cvs.sequenceNumber === 'number' ? cvs.sequenceNumber : undefined)
  return {
    sourceId: typeof info.sourceId === 'number' ? info.sourceId : undefined,
    sequence,
    maxFs: num(best?.get('max-fs')),
    // max-fps in Hundertstel Bildern pro Sekunde
    maxFps: maxFps && maxFps > 0 ? maxFps / 100 : undefined,
    // max-br in kbit/s; Teams setzt 1,2-mal so viel als maxBitrate
    maxBitrate: maxBr && maxBr > 0 ? maxBr * 1200 : undefined,
    keyFrame: keyFlags.length ? keyFlags.some((k) => Number(k) !== 0) : true
  }
}

// Höhe der größten Stufe, die in maxFs passt, sonst die kleinste (getResolutionByFs)
export function sendHeight(maxFs: number): number {
  for (let i = SEND_LADDER.length - 1; i >= 0; i--) if (SEND_LADDER[i].fs <= maxFs) return SEND_LADDER[i].height
  return SEND_LADDER[0].height
}

// scaleResolutionDownBy für eine Quelle in width × height, nie kleiner als 1 (getScaleFactor)
export function scaleFor(maxFs: number, width: number | undefined, height: number | undefined): number {
  if (!width || !height) return 1
  return Math.max(1, Math.min(width, height) / sendHeight(maxFs))
}
