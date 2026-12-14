// Sprachen für Mitschriften auf dem Mac: zuerst die der automatischen Erkennung, dann alle anderen, die macOS
// mitschreiben kann (nach Namen sortiert). Für „Neu mitschreiben“ und das Menü im Anruf.
import { CALL_NOTE_LANGUAGES, languageName } from '@shared/call-notes'
import { getLocale } from '@shared/i18n'
import { api } from '../api'

export interface NoteLanguages {
  main: string[]
  more: string[]
}

let list: Promise<NoteLanguages> | undefined

export function loadNoteLanguages(): Promise<NoteLanguages> {
  list ??= api.callNotesStatus().then(
    (s) => {
      const main = s.candidates.length ? s.candidates : [...CALL_NOTE_LANGUAGES]
      const ui = getLocale()
      const more = s.languages.filter((l) => !main.includes(l)).sort((a, b) => languageName(a, ui, true).localeCompare(languageName(b, ui, true), ui))
      return { main, more }
    },
    () => {
      list = undefined
      return { main: [...CALL_NOTE_LANGUAGES], more: [] }
    }
  )
  return list
}
