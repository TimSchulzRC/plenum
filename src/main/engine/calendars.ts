// Kalenderliste eines Microsoft-Kontos aus Graph (camelCase) oder Outlook REST (PascalCase)
import type { CalendarInfo } from '@shared/types'

// Farben aus Outlook (calendarColor). Die Namen heißen „light…“, als Balken im Kalender wären die hellen
// Töne aber kaum zu sehen. Deshalb kräftigere Töne aus der Fluent-Palette, lesbar hell und dunkel.
const COLORS: Record<string, string> = {
  lightblue: '#0078d4',
  lightgreen: '#498205',
  lightorange: '#ca5010',
  lightgray: '#7a7574',
  lightyellow: '#c19c00',
  lightteal: '#038387',
  lightpink: '#c239b3',
  lightbrown: '#8e562e',
  lightred: '#d13438'
}

// Neues Outlook speichert die gewählte Farbe als hexColor, ältere Kalender nur als Name
export function calendarColor(hex: unknown, name: unknown): string | undefined {
  if (typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex.trim())) return hex.trim().toLowerCase()
  return typeof name === 'string' ? COLORS[name.toLowerCase()] : undefined
}

export function mapCalendars(list: any[], opts: { defaultId?: string; upn?: string; defaultName?: string }): CalendarInfo[] {
  const me = opts.upn?.toLowerCase()
  const out = list
    .filter((c) => c && (c.id ?? c.Id))
    .map((c): CalendarInfo => {
      const id: string = c.id ?? c.Id
      const isDefault = !!(c.isDefaultCalendar ?? c.IsDefaultCalendar) || id === opts.defaultId
      const owner = c.owner ?? c.Owner
      const ownerAddress: string = (owner?.address ?? owner?.Address ?? '').toLowerCase()
      // Geteilt von jemand anderem: darf nicht weiter geteilt werden und gehört einer anderen Adresse
      const foreign = (c.canShare ?? c.CanShare) === false && !!ownerAddress && ownerAddress !== me
      // Feiertage und geteilte Kalender ohne Schreibrecht; ohne Angabe gilt der Kalender als beschreibbar
      const readOnly = (c.canEdit ?? c.CanEdit) === false
      return {
        id: isDefault ? 'default' : id,
        name: c.name ?? c.Name ?? '',
        color: calendarColor(c.hexColor ?? c.HexColor, c.color ?? c.Color),
        isDefault: isDefault || undefined,
        owner: foreign ? owner?.name || owner?.Name || ownerAddress : undefined,
        ...(readOnly ? { readOnly } : {})
      }
    })
  // Ohne erkannten Hauptkalender steht er trotzdem in der Liste, geladen wird er über Teams
  if (!out.some((c) => c.isDefault)) out.unshift({ id: 'default', name: opts.defaultName ?? '', isDefault: true })
  // Hauptkalender zuerst, dann eigene, dann geteilte, sonst in der Reihenfolge des Dienstes
  const rank = (c: CalendarInfo) => (c.isDefault ? 0 : c.owner ? 2 : 1)
  return out.sort((a, b) => rank(a) - rank(b))
}
