// Die vier Typen, die Plenum mitbringt: Aufgabe, Projekt, Person, Firma. Ihre Kernfelder sind fest (core),
// die App verlässt sich darauf. Namen von Typen, Kernfeldern und mitgelieferten Optionen stehen nicht in den
// Daten, sondern kommen aus der Übersetzung, solange niemand sie umbenennt.
import { msg, t, type Msg } from '../i18n'
import { en } from '../i18n/en/index'
import type { FieldDef, OptionDef, StatusGroup, SystemRole, TypeDef } from './model'

export const TASK = 'task'
export const PROJECT = 'project'
export const PERSON = 'person'
export const COMPANY = 'company'

// Feld-IDs der Kernfelder. Gleich in allen Installationen, Werkzeuge und Oberfläche greifen darüber zu.
export const F = {
  status: 'status',
  due: 'due',
  priority: 'priority',
  assignee: 'assignee',
  project: 'project',
  waitingFor: 'waitingFor',
  source: 'source',
  period: 'period',
  owner: 'owner',
  customer: 'customer',
  companies: 'companies',
  people: 'people',
  tasks: 'tasks',
  progress: 'progress',
  emails: 'emails',
  company: 'company',
  position: 'position',
  phone: 'phone',
  microsoft: 'microsoft',
  lastContact: 'lastContact',
  projects: 'projects',
  involvedIn: 'involvedIn',
  relationship: 'relationship',
  website: 'website'
} as const

const opt = (id: string, group?: StatusGroup, tone?: OptionDef['tone']): OptionDef => ({ id, ...(group ? { group } : {}), ...(tone ? { tone } : {}) })

// Reihenfolge der Priorität: oben die dringendste. Sortieren nach Priorität folgt dieser Reihenfolge.
const PRIORITY: OptionDef[] = [opt('urgent', undefined, 'red'), opt('high', undefined, 'amber'), opt('normal', undefined, 'blue'), opt('low', undefined, 'gray')]

function systemFields(role: SystemRole): FieldDef[] {
  switch (role) {
    case 'task':
      return [
        { id: F.status, kind: 'status', core: true, options: [opt('open', 'todo', 'gray'), opt('doing', 'active', 'blue'), opt('done', 'done', 'green'), opt('dropped', 'done', 'gray')] },
        { id: F.due, kind: 'date', core: true },
        { id: F.priority, kind: 'select', core: true, options: PRIORITY.map((o) => ({ ...o })) },
        { id: F.assignee, kind: 'relation', core: true, target: PERSON },
        { id: F.project, kind: 'relation', core: true, target: PROJECT },
        { id: F.waitingFor, kind: 'relation', core: true, target: PERSON, multiple: true },
        { id: F.source, kind: 'source', core: true, multiple: true }
      ]
    case 'project':
      return [
        { id: F.status, kind: 'status', core: true, options: [opt('planned', 'todo', 'gray'), opt('active', 'active', 'blue'), opt('paused', 'todo', 'amber'), opt('done', 'done', 'green'), opt('dropped', 'done', 'gray')] },
        { id: F.period, kind: 'range', core: true },
        { id: F.owner, kind: 'relation', core: true, target: PERSON },
        // Für wen das Projekt ist, wer sonst mitarbeitet (Partner, Dienstleister des Kunden) und mit wem man spricht
        { id: F.customer, kind: 'relation', core: true, target: COMPANY },
        { id: F.companies, kind: 'relation', core: true, target: COMPANY, multiple: true },
        { id: F.people, kind: 'relation', core: true, target: PERSON, multiple: true },
        { id: F.progress, kind: 'computed', core: true, computed: { fn: 'progress', field: F.tasks } },
        { id: F.tasks, kind: 'relation', core: true, target: TASK, mirror: F.project, multiple: true }
      ]
    case 'person':
      return [
        { id: F.emails, kind: 'email', core: true, multiple: true },
        { id: F.company, kind: 'relation', core: true, target: COMPANY },
        { id: F.position, kind: 'text', core: true },
        { id: F.phone, kind: 'phone', core: true },
        { id: F.lastContact, kind: 'computed', core: true, computed: { fn: 'lastContact' } },
        { id: F.microsoft, kind: 'microsoft', core: true },
        { id: F.tasks, kind: 'relation', core: true, target: TASK, mirror: F.assignee, multiple: true },
        { id: F.projects, kind: 'relation', core: true, target: PROJECT, mirror: F.owner, multiple: true },
        { id: F.involvedIn, kind: 'relation', core: true, target: PROJECT, mirror: F.people, multiple: true }
      ]
    case 'company':
      return [
        // Wie die Firma zu einem steht. Mehrere zugleich: ein Partner kann auch Kunde sein.
        { id: F.relationship, kind: 'select', core: true, multiple: true, options: [opt('customer', undefined, 'green'), opt('prospect', undefined, 'amber'), opt('partner', undefined, 'violet'), opt('provider', undefined, 'blue'), opt('supplier', undefined, 'teal'), opt('former', undefined, 'gray')] },
        { id: F.website, kind: 'url', core: true },
        { id: F.phone, kind: 'phone', core: true },
        { id: F.lastContact, kind: 'computed', core: true, computed: { fn: 'lastContact', field: F.people } },
        { id: F.people, kind: 'relation', core: true, target: PERSON, mirror: F.company, multiple: true },
        { id: F.projects, kind: 'relation', core: true, target: PROJECT, mirror: F.customer, multiple: true },
        { id: F.involvedIn, kind: 'relation', core: true, target: PROJECT, mirror: F.companies, multiple: true }
      ]
    default:
      return []
  }
}

