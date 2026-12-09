// Akzentfarben des neuen Designs (Einstellung orbisAccent), wie die festen Themes in T3 Code: wenige
// Farben, je Modus von Hand abgestimmt statt aus einer beliebigen Farbe berechnet. Gelb ist der Akzent
// von Orbis und der Standard. test/accent.test.ts prüft die Kontraste unten.
export interface AccentTones {
  // Gefüllte Flächen: Knöpfe, Heute, Häkchen, Schalter
  fill: string
  // Schrift und Häkchen auf fill, mindestens 4.5:1
  on: string
  // Akzent als Schrift (Links, Tabs, Ungelesen), mindestens 4.5:1 auf jeder Fläche und auf der Hinterlegung
  text: string
  // Symbole und Punkte ohne Schrift (Seitenleiste, Ungelesen-Punkt, Radioknopf), mindestens 3:1
  mark: string
}

export const ACCENTS = {
  amber: {
    light: { fill: '#eba937', on: '#1f1f1f', text: '#875800', mark: '#a86f00' },
    dark: { fill: '#f0b040', on: '#141414', text: '#f0b040', mark: '#f0b040' }
  },
  orange: {
    light: { fill: '#f07a3a', on: '#1f1f1f', text: '#a3400c', mark: '#c4561a' },
    dark: { fill: '#f5894a', on: '#141414', text: '#f79a62', mark: '#f5894a' }
  },
  rose: {
    light: { fill: '#c8365f', on: '#ffffff', text: '#a1294c', mark: '#c8365f' },
    dark: { fill: '#f27a9b', on: '#141414', text: '#f590ab', mark: '#f27a9b' }
  },
  violet: {
    light: { fill: '#7a45d1', on: '#ffffff', text: '#6d3cc0', mark: '#7a45d1' },
    dark: { fill: '#b593f5', on: '#141414', text: '#c1a5f7', mark: '#b593f5' }
  },
  blue: {
    light: { fill: '#2f62d8', on: '#ffffff', text: '#2453bc', mark: '#2f62d8' },
    dark: { fill: '#7ea2ff', on: '#141414', text: '#8fb0ff', mark: '#7ea2ff' }
  },
  teal: {
    light: { fill: '#0f7b80', on: '#ffffff', text: '#0b6468', mark: '#0f7b80' },
    dark: { fill: '#4cc4c4', on: '#141414', text: '#5fd0cf', mark: '#4cc4c4' }
  },
  green: {
    light: { fill: '#1d7a52', on: '#ffffff', text: '#186543', mark: '#1d7a52' },
    dark: { fill: '#5cc896', on: '#141414', text: '#6dd3a3', mark: '#5cc896' }
  },
  graphite: {
    light: { fill: '#3d3d3d', on: '#ffffff', text: '#3d3d3d', mark: '#575757' },
    dark: { fill: '#d4d4d4', on: '#141414', text: '#d4d4d4', mark: '#b8b8b8' }
  }
} as const satisfies Record<string, { light: AccentTones; dark: AccentTones }>

export type AccentName = keyof typeof ACCENTS
export const DEFAULT_ACCENT: AccentName = 'amber'

// Gespeichert ist ein Name aus ACCENTS. Alles andere gilt als Standard.
export function accentChoice(value: string | undefined): AccentName {
  return value && Object.hasOwn(ACCENTS, value) ? (value as AccentName) : DEFAULT_ACCENT
}

export function accentTones(value: string | undefined, dark: boolean): AccentTones {
  return ACCENTS[accentChoice(value)][dark ? 'dark' : 'light']
}
