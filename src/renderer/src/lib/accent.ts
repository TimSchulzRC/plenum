// Akzentfarbe des neuen Designs (Einstellung orbisAccent). Die Farben der Auswahl stammen aus der Palette
// von Orbis, je mit einem Ton für hell und dunkel. Gelb ist der Akzent von Orbis und der Standard.
export const ACCENT_PALETTE = {
  amber: { light: '#be780a', dark: '#f0b040' },
  red: { light: '#d1453b', dark: '#f06b60' },
  pink: { light: '#c84078', dark: '#f082af' },
  violet: { light: '#8b4fd8', dark: '#b58cf0' },
  indigo: { light: '#4f55d8', dark: '#9399ff' },
  blue: { light: '#2f6ae0', dark: '#6e96ff' },
  teal: { light: '#0d828c', dark: '#46c8d2' },
  green: { light: '#23905f', dark: '#50c88c' }
} as const

export type AccentName = keyof typeof ACCENT_PALETTE
export const DEFAULT_ACCENT: AccentName = 'amber'

const HEX = /^#[0-9a-f]{6}$/i

// Gespeichert ist ein Name aus der Palette oder eine eigene Farbe als #rrggbb. Alles andere gilt als Standard.
export function accentChoice(value: string | undefined): AccentName | `#${string}` {
  if (value && value in ACCENT_PALETTE) return value as AccentName
  if (value && HEX.test(value)) return value.toLowerCase() as `#${string}`
  return DEFAULT_ACCENT
}

type Rgb = [number, number, number]

function rgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function hex([r, g, b]: Rgb): string {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(rgb(a)), luminance(rgb(b))].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

function mix(c: Rgb, to: Rgb, t: number): Rgb {
  return c.map((v, i) => v + (to[i] - v) * t) as Rgb
}

// Hintergründe, auf denen Akzent als Schrift steht: hell die dunkelste Fläche (Auswahl im Raster),
// dunkel die hellste (ausgewählte Zeile).
const TEXT_BG = { light: '#ebe8e1', dark: '#282828' }

export interface AccentTones {
  // Der Ton selbst: Symbole, Punkte, Häkchen und Schalter
  accent: string
  // Für Schrift: so weit abgedunkelt (hell) oder aufgehellt (dunkel), dass er 4.5:1 erreicht
  text: string
  // Häkchen und Schalterknopf auf dem Akzent: Schwarz oder Weiß, was besser lesbar ist
  on: string
}

export function accentTones(value: string | undefined, dark: boolean): AccentTones {
  const choice = accentChoice(value)
  const accent: string = choice.startsWith('#') ? choice : ACCENT_PALETTE[choice as AccentName][dark ? 'dark' : 'light']
  const bg = TEXT_BG[dark ? 'dark' : 'light']
  const toward: Rgb = dark ? [255, 255, 255] : [0, 0, 0]
  let text = accent
  for (let t = 0.05; contrast(text, bg) < 4.5 && t <= 1; t += 0.05) text = hex(mix(rgb(accent), toward, t))
  const on = contrast(accent, '#ffffff') >= contrast(accent, '#121212') ? '#ffffff' : '#121212'
  return { accent, text, on }
}