const ICONS: Record<SystemRole, string> = { task: 'task', project: 'project', person: 'person', company: 'company' }
const TONES: Record<SystemRole, TypeDef['tone']> = { task: 'blue', project: 'violet', person: 'teal', company: 'amber' }
export const SYSTEM_ROLES: readonly SystemRole[] = ['task', 'project', 'person', 'company']

// Rolle, die diese Version kennt. Eine neuere Version kann weitere mitbringen (etwa Notizen): Solche Typen
// bleiben, wie sie sind, und gelten hier wie eigene Datenbanken.
export const knownRole = (role: string | undefined): role is SystemRole => !!role && (SYSTEM_ROLES as readonly string[]).includes(role)

export function systemType(role: SystemRole, now: number): TypeDef {
  return { id: role, system: role, icon: ICONS[role], tone: TONES[role], fields: systemFields(role), createdAt: now, updatedAt: now }
}

// Mitgelieferte Typen anlegen oder ergänzen. Fehlt einem Systemtyp ein Kernfeld (neue Plenum-Version),
// kommt es dazu; Art, Ziel und Rechnung der Kernfelder werden auf den Stand der App gesetzt. Umbenannte
// und ergänzte Status-Optionen bleiben. Gibt null zurück, wenn sich nichts ändert.
export function ensureSystemTypes(types: TypeDef[], now: number): TypeDef[] | null {
  let changed = false
  const out = types.map((type) => {
    if (!knownRole(type.system)) return type
    const next = upgradeSystemType(type, now)
    if (next !== type) changed = true
    return next
  })
  for (const role of SYSTEM_ROLES) {
    if (out.some((x) => x.system === role)) continue
    out.push(systemType(role, now))
    changed = true
  }
  return changed ? out : null
}

