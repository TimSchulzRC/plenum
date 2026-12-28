// Systemfarben von iOS (folgen hellem und dunklem Modus und der Einstellung für mehr Kontrast) und der
// gelbe Akzent von Plenum (amber in src/renderer/src/lib/accent.ts).
import { DynamicColorIOS, PlatformColor, type ColorValue } from 'react-native'

const dyn = (light: string, dark: string) => DynamicColorIOS({ light, dark })

export const C = {
  label: PlatformColor('label'),
  secondary: PlatformColor('secondaryLabel'),
  tertiary: PlatformColor('tertiaryLabel'),
  quaternary: PlatformColor('quaternaryLabel'),
  placeholder: PlatformColor('placeholderText'),
  separator: PlatformColor('separator'),
  grouped: PlatformColor('systemGroupedBackground'),
  card: PlatformColor('secondarySystemGroupedBackground'),
  plain: PlatformColor('systemBackground'),
  plainSecondary: PlatformColor('secondarySystemBackground'),
  fill: PlatformColor('tertiarySystemFill'),
  fillSecondary: PlatformColor('secondarySystemFill'),
  pressed: PlatformColor('systemGray5'),
  red: PlatformColor('systemRed'),
  green: PlatformColor('systemGreen'),
  orange: PlatformColor('systemOrange'),
  blue: PlatformColor('systemBlue'),
  gray: PlatformColor('systemGray'),
  // Knöpfe, Tabs, Links und Ungelesen-Punkte
  accent: dyn('#a86f00', '#f0b040'),
  // Gefüllte Flächen (eigene Blasen, Heute) mit Schrift onAccent
  accentFill: dyn('#eba937', '#f0b040'),
  onAccent: dyn('#1f1f1f', '#141414'),
  // Blasen der anderen
  bubble: dyn('#e9e9eb', '#262628')
} satisfies Record<string, ColorValue>

export const ACCENT_HEX = { light: '#a86f00', dark: '#f0b040' }

export const GUTTER = 16
export const RADIUS = 26
