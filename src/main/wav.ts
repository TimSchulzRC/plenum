import { closeSync, createWriteStream, openSync, readSync, statSync, writeFileSync, writeSync, type WriteStream } from 'node:fs'

// 16-Bit-PCM, mono, wie es die Mitschrift aufnimmt (src/renderer/src/media/notes-recorder.ts)
export const WAV_RATE = 16_000
const HEADER = 44

export function wavHeader(dataBytes: number, rate = WAV_RATE): Buffer {
  const h = Buffer.alloc(HEADER)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + dataBytes, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20) // PCM
  h.writeUInt16LE(1, 22) // mono
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(dataBytes, 40)
  return h
}

// Größen im Kopf nach der Dateigröße setzen. Auch für Dateien, deren Aufnahme abbrach (App beendet
// mitten im Anruf). Gibt die Zahl der Samples zurück.
export function finishWav(path: string): number {
  const data = Math.max(0, statSync(path).size - HEADER)
  const even = data - (data % 2)
  const fd = openSync(path, 'r+')
  try {
    writeSync(fd, wavHeader(even), 0, HEADER, 0)
  } finally {
    closeSync(fd)
  }
  return even / 2
}

// Endet die Datei direkt nach der Sprache, verliert SpeechAnalyzer das letzte Wort (macOS 27.2). Vor dem
// Mitschreiben hängt padWav() Stille an, wenn die Datei nicht schon mit so viel Stille endet. Das gilt
// auch für Dateien nach einem Absturz und bleibt bei einem zweiten Versuch gleich. Die Samples der
// Aufnahme (StoredPart.samples) zählen sie nicht mit.
export const WAV_TAIL_SAMPLES = WAV_RATE * 1.5

export function padWav(path: string): void {
  const bytes = WAV_TAIL_SAMPLES * 2
  const size = statSync(path).size
  const fd = openSync(path, 'r+')
  try {
    let silent = false
    if (size - HEADER >= bytes) {
      const tail = Buffer.alloc(bytes)
      readSync(fd, tail, 0, bytes, size - bytes)
      silent = tail.every((b) => b === 0)
    }
    if (!silent) writeSync(fd, Buffer.alloc(bytes), 0, bytes, size)
  } finally {
    closeSync(fd)
  }
  // Auch, wenn die Stille schon da war: Ein Abbruch nach dem Anhängen ließ sonst den alten Kopf stehen
  finishWav(path)
}

// Hängt PCM-Stücke an. Der Kopf bekommt seine Größen erst in close().
export class WavWriter {
  private readonly stream: WriteStream
  readonly path: string
  samples = 0

  constructor(path: string) {
    this.path = path
    writeFileSync(path, wavHeader(0))
    this.stream = createWriteStream(path, { flags: 'a' })
    this.stream.on('error', () => undefined)
  }

  write(pcm: Uint8Array): void {
    this.stream.write(pcm)
    this.samples += pcm.byteLength >> 1
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.stream.end(() => resolve()))
    finishWav(this.path)
  }
}