function upgradeSystemType(type: TypeDef, now: number): TypeDef {
  const defaults = systemFields(type.system!)
  let changed = false
  const fields = type.fields.map((f) => {
    const d = defaults.find((x) => x.id === f.id)
    // Ein Kernfeld, das die App nicht mehr kennt (Organisation als Text wurde zur Firma), bleibt als eigenes
    // Feld mit seinem Namen stehen, samt Werten. Man kann es dann löschen.
    if (!d && f.core) {
      changed = true
      return { ...f, core: false, name: f.name || fieldName(type, f) }
    }
    if (!d) return f
    const fixed: FieldDef = { ...f, kind: d.kind, core: true }
    if (d.target) fixed.target = d.target
    if (d.mirror) fixed.mirror = d.mirror
    if (d.computed) fixed.computed = d.computed
    if (d.multiple !== undefined && f.multiple === undefined) fixed.multiple = d.multiple
    if (d.kind === 'status') fixed.options = statusOptions(f.options, d.options ?? [])
    else if (d.options && !f.options?.length) fixed.options = d.options
    if (JSON.stringify(fixed) !== JSON.stringify(f)) changed = true
    return fixed
  })
  // Fehlende Kernfelder an ihrer Stelle unter den Kernfeldern einfügen
  for (const [i, d] of defaults.entries()) {
    if (fields.some((f) => f.id === d.id)) continue
    const before = defaults.slice(0, i).map((x) => x.id)
    const at = fields.reduce((pos, f, idx) => (before.includes(f.id) ? idx + 1 : pos), 0)
    fields.splice(at, 0, d)
    changed = true
  }
  return changed ? { ...type, fields, updatedAt: now } : type
}

// Jede Gruppe todo und done braucht mindestens eine Option, sonst kann man nicht anlegen oder abhaken
function statusOptions(options: OptionDef[] | undefined, defaults: OptionDef[]): OptionDef[] {
  const out = (options ?? []).filter((o) => o.group)
  for (const g of ['todo', 'done'] as const) if (!out.some((o) => o.group === g)) out.push(defaults.find((o) => o.group === g)!)
  return out
}

// ---------- Namen ----------

const TYPE_NAMES: Record<SystemRole, { plural: Msg; singular: Msg }> = {
  task: { plural: msg('Aufgaben'), singular: msg('Aufgabe') },
  project: { plural: msg('Projekte'), singular: msg('Projekt') },
  person: { plural: msg('Personen'), singular: msg('Person') },
  company: { plural: msg('Firmen'), singular: msg('Firma') }
}

const FIELD_NAMES: Record<string, Msg> = {
  'task.status': msg('Status'),
  'task.due': msg('Fällig'),
  'task.priority': msg('Priorität'),
  'task.assignee': msg('Zuständig'),
  'task.project': msg('Projekt'),
  'task.waitingFor': msg('Wartet auf'),
  'task.source': msg('Quelle'),
  'project.status': msg('Status'),
  'project.period': msg('Zeitraum'),
  'project.owner': msg('Verantwortlich'),
  'project.customer': msg('Kunde'),
  'project.companies': msg('Beteiligte Firmen'),
  'project.people': msg('Beteiligte'),
  'project.tasks': msg('Aufgaben'),
  'project.progress': msg('Fortschritt'),
  'person.emails': msg('E-Mail'),
  'person.organization': msg('Organisation'),
  'person.company': msg('Firma'),
  'person.position': msg('Position'),
  'person.phone': msg('Telefon'),
  'person.microsoft': msg('Microsoft-Konto'),
  'person.lastContact': msg('Letzter Kontakt'),
  'person.tasks': msg('Aufgaben'),
  'person.projects': msg('Verantwortlich für'),
  'person.involvedIn': msg('Beteiligt an'),
  'company.relationship': msg('Beziehung'),
  'company.website': msg('Webseite'),
  'company.phone': msg('Telefon'),
  'company.lastContact': msg('Letzter Kontakt'),
  'company.people': msg('Personen'),
  'company.projects': msg('Projekte als Kunde'),
  'company.involvedIn': msg('Beteiligt an')
}

