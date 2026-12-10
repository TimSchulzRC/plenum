// Schnellerfassung: eine Zeile wird eine Aufgabe. Erkannt werden ein Datum (heute, morgen, Freitag,
// 24.12., auch mit „bis“ davor), die Priorität (! hoch, !! dringend), ein Projekt (#Name) und die
// zuständige Person (@Name). Was übrig bleibt, ist der Titel. Die Zuordnung von #/@ zu Einträgen macht
// der Aufrufer, hier wird nur gelesen.
import { parseDay } from './values'

export interface QuickToken {
  kind: 'due' | 'priority' | 'project' | 'person'
  // So stand es in der Zeile
  text: string
  value: string
}

export interface QuickParse {
  title: string
  due?: string
  priority?: 'urgent' | 'high' | 'low'
  project?: string
  person?: string
  tokens: QuickToken[]
}

// Nur ganze Wörter, die im Satz sonst kaum vorkommen. Kurzformen wie „Mo“ oder „Fr“ wären Namen.
const DATE_WORDS = /^(heute|today|morgen|tomorrow|übermorgen|uebermorgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}\.\d{1,2}\.(\d{2}|\d{4})?|\d{4}-\d{2}-\d{2})$/i
const DATE_PREFIX = /^(bis|am|by|on|due|fällig)$/i
const NEXT_WEEK = /^(nächste|naechste|next)$/i

export function parseQuick(line: string, now = Date.now()): QuickParse {
  const out: QuickParse = { title: '', tokens: [] }
  const words = line.trim().split(/\s+/).filter(Boolean)
  const keep: string[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    // #"Mehrere Wörter" und @"Vor Nachname"
    const quoted = w.match(/^([#@])"(.*)$/)
    if (quoted) {
      let text = quoted[2]
      let j = i
      while (!text.endsWith('"') && j + 1 < words.length) text += ` ${words[++j]}`
      if (text.endsWith('"')) {
        const value = text.slice(0, -1).trim()
        if (value && addRef(out, quoted[1] === '#' ? 'project' : 'person', words.slice(i, j + 1).join(' '), value)) {
          i = j
          continue
        }
      }
    }
    const ref = w.match(/^([#@])([^\s#@]{1,80})$/)
    if (ref && addRef(out, ref[1] === '#' ? 'project' : 'person', w, ref[2])) continue
    if (/^!{1,3}$/.test(w) && !out.priority) {
      out.priority = w.length === 1 ? 'high' : 'urgent'
      out.tokens.push({ kind: 'priority', text: w, value: out.priority })
      continue
    }
    if (/^!(niedrig|low)$/i.test(w) && !out.priority) {
      out.priority = 'low'
      out.tokens.push({ kind: 'priority', text: w, value: 'low' })
      continue
    }
    if (!out.due && NEXT_WEEK.test(w) && /^(woche|week)$/i.test(words[i + 1] ?? '')) {
      const due = parseDay(`${w} ${words[i + 1]}`, now)
      if (due) {
        const text = takePrefix(keep, `${w} ${words[i + 1]}`)
        out.due = due
        out.tokens.push({ kind: 'due', text, value: due })
        i++
        continue
      }
    }
    const bare = w.replace(/[,;]$/, '')
    if (!out.due && DATE_WORDS.test(bare)) {
      const due = parseDay(bare, now)
      if (due) {
        out.due = due
        out.tokens.push({ kind: 'due', text: takePrefix(keep, w), value: due })
        continue
      }
    }
    keep.push(w)
  }
  out.title = keep.join(' ').replace(/\s+([,.;:!?])/g, '$1').trim()
  return out
}

// „bis Freitag“: das Wort davor gehört zum Datum
function takePrefix(keep: string[], text: string): string {
  if (keep.length && DATE_PREFIX.test(keep[keep.length - 1])) return `${keep.pop()} ${text}`
  return text
}

// Nur das erste #Projekt und die erste @Person zählen, weitere bleiben im Titel stehen
function addRef(out: QuickParse, kind: 'project' | 'person', text: string, value: string): boolean {
  if (out[kind]) return false
  out[kind] = value
  out.tokens.push({ kind, text, value })
  return true
}
