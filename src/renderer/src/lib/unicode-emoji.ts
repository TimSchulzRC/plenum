// Alle Unicode-Emojis für den Emoji-Knopf im Eingabefeld (scripts/unicode-emoji.mjs).
// Die Datei ist rund 300 KB groß, darum lädt sie erst, wenn jemand die Auswahl öffnet.

export interface PickerEmoji {
  // Schlüssel für „Zuletzt verwendet“. Im Teams-Katalog die Reaktions-ID, hier das Emoji selbst.
  id: string
  emoji: string
  name: string
  nameEn: string
  // Suchwörter in Kleinbuchstaben, deutsch und englisch, mit Leerzeichen getrennt
  search: string
  // Varianten mit Hautton 1–5 (hell bis dunkel)
  tones?: string[]
}

export interface EmojiCategory {
  title: string
  titleEn: string
  items: PickerEmoji[]
}

type Row = [emoji: string, name: string, search: string, version: number, nameEn?: string | 0, tones?: string[], toneVersion?: number]

export interface UnicodeEmojiData {
  categories: { title: string; titleEn: string; items: Row[] }[]
}

// Macht aus den kompakten Zeilen Kategorien. supported sagt je Emoji, ob das System es zeichnen
// kann. Was es nicht kann, fehlt, statt als leeres Kästchen oder in Einzelteilen zu erscheinen.
// Hauttöne prüft es eigens, sie sind manchmal neuer als das Emoji (👯 seit 0.6, 👯🏽 seit 17).
export function parseUnicodeEmoji(data: UnicodeEmojiData, supported: (emoji: string, version: number) => boolean = () => true): EmojiCategory[] {
  return data.categories
    .map((c) => ({
      title: c.title,
      titleEn: c.titleEn,
      items: c.items
        .filter(([emoji, , , v]) => supported(emoji, v))
        .map(([emoji, name, search, v, nameEn, tones, toneV]) => ({
          id: emoji,
          emoji,
          name,
          nameEn: nameEn || name,
          search,
          ...(tones && supported(tones[0], toneV ?? v) ? { tones } : {})
        }))
    }))
    .filter((c) => c.items.length)
}

// Emoji mit Hautton 0 (ohne) bis 5
export function withSkinTone(e: PickerEmoji, tone: number): string {
  return (tone >= 1 && tone <= 5 && e.tones?.[tone - 1]) || e.emoji
}

// Bis Emoji 13 zeichnen das alle Systeme, auf denen Plenum läuft (ab macOS 12, Linux mit Noto
// Color Emoji). Neuere prüft drawsAsOneEmoji.
const SAFE_VERSION = 13

let probe: { ctx: CanvasRenderingContext2D; one: number } | null | undefined

// Zeichnet das Emoji zweimal auf ein Canvas, in Rot und in Blau. Ein Farb-Emoji bringt seine
// eigenen Farben mit und sieht beide Male gleich aus, auch ein graues wie 🩶. Das Ersatzkästchen
// einer Schrift ohne das Zeichen nimmt die Füllfarbe an. Eine unbekannte Folge (ZWJ, Hautton)
// zerfällt in ihre Teile: gleich bunt, aber zusammen viel breiter als ein Emoji.
function drawsAsOneEmoji(s: string): boolean {
  if (probe === undefined) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 24
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (ctx) {
      ctx.textBaseline = 'top'
      ctx.font = '20px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'
    }
    probe = ctx && { ctx, one: ctx.measureText('\u{1F600}').width }
  }
  if (!probe) return true
  const { ctx, one } = probe
  if (ctx.measureText(s).width > one * 1.5) return false
  const draw = (color: string) => {
    ctx.clearRect(0, 0, 24, 24)
    ctx.fillStyle = color
    ctx.fillText(s, 0, 0)
    return ctx.getImageData(0, 0, 24, 24).data
  }
  const red = draw('#f00')
  const blue = draw('#00f')
  let ink = false
  for (let i = 0; i < red.length; i++) {
    if (red[i] !== blue[i]) return false
    if (i % 4 === 3 && red[i] > 0) ink = true
  }
  return ink
}

let loading: Promise<EmojiCategory[]> | null = null

export function loadUnicodeEmoji(): Promise<EmojiCategory[]> {
  loading ??= import('./unicode-emoji.json').then((m) =>
    parseUnicodeEmoji(m.default as unknown as UnicodeEmojiData, (emoji, v) => v <= SAFE_VERSION || drawsAsOneEmoji(emoji))
  )
  return loading
}