const OPTION_NAMES: Record<string, Msg> = {
  'task.status.open': msg('Offen'),
  'task.status.doing': msg('In Arbeit'),
  'task.status.done': msg('Erledigt'),
  'task.status.dropped': msg('Verworfen'),
  'task.priority.urgent': msg('Dringend'),
  'task.priority.high': msg('Hoch'),
  'task.priority.normal': msg('Mittel'),
  'task.priority.low': msg('Niedrig'),
  'project.status.planned': msg('Geplant'),
  'project.status.active': msg('Laufend'),
  'project.status.paused': msg('Pausiert'),
  'project.status.done': msg('Abgeschlossen'),
  'project.status.dropped': msg('Verworfen'),
  'company.relationship.customer': msg('Kunde'),
  'company.relationship.prospect': msg('Interessent'),
  'company.relationship.partner': msg('Partner'),
  'company.relationship.provider': msg('Dienstleister'),
  'company.relationship.supplier': msg('Lieferant'),
  'company.relationship.former': msg('Ehemalig')
}

const GROUP_NAMES: Record<StatusGroup, Msg> = { todo: msg('Offen##Gruppe'), active: msg('In Arbeit##Gruppe'), done: msg('Erledigt##Gruppe') }

export function typeName(type: TypeDef | undefined): string {
  if (!type) return t('Unbekannt')
  return type.name || (knownRole(type.system) ? t(TYPE_NAMES[type.system].plural) : t('Ohne Namen'))
}

export function typeSingular(type: TypeDef | undefined): string {
  if (!type) return t('Unbekannt')
  return type.singular || (knownRole(type.system) && !type.name ? t(TYPE_NAMES[type.system].singular) : typeName(type))
}

// Bezeichnung des Titels: Personen und Firmen haben einen Namen, alles andere einen Titel
export function titleName(type: TypeDef | undefined): string {
  return type?.system === 'person' || type?.system === 'company' ? t('Name') : t('Titel')
}

export function fieldName(type: TypeDef | undefined, field: FieldDef): string {
  if (field.name) return field.name
  const key = type?.system ? FIELD_NAMES[`${type.system}.${field.id}`] : undefined
  return key ? t(key) : field.id
}

export function optionName(type: TypeDef | undefined, field: FieldDef, option: OptionDef): string {
  if (option.name) return option.name
  const key = type?.system ? OPTION_NAMES[`${type.system}.${field.id}.${option.id}`] : undefined
  return key ? t(key) : option.id
}

export function groupName(group: StatusGroup): string {
  return t(GROUP_NAMES[group])
}

// Namen in beiden Sprachen, damit der Agent „Due“ schreiben darf, auch wenn die App auf Deutsch läuft
const both = (key: Msg | undefined): string[] => (key ? [key.replace(/##.*$/s, ''), en[key]] : [])
const norm = (s: string) => s.trim().toLowerCase()

export function typeAliases(type: TypeDef): string[] {
  return [type.id, typeName(type), typeSingular(type), ...(knownRole(type.system) && !type.name ? [...both(TYPE_NAMES[type.system].plural), ...both(TYPE_NAMES[type.system].singular)] : [])]
}

export function fieldAliases(type: TypeDef | undefined, field: FieldDef): string[] {
  const key = type?.system && !field.name ? FIELD_NAMES[`${type.system}.${field.id}`] : undefined
  return [field.id, fieldName(type, field), ...both(key)]
}

export function optionAliases(type: TypeDef | undefined, field: FieldDef, option: OptionDef): string[] {
  const key = type?.system && !option.name ? OPTION_NAMES[`${type.system}.${field.id}.${option.id}`] : undefined
  return [option.id, optionName(type, field, option), ...both(key)]
}

export function findType(types: TypeDef[], key: string): TypeDef | undefined {
  const k = norm(key)
  return types.find((x) => !x.deletedAt && x.id === key) ?? types.find((x) => !x.deletedAt && typeAliases(x).some((a) => norm(a) === k))
}

export function findField(type: TypeDef, key: string): FieldDef | undefined {
  const k = norm(key)
  return type.fields.find((f) => f.id === key) ?? type.fields.find((f) => fieldAliases(type, f).some((a) => norm(a) === k))
}

// Typ mit Rolle (die Aufgaben, die Personen)
export function roleType(types: TypeDef[], role: SystemRole): TypeDef | undefined {
  return types.find((x) => x.system === role && !x.deletedAt)
}
