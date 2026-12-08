// Eingeladene eines Termins und ihre Antworten. Ohne Electron- und React-Abhängigkeit, damit
// Hauptprozess, Oberfläche und Tests dieselben Regeln nutzen.
import type { AttendeeResponse, EventAttendee } from './types'

// Antworten heißen je nach Quelle anders: Graph "tentativelyAccepted", Outlook REST "TentativelyAccepted",
// Exchange "Tentative". "organizer", "notResponded" und Unbekanntes zählen als keine Antwort.
export function attendeeResponse(value: unknown): AttendeeResponse {
  const v = String(value ?? '').toLowerCase()
  if (v === 'accepted' || v === 'accept') return 'accepted'
  if (v === 'declined' || v === 'decline') return 'declined'
  if (v.startsWith('tentative')) return 'tentative'
  return 'none'
}

function attendeeType(value: unknown): EventAttendee['type'] {
  const v = String(value ?? '').toLowerCase()
  return v === 'optional' ? 'optional' : v === 'resource' ? 'resource' : 'required'
}

// Teilnehmerliste aus mt (attendees mit address, name), Graph (attendees mit emailAddress) oder
// Outlook REST (Attendees). Den Organisator zeigt der Kalender getrennt, er fehlt deshalb hier.
// mt führt ihn mit type "Organizer" in der Liste, Graph manchmal mit der Antwort "organizer".
export function mapAttendees(list: unknown, organizerEmail?: string): EventAttendee[] | undefined {
  if (!Array.isArray(list)) return undefined
  const organizer = organizerEmail?.toLowerCase()
  const out: EventAttendee[] = []
  for (const a of list as any[]) {
    if (!a || typeof a !== 'object') continue
    const addr = a.emailAddress ?? a.EmailAddress ?? a
    const email: string | undefined = addr.address || addr.Address || undefined
    const name: string | undefined = addr.name || addr.Name || undefined
    if (!email && !name) continue
    const status = a.status ?? a.Status ?? {}
    const raw = status.response ?? status.Response
    const type = a.type ?? a.Type
    if (String(raw ?? '').toLowerCase() === 'organizer' || String(type ?? '').toLowerCase() === 'organizer') continue
    if (organizer && email?.toLowerCase() === organizer) continue
    out.push({ name, email, type: attendeeType(type), response: attendeeResponse(raw) })
  }
  return out
}

interface AttendeeEvent {
  attendees?: EventAttendee[]
  organizerEmail?: string
  myResponse?: string
}

const ORDER: AttendeeResponse[] = ['accepted', 'tentative', 'declined', 'none']

// Teilnehmer eines Termins, der in mehreren Kalendern stehen kann. Die Antworten der anderen kennt
// verlässlich nur der Kalender des Organisators, also gilt dessen Kopie, wenn eins deiner Konten
// den Termin angelegt hat. Sonst die Kopie mit den meisten Antworten. Kopien ohne Eingeladene zählen
// nicht, etwa ein Blocker, den eins deiner Konten für sich selbst angelegt hat. Deine eigene Antwort
// steht in jeder Kopie (myResponse) und ersetzt den Eintrag in der Liste. Räume fehlen, sie stehen
// beim Ort. Sortiert: zugesagt, mit Vorbehalt, abgelehnt, keine Antwort, darin Pflicht vor optional.
// source ist die Kopie, aus der die Liste stammt, damit der Organisator dazu passt.
export function eventAttendees<S extends { accountId: string; event: AttendeeEvent }>(
  sources: S[],
  addressOf: (accountId: string) => string | undefined
): { attendees: EventAttendee[]; source: S } | undefined {
  const people = (s: S) => (s.event.attendees ?? []).filter((a) => a.type !== 'resource')
  const withList = sources.filter((s) => people(s).length)
  if (!withList.length) return undefined
  const answered = (s: S) => people(s).filter((a) => a.response !== 'none').length
  const own = withList.find((s) => {
    const me = addressOf(s.accountId)?.toLowerCase()
    return !!me && s.event.organizerEmail?.toLowerCase() === me
  })
  const source = own ?? [...withList].sort((a, b) => answered(b) - answered(a))[0]
  const mine = new Map<string, AttendeeResponse>()
  for (const s of sources) {
    const me = addressOf(s.accountId)?.toLowerCase()
    if (me && s.event.myResponse) mine.set(me, attendeeResponse(s.event.myResponse))
  }
  const attendees = people(source)
    .map((a) => {
      const r = a.email ? mine.get(a.email.toLowerCase()) : undefined
      return r && r !== 'none' ? { ...a, response: r } : a
    })
    .sort((a, b) => ORDER.indexOf(a.response) - ORDER.indexOf(b.response) || Number(a.type === 'optional') - Number(b.type === 'optional'))
  return { attendees, source }
}

// Deine eigene Antwort auf einen Termin, wie der Kalender sie zeigt. 'pending' heißt: Jemand anderes
// hat dich eingeladen, und du hast noch nicht geantwortet. Graph und Outlook schreiben dann
// "notResponded" oder "none", Exchange "NoResponseReceived", CalDAV NEEDS-ACTION. "none" heißt aber
// auch: ein Termin ohne Einladung in deinem eigenen Kalender. Deshalb zählt "none" nur als offen,
// wenn ein anderer den Termin organisiert. undefined: nichts anzuzeigen.
export type OwnResponse = 'organizer' | 'accepted' | 'tentative' | 'declined' | 'pending'

export function ownResponse(
  ev: { myResponse?: string; organizer?: string; organizerEmail?: string },
  me: { address?: string; name?: string }
): OwnResponse | undefined {
  const v = String(ev.myResponse ?? '').toLowerCase()
  if (!v) return undefined
  if (v === 'organizer') return 'organizer'
  const r = attendeeResponse(v)
  if (r !== 'none') return r
  const open = v === 'notresponded' || v === 'noresponsereceived' || v === 'needs-action'
  if (!open && v !== 'none') return undefined
  // Den eigenen Termin führt CalDAV manchmal mit dir als Eingeladenem ohne PARTSTAT
  const address = me.address?.toLowerCase()
  const organizedByMe = ev.organizerEmail ? !!address && ev.organizerEmail.toLowerCase() === address : !!me.name && ev.organizer === me.name
  if (organizedByMe) return 'organizer'
  return open || ev.organizerEmail || ev.organizer ? 'pending' : undefined
}

export function countResponses(list: EventAttendee[]): Record<AttendeeResponse, number> {
  const n: Record<AttendeeResponse, number> = { accepted: 0, tentative: 0, declined: 0, none: 0 }
  for (const a of list) n[a.response]++
  return n
}

// Betreff ohne die Vorsilbe, die Exchange bei Absagen und Änderungen davorsetzt („Abgesagt: Jahresgespräch“)
export function meetingSubject(subject: string): string {
  return subject.replace(/^\s*(abgesagt|canceled|cancelled|aktualisiert|updated)\s*:\s*/i, '').trim()
}
