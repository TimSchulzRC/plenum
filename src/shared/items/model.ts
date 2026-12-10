// Eigene Daten in Plenum: Aufgaben, Projekte, Personen, Firmen und Datenbanken, die man selbst anlegt.
//
// Typen sind Daten (TypeDef). Vier davon bringt Plenum mit fester Rolle mit (system: task, project, person,
// company). Deren Kernfelder (core) bleiben, wie sie sind, darauf bauen die Funktionen der App auf: Heute,
// Aufgabe aus einer Mail, Personen- und Firmenseite. Eigene Felder, Status-Optionen und ganze Datenbanken legt der Nutzer
// selbst an. Jeder Eintrag (Item) hat Titel und Text (Markdown), dazu Werte je Feld.
//
// Ohne Electron und ohne Node, damit Hauptprozess, Oberfläche und `pnpm test` dieselben Regeln nutzen.

// Version der gespeicherten Daten. Steigt, wenn sich das Format ändert (Migration in main/items/store.ts).
export const ITEMS_VERSION = 1

export type StatusGroup = 'todo' | 'active' | 'done'
export const STATUS_GROUPS: readonly StatusGroup[] = ['todo', 'active', 'done']

// Feldarten. relation zeigt auf Einträge eines Typs, source auf Mails, Chat-Nachrichten oder Termine,
// microsoft auf ein Konto bei Microsoft (nur Personen), computed rechnet aus anderen Werten.
export type FieldKind =
  | 'text'
  | 'number'
  | 'date'
  | 'range'
  | 'checkbox'
  | 'select'
  | 'status'
  | 'relation'
  | 'url'
  | 'email'
  | 'phone'
  | 'source'
  | 'microsoft'
  | 'computed'

// Diese Arten kann man selbst anlegen. status gibt es nur einmal je Typ, microsoft nur bei Personen.
export const USER_FIELD_KINDS: readonly FieldKind[] = ['text', 'number', 'date', 'range', 'checkbox', 'select', 'relation', 'url', 'email', 'phone', 'source']

// Was man einem Typ hinzufügen kann: dazu ein Status, solange er noch keinen hat
export function fieldKindsFor(type: TypeDef | undefined): FieldKind[] {
  return type && !type.fields.some((f) => f.kind === 'status') ? [...USER_FIELD_KINDS, 'status'] : [...USER_FIELD_KINDS]
}

export interface OptionDef {
  id: string
  // Fehlt bei mitgelieferten Optionen, solange niemand sie umbenennt: Der Name kommt dann aus der Übersetzung
  name?: string
  // Nur bei status
  group?: StatusGroup
  // Farbton aus TONES, sonst nach Gruppe
  tone?: Tone
}

// Wenige feste Töne, die in hell und dunkel lesbar sind (styles.css .item-tone-*)
export type Tone = 'gray' | 'blue' | 'green' | 'amber' | 'red' | 'violet' | 'teal'
export const TONES: readonly Tone[] = ['gray', 'blue', 'green', 'amber', 'red', 'violet', 'teal']

export interface ComputedDef {
  // progress: Anteil erledigter Einträge über eine Relation, count: ihre Zahl,
  // lastContact: letzter Kontakt mit einer Person aus Mail, Chat und Kalender; bei Firmen der neueste ihrer
  // Personen (field: die Relation zu den Personen)
  fn: 'progress' | 'count' | 'lastContact'
  // Relation (auch eine Gegenseite), über die gerechnet wird
  field?: string
}

export interface FieldDef {
  id: string
  // Fehlt bei Kernfeldern: Der Name kommt aus der Übersetzung
  name?: string
  kind: FieldKind
  // Kernfeld eines Systemtyps: nicht löschbar, Art und Ziel fest
  core?: boolean
  options?: OptionDef[]
  // select: mehrere Optionen; relation: mehrere Einträge; email/phone: mehrere Werte
  multiple?: boolean
  // relation: Typ, auf den sie zeigt
  target?: string
  // Gegenseite: Diese Relation speichert nichts selbst. Sie zeigt die Einträge von target, deren Feld
  // mirror auf diesen Eintrag zeigt (die Aufgaben eines Projekts). Setzen schreibt dort.
  mirror?: string
  computed?: ComputedDef
  // Hinweis unter dem Feld
  description?: string
}

