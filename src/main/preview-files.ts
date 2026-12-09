// PDFs für die Dateivorschau. Die Oberfläche zeigt sie in Chromiums PDF-Anzeige unter
// tmimg://preview/<id>/<Name>.pdf: So steht der Dateiname in deren Leiste (bei einer Blob-Adresse
// stünde dort deren ID), und die Datei geht nicht per IPC an die Oberfläche.
import { randomUUID } from 'node:crypto'

// Nur die zuletzt geöffneten: Mehr als eine Vorschau ist nie offen, die vorige darf noch nachladen
const KEEP = 2
const held = new Map<string, Uint8Array>()

export function holdPreviewPdf(name: string, data: Uint8Array): string {
  const id = randomUUID()
  held.set(id, data)
  while (held.size > KEEP) held.delete(held.keys().next().value!)
  const file = name.replace(/\.[^.]*$/, '').replace(/[/\\?#%]/g, '_') || 'Vorschau'
  return `tmimg://preview/${id}/${encodeURIComponent(`${file}.pdf`)}`
}

export function previewPdf(id: string): Uint8Array | undefined {
  return held.get(id)
}
