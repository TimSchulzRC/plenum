// Übersetzungen für Haupt- und Oberflächenprozess.
//
// Der Quelltext ist Deutsch: t('Neue Nachricht') zeigt auf Deutsch genau diesen Text und
// auf Englisch den Eintrag aus en/. Der Typ Msg kennt nur Texte mit englischer Übersetzung,
// fehlt eine, scheitert `pnpm run typecheck`. Platzhalter stehen in geschweiften Klammern:
// t('Über {app}', { app: 'Plenum' }). Gleicher deutscher Text mit verschiedener Bedeutung
// bekommt einen Kontext nach ##, der auf Deutsch wegfällt: t('Neu##Ordner').
//
// Texte nie beim Laden eines Moduls übersetzen, sondern erst beim Anzeigen. Die Sprache
// steht beim Laden noch nicht fest und kann sich zur Laufzeit ändern. Für Listen auf
// Modulebene msg('…') nehmen und beim Anzeigen t() aufrufen.
import { en } from './en/index'

export type Locale = 'de' | 'en'
// 'system' folgt der Sprache des Betriebssystems
export type LanguageSetting = 'system' | Locale

// Name jeder Sprache in ihr selbst, so findet man die eigene auch in einer fremden Oberfläche
export const LOCALES: readonly { id: Locale; name: string }[] = [
  { id: 'de', name: 'Deutsch' },
  { id: 'en', name: 'English' }
]

// Spricht das System keine der Sprachen, läuft die App auf Englisch
export const FALLBACK_LOCALE: Locale = 'en'

export type Msg = keyof typeof en
type Vars = Record<string, string | number>

const DICTIONARIES: Record<Exclude<Locale, 'de'>, Record<Msg, string>> = { en }

// Vor setLocale gilt der Quelltext. Haupt- und Oberflächenprozess setzen die Sprache beim Start.
let current: Locale = 'de'

export function isLocale(v: unknown): v is Locale {
  return LOCALES.some((l) => l.id === v)
}

// Wählt die Sprache aus der Einstellung und den bevorzugten Sprachen des Systems (BCP 47, z. B. "de-CH").
export function resolveLocale(setting: LanguageSetting | undefined, preferred: readonly string[]): Locale {
  if (setting && setting !== 'system' && isLocale(setting)) return setting
  for (const tag of preferred) {
    const base = tag.toLowerCase().split(/[-_]/)[0]
    if (isLocale(base)) return base
  }
  return FALLBACK_LOCALE
}

export function setLocale(locale: Locale): void {
  current = locale
}

export function getLocale(): Locale {
  return current
}

// Uhrzeiten mit 24 oder 12 Stunden. 'auto' folgt der Sprache: Deutsch 24, Englisch 12 Stunden.
export type TimeFormat = 'auto' | '24h' | '12h'

let timeFormat: TimeFormat = 'auto'

export function isTimeFormat(v: unknown): v is TimeFormat {
  return v === 'auto' || v === '24h' || v === '12h'
}

export function setTimeFormat(format: TimeFormat | undefined): void {
  timeFormat = isTimeFormat(format) ? format : 'auto'
}

export function getTimeFormat(): TimeFormat {
  return timeFormat
}

// true, wenn Uhrzeiten mit AM/PM erscheinen
export function uses12Hours(locale: Locale = current): boolean {
  return timeFormat === 'auto' ? locale === 'en' : timeFormat === '12h'
}

// Sprachkennung für Intl und toLocale…String
export function intlLocale(locale: Locale = current): string {
  return locale === 'de' ? 'de-DE' : 'en-US'
}

function fill(text: string, vars?: Vars): string {
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all))
}

export function t(key: Msg, vars?: Vars): string {
  const text = current === 'de' ? key.replace(/##.*$/s, '') : (DICTIONARIES[current][key] ?? key.replace(/##.*$/s, ''))
  return fill(text, vars)
}

// Einzahl oder Mehrzahl nach n. {n} im Text wird durch n ersetzt.
export function tn(n: number, one: Msg, other: Msg, vars?: Vars): string {
  const form = new Intl.PluralRules(intlLocale()).select(n)
  return t(form === 'one' ? one : other, { n, ...vars })
}

// Markiert einen Text zum Übersetzen, ohne ihn schon zu übersetzen (für Listen auf Modulebene)
export function msg<K extends Msg>(key: K): K {
  return key
}

// Vergleich für Namen in Listen, passend zur Sprache
export function compareText(a: string, b: string): number {
  return a.localeCompare(b, intlLocale())
}