// Rolle eines mitgelieferten Typs. Die App weiß damit, wohin eine Aufgabe aus einer Mail gehört.
export type SystemRole = 'task' | 'project' | 'person' | 'company'

export interface TypeDef {
  id: string
  system?: SystemRole
  // Mehrzahl, Name der Datenbank („Aufgaben“). Fehlt bei Systemtypen, solange niemand sie umbenennt.
  name?: string
  // Einzahl für „Neue …“. Fehlt: wie name
  singular?: string
  icon?: string
  tone?: Tone
  fields: FieldDef[]
  createdAt: number
  updatedAt: number
  // Gelöscht (Papierkorb). Einträge des Typs sind dann ebenfalls weg.
  deletedAt?: number
}

// Wo eine Aufgabe herkommt. Die Mail oder Nachricht bleibt bei Microsoft, der Eintrag merkt sich, wie man
// sie wiederfindet, und was man zum Anzeigen braucht (Betreff, Absender, Zeit), auch wenn das Konto fehlt.
// threadId: bei einer Antwort im Kanal der Beitrag, in dessen Thread sie steht.
export type SourceRef =
  | { kind: 'mail'; accountId: string; mailbox?: string; id: string; conversationId?: string; subject?: string; from?: string; at?: number }
  | { kind: 'chat'; accountId: string; mailbox?: string; conversationId: string; messageId?: string; title?: string; from?: string; text?: string; at?: number; channel?: boolean; teamId?: string; threadId?: string }
  | { kind: 'event'; accountId: string; mailbox?: string; id: string; subject?: string; at?: number }

// Verknüpfung einer Person mit ihrem Konto bei Microsoft
export interface MicrosoftLink {
  mri?: string
  upn?: string
  // Konto in Plenum, über das die Person gefunden wurde (für Profilbild und Chats)
  accountId?: string
}

export interface DateRange {
  start?: string
  end?: string
}

// Gespeicherte Werte. Datum als JJJJ-MM-TT (Ortszeit), Relation als Liste von Eintrags-IDs.
export type Value = string | number | boolean | string[] | DateRange | SourceRef[] | MicrosoftLink

export interface Item {
  id: string
  type: string
  title: string
  // Markdown
  body: string
  values: Record<string, Value>
  createdAt: number
  createdBy: string
  updatedAt: number
  updatedBy: string
  // Gelöscht, aber wiederherstellbar
  deletedAt?: number
}

// Was die Oberfläche und der Agent beim Anlegen schicken. values nach Feld-ID, schon im gespeicherten Format.
export interface NewItem {
  type: string
  title: string
  body?: string
  values?: Record<string, Value | null>
}

// Änderung: weggelassene Teile bleiben, null löscht einen Wert
export interface ItemPatch {
  title?: string
  body?: string
  values?: Record<string, Value | null>
}

// Ein Eintrag im Änderungsprotokoll. Er trägt den ganzen Stand danach (zum Wiederherstellen nach einem
// Absturz) und die geänderten Felder mit altem und neuem Wert (für den Verlauf).
export type ChangeOp = 'item.create' | 'item.update' | 'item.delete' | 'item.restore' | 'type.create' | 'type.update' | 'type.delete'

export interface Change {
  seq: number
  at: number
  // Herkunft (siehe origin.ts): user, agent:plenum, agent:claude-code …
  by: string
  op: ChangeOp
  id: string
  item?: Item
  type?: TypeDef
  // Feld → [vorher, nachher]; title und body unter diesen Namen
  diff?: Record<string, [unknown, unknown]>
}

export interface ItemsState {
  version: number
  seq: number
  types: TypeDef[]
  items: Item[]
}

// Was die Oberfläche nach einer Änderung bekommt
export interface ItemsUpdate {
  seq: number
  // Alle Typen, wenn sich einer geändert hat
  types?: TypeDef[]
  // Geänderte Einträge, gelöschte mit deletedAt
  items?: Item[]
}

