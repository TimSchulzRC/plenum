// Die App spricht die Sprache des iPhones, wenn Plenum sie kann (Deutsch oder Englisch), sonst Englisch.
// iOS startet eine App neu, wenn sich die Sprache ändert, deshalb einmal beim Laden.
import { getCalendars, getLocales } from 'expo-localization'
import { resolveLocale, setLocale, setTimeFormat } from '@shared/i18n'

const calendar = getCalendars()[0]

setLocale(resolveLocale('system', getLocales().map((l) => l.languageTag)))
// Die Einstellung „24-Stunden-Format“ des iPhones, nicht die Sprache
if (calendar?.uses24hourClock !== undefined && calendar.uses24hourClock !== null) setTimeFormat(calendar.uses24hourClock ? '24h' : '12h')

// Erster Wochentag wie bei Apple: 1 Sonntag, 2 Montag
export const firstWeekday = calendar?.firstWeekday ?? 2

export { t, tn, getLocale, intlLocale } from '@shared/i18n'