// Letzter Kontakt mit einer Person (berechnet aus Mail, Chat und Kalender, nicht gespeichert)
export interface LastContact {
  at: number
  kind: 'mail' | 'chat' | 'event'
  title?: string
  // Wann zuletzt nachgesehen wurde
  checkedAt: number
}

// Was die Oberfläche beim Start bekommt: alle Typen und Einträge (auch gelöschte, für Rückgängig und
// Verweise), dazu der Letzte Kontakt je Person. readOnly: die Daten stammen aus einer neueren Plenum-Version.
export interface ItemsSnapshot extends ItemsState {
  contacts: Record<string, LastContact>
  readOnly: boolean
}

// Was die Personenseite zeigt: letzte Mails, Chats und Termine mit der Person, aus allen Konten
export interface PersonActivity {
  mails: { accountId: string; id: string; subject: string; from?: string; at: number; preview?: string }[]
  chats: { accountId: string; conversationId: string; title: string; at: number; kind: string; last?: string }[]
  events: { accountId: string; id: string; subject: string; start: number; end: number }[]
  lastContact?: LastContact
  // Konten, die nicht gefragt werden konnten (nicht verbunden, kein Postfach)
  errors?: string[]
}

// ---------- IDs ----------

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

// Zeitlich sortierbar und ohne Absprache eindeutig, damit später ein zweites Gerät oder ein Server
// Einträge anlegen kann: Zeit in Basis 36, dann zufällige Zeichen.
export function newId(prefix: string, now = Date.now(), random: () => number = Math.random): string {
  let r = ''
  for (let i = 0; i < 10; i++) r += ALPHABET[Math.floor(random() * 36)]
  return `${prefix}_${now.toString(36)}${r}`
}

// ---------- Kleine Hilfen ----------

export const isDeleted = (x: { deletedAt?: number }) => x.deletedAt != null

export function fieldById(type: TypeDef | undefined, id: string): FieldDef | undefined {
  return type?.fields.find((f) => f.id === id)
}

// Das Statusfeld eines Typs (höchstens eins)
export function statusField(type: TypeDef | undefined): FieldDef | undefined {
  return type?.fields.find((f) => f.kind === 'status')
}

export function optionById(field: FieldDef | undefined, id: unknown): OptionDef | undefined {
  return typeof id === 'string' ? field?.options?.find((o) => o.id === id) : undefined
}

// Statusgruppe eines Eintrags. Ohne Statusfeld oder Wert: todo.
export function statusGroup(type: TypeDef | undefined, item: Item): StatusGroup {
  const f = statusField(type)
  return (f && optionById(f, item.values[f.id])?.group) || 'todo'
}

export const isDone = (type: TypeDef | undefined, item: Item) => statusGroup(type, item) === 'done'

// Erste Option einer Gruppe: Abhaken setzt die erste erledigte, ein neuer Eintrag beginnt mit der ersten offenen
export function firstOption(type: TypeDef | undefined, group: StatusGroup): OptionDef | undefined {
  return statusField(type)?.options?.find((o) => o.group === group)
}

export function asList(v: Value | undefined): string[] {
  return Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === 'string') : typeof v === 'string' && v ? [v] : []
}

export function asSources(v: Value | undefined): SourceRef[] {
  return Array.isArray(v) ? (v as unknown[]).filter((x): x is SourceRef => !!x && typeof x === 'object' && typeof (x as SourceRef).kind === 'string') : []
}

export function asRange(v: Value | undefined): DateRange {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as DateRange) : {}
}

export function asMicrosoft(v: Value | undefined): MicrosoftLink | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) && ('mri' in v || 'upn' in v) ? (v as MicrosoftLink) : undefined
}

// Ein Wert gilt als leer, wenn nichts drinsteht. false bei Ankreuzfeldern ist leer.
export function isEmpty(v: unknown): boolean {
  if (v == null || v === '' || v === false) return true
  if (Array.isArray(v)) return v.length === 0
  if (typeof v === 'object') return Object.values(v as object).every((x) => x == null || x === '')
  return false
}
