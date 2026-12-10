import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setLocale } from '../src/shared/i18n/index.ts'
import type { LastContact, TypeDef } from '../src/shared/items/model.ts'
import { COMPANY, F, PERSON, PROJECT, TASK, ensureSystemTypes, fieldName, typeName } from '../src/shared/items/system.ts'
import { companyForEmails, emailDomain, unassignedPeople } from '../src/shared/items/companies.ts'
import { mirrorIds } from '../src/shared/items/ops.ts'
import { companyTasks, dropValue, groupItems, itemLastContact, itemSource, matches, projectParties } from '../src/shared/items/query.ts'
import { USER } from '../src/shared/items/origin.ts'
import { FileItemsStore } from '../src/main/items/store.ts'
import { ItemService } from '../src/main/items/service.ts'

process.env.TZ = 'Europe/Berlin'
setLocale('de')

const NOW = new Date(2026, 11, 9, 10, 0).getTime()

function withService<T>(fn: (s: ItemService) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-companies-'))
  try {
    return fn(new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const src = (s: ItemService) => itemSource(s.liveTypes(), s.liveItems())
const field = (s: ItemService, type: string, id: string) => s.type(type)!.fields.find((f) => f.id === id)!

test('Firmen kommen als vierter Typ, Projekte bekommen Kunde und Beteiligte', () => {
  withService((s) => {
    const company = s.type(COMPANY)!
    assert.equal(typeName(company), 'Firmen')
    assert.deepEqual(
      company.fields.map((f) => fieldName(company, f)),
      ['Beziehung', 'Webseite', 'Telefon', 'Letzter Kontakt', 'Personen', 'Projekte als Kunde', 'Beteiligt an']
    )
    const project = s.type(PROJECT)!
    assert.deepEqual(
      project.fields.map((f) => f.id),
      [F.status, F.period, F.owner, F.customer, F.companies, F.people, F.progress, F.tasks]
    )
    assert.equal(fieldName(s.type(PERSON)!, field(s, PERSON, F.company)), 'Firma')
    setLocale('en')
    try {
      assert.equal(typeName(company), 'Companies')
      assert.equal(fieldName(project, field(s, PROJECT, F.customer)), 'Customer')
    } finally {
      setLocale('de')
    }
  })
})

test('Ältere Daten: Firma kommt dazu, Organisation als Text bleibt als eigenes Feld mit Werten', () => {
  withService((s) => {
    // Stand vor den Firmen: Person mit Organisation als Kernfeld, Projekt ohne Beteiligte, kein Firmentyp
    const person = structuredClone(s.type(PERSON)!)
    person.fields = person.fields.filter((f) => f.id !== F.company && f.id !== F.involvedIn)
    person.fields.splice(1, 0, { id: 'organization', kind: 'text', core: true })
    const project = structuredClone(s.type(PROJECT)!)
    project.fields = project.fields.filter((f) => ![F.customer, F.companies, F.people].includes(f.id as never))
    const next = ensureSystemTypes([s.type(TASK)!, project, person], NOW)!
    const p = next.find((x) => x.id === PERSON)!
    const legacy = p.fields.find((f) => f.id === 'organization')!
    assert.equal(legacy.core, false)
    assert.equal(legacy.name, 'Organisation')
    assert.ok(p.fields.some((f) => f.id === F.company && f.core && f.target === COMPANY))
    assert.deepEqual(
      next.find((x) => x.id === PROJECT)!.fields.map((f) => f.id),
      [F.status, F.period, F.owner, F.customer, F.companies, F.people, F.progress, F.tasks]
    )
    assert.ok(next.some((x) => x.system === 'company'))
    // Ein zweiter Lauf ändert nichts mehr
    assert.equal(ensureSystemTypes(next, NOW), null)
  })
})

test('Eine Rolle aus einer neueren Version bleibt unangetastet und bricht nichts', () => {
  withService((s) => {
    const note = { id: 'note', system: 'note', name: 'Notizen', fields: [{ id: 'x', kind: 'text', core: true }], createdAt: NOW, updatedAt: NOW } as unknown as TypeDef
    const nameless = { ...note, id: 'note2', name: undefined } as unknown as TypeDef
    const types = [...s.liveTypes(), note, nameless]
    assert.equal(ensureSystemTypes(types, NOW), null)
    assert.equal(typeName(note), 'Notizen')
    assert.equal(typeName(nameless), 'Ohne Namen')
  })
})

test('Firma, Person und Projekt sind in beide Richtungen verknüpft', () => {
  withService((s) => {
    const firm = s.create({ type: COMPANY, title: 'Nordwind Logistik', values: { [F.relationship]: ['customer'] } }, USER)
    const partner = s.create({ type: COMPANY, title: 'Brückner Software', values: { [F.relationship]: 'Partner' } }, USER)
    assert.deepEqual(partner.values[F.relationship], ['partner'])
    const anna = s.create({ type: PERSON, title: 'Anna Berg', values: { [F.company]: [firm.id] } }, USER)
    // Von der Firma aus setzen schreibt bei der Person
    const ben = s.create({ type: PERSON, title: 'Ben Graf' }, USER)
    s.update(partner.id, { values: { [F.people]: [ben.id] } }, USER)
    assert.deepEqual(s.item(ben.id)!.values[F.company], [partner.id])
    const project = s.create({ type: PROJECT, title: 'Lagerumstellung', values: { [F.customer]: [firm.id], [F.companies]: [partner.id], [F.people]: [anna.id, ben.id] } }, USER)
    const v = s.view()
    assert.deepEqual(mirrorIds(v, s.item(firm.id)!, field(s, COMPANY, F.people)), [anna.id])
    assert.deepEqual(mirrorIds(v, s.item(firm.id)!, field(s, COMPANY, F.projects)), [project.id])
    assert.deepEqual(mirrorIds(v, s.item(partner.id)!, field(s, COMPANY, F.involvedIn)), [project.id])
    assert.deepEqual(mirrorIds(v, s.item(ben.id)!, field(s, PERSON, F.involvedIn)), [project.id])
    // Filtern nach Beziehung
    assert.equal(matches(src(s), s.item(firm.id)!, { type: COMPANY, fields: { [F.relationship]: ['customer'] } }), true)
    assert.equal(matches(src(s), s.item(partner.id)!, { type: COMPANY, fields: { [F.relationship]: ['customer'] } }), false)
  })
})

test('Neue Person bekommt die Firma über ihre Maildomain, Freemail und Mehrdeutiges nicht', () => {
  withService((s) => {
    assert.equal(emailDomain('a@gmail.com'), undefined)
    assert.equal(emailDomain('a@Nordwind.Example'), 'nordwind.example')
    const firm = s.create({ type: COMPANY, title: 'Nordwind Logistik', values: { [F.website]: 'www.nordwind.example' } }, USER)
    assert.equal(firm.values[F.website], 'https://www.nordwind.example')
    const anna = s.create({ type: PERSON, title: 'Anna Berg', values: { [F.emails]: ['anna@nordwind.example'] } }, USER)
    assert.deepEqual(anna.values[F.company], [firm.id])
    // Subdomain gehört dazu
    const lea = s.create({ type: PERSON, title: 'Lea Roth', values: { [F.emails]: ['lea@lager.nordwind.example'] } }, USER)
    assert.deepEqual(lea.values[F.company], [firm.id])
    // Ausdrücklich ohne Firma bleibt ohne
    const ole = s.create({ type: PERSON, title: 'Ole Kurz', values: { [F.emails]: ['ole@nordwind.example'], [F.company]: null } }, USER)
    assert.equal(ole.values[F.company], undefined)
    // Freemail sagt nichts über die Firma, auch wenn eine ihrer Personen so eine Adresse hat
    s.create({ type: PERSON, title: 'Privat', values: { [F.emails]: ['privat@gmail.com', 'privat@gmx.com'], [F.company]: [firm.id] } }, USER)
    assert.equal(emailDomain('a@gmail.com.'), undefined)
    s.create({ type: PERSON, title: 'Privat 2', values: { [F.emails]: ['privat2@gmail.com.'], [F.company]: [firm.id] } }, USER)
    for (const mail of ['max@gmail.com', 'max@GMX.com', 'max@gmail.com.']) {
      const other = s.create({ type: PERSON, title: 'Max Gast', values: { [F.emails]: [mail] } }, USER)
      assert.equal(other.values[F.company], undefined)
      assert.equal(unassignedPeople(src(s), s.item(firm.id)!).some((x) => x.id === other.id), false)
    }
    // Umlaute in Mail und Webseite gleich gelesen
    const umlaut = s.create({ type: COMPANY, title: 'Müller', values: { [F.website]: 'https://müller.example' } }, USER)
    assert.equal(companyForEmails(src(s), ['jo@Müller.example'])?.id, umlaut.id)
    // Ohne Webseite lernt die Firma die Domain von ihren Personen
    const partner = s.create({ type: COMPANY, title: 'Brückner Software' }, USER)
    s.create({ type: PERSON, title: 'Ben Graf', values: { [F.emails]: ['ben@brueckner.example'], [F.company]: [partner.id] } }, USER)
    const clara = s.create({ type: PERSON, title: 'Clara Weiß', values: { [F.emails]: ['clara@brueckner.example'] } }, USER)
    assert.deepEqual(clara.values[F.company], [partner.id])
    // Zwei Firmen mit derselben Domain: keine Zuordnung
    s.create({ type: COMPANY, title: 'Nordwind Holding', values: { [F.website]: 'nordwind.example' } }, USER)
    assert.equal(companyForEmails(src(s), ['neu@nordwind.example']), undefined)
    const neu = s.create({ type: PERSON, title: 'Neu', values: { [F.emails]: ['neu@nordwind.example'] } }, USER)
    assert.equal(neu.values[F.company], undefined)
  })
})

test('Firmenseite schlägt Personen ohne Firma mit passender Adresse vor', () => {
  withService((s) => {
    const before = s.create({ type: PERSON, title: 'Anna Berg', values: { [F.emails]: ['anna@nordwind.example'] } }, USER)
    const elsewhere = s.create({ type: COMPANY, title: 'Andere' }, USER)
    const ben = s.create({ type: PERSON, title: 'Ben Graf', values: { [F.emails]: ['ben@nordwind.example'], [F.company]: [elsewhere.id] } }, USER)
    s.create({ type: PERSON, title: 'Max Gast', values: { [F.emails]: ['max@gmail.com'] } }, USER)
    const firm = s.create({ type: COMPANY, title: 'Nordwind Logistik' }, USER)
    // Ohne Webseite und Personen kennt die Firma keine Domain
    assert.deepEqual(unassignedPeople(src(s), s.item(firm.id)!), [])
    s.update(firm.id, { values: { [F.website]: 'nordwind.example' } }, USER)
    // Ben gehört schon zu einer anderen Firma; die lernt dadurch dieselbe Domain, also wäre Anna geraten
    assert.deepEqual(unassignedPeople(src(s), s.item(firm.id)!), [])
    // Ben verlässt die andere Firma: Jetzt passen beide eindeutig
    s.update(elsewhere.id, { values: { [F.people]: [] } }, USER)
    assert.deepEqual(unassignedPeople(src(s), s.item(firm.id)!).map((x) => x.id), [before.id, ben.id])
  })
})

test('Beteiligte nach Firma: Kunde zuerst, dann beteiligte Firmen, Firmen über Personen, ohne Firma zuletzt', () => {
  withService((s) => {
    const customer = s.create({ type: COMPANY, title: 'Nordwind Logistik', values: { [F.relationship]: ['customer'] } }, USER)
    const partner = s.create({ type: COMPANY, title: 'Brückner Software', values: { [F.relationship]: ['partner'] } }, USER)
    const provider = s.create({ type: COMPANY, title: 'Kessler IT-Service', values: { [F.relationship]: ['provider'] } }, USER)
    const anna = s.create({ type: PERSON, title: 'Anna Berg', values: { [F.company]: [customer.id], [F.position]: 'IT-Leitung' } }, USER)
    const ben = s.create({ type: PERSON, title: 'Ben Graf', values: { [F.company]: [partner.id], [F.position]: 'Projektleitung' } }, USER)
    const clara = s.create({ type: PERSON, title: 'Clara Weiß', values: { [F.company]: [partner.id], [F.position]: 'Vertrieb' } }, USER)
    const dana = s.create({ type: PERSON, title: 'Dana Kessler', values: { [F.company]: [provider.id] } }, USER)
    const me = s.create({ type: PERSON, title: 'Ich' }, USER)
    const project = s.create(
      { type: PROJECT, title: 'Lagerumstellung', values: { [F.customer]: [customer.id], [F.companies]: [partner.id], [F.people]: [me.id, dana.id, clara.id, anna.id, ben.id] } },
      USER
    )
    const parties = projectParties(src(s), s.item(project.id)!)
    assert.deepEqual(
      parties.map((p) => [p.company?.title ?? '–', p.customer, p.people.map((x) => x.title)]),
      [
        ['Nordwind Logistik', true, ['Anna Berg']],
        ['Brückner Software', false, ['Clara Weiß', 'Ben Graf']],
        ['Kessler IT-Service', false, ['Dana Kessler']],
        ['–', false, ['Ich']]
      ]
    )
    // Gelöschte Firma: ihre Personen stehen unter ohne Firma
    s.remove(provider.id, USER)
    assert.deepEqual(projectParties(src(s), s.item(project.id)!).at(-1)!.people.map((x) => x.title), ['Ich', 'Dana Kessler'])
  })
})

test('Offene Aufgaben einer Firma: aus ihren Projekten und von ihren Personen', () => {
  withService((s) => {
    const firm = s.create({ type: COMPANY, title: 'Nordwind Logistik' }, USER)
    const partner = s.create({ type: COMPANY, title: 'Brückner Software' }, USER)
    const anna = s.create({ type: PERSON, title: 'Anna Berg', values: { [F.company]: [firm.id] } }, USER)
    const asCustomer = s.create({ type: PROJECT, title: 'Lager', values: { [F.customer]: [firm.id] } }, USER)
    const involved = s.create({ type: PROJECT, title: 'Portal', values: { [F.companies]: [firm.id], [F.customer]: [partner.id] } }, USER)
    const other = s.create({ type: PROJECT, title: 'Intern' }, USER)
    const a = s.create({ type: TASK, title: 'Angebot', values: { [F.project]: [asCustomer.id], [F.due]: '2026-12-11' } }, USER)
    const b = s.create({ type: TASK, title: 'Schnittstelle', values: { [F.project]: [involved.id], [F.due]: '2026-12-10' } }, USER)
    const c = s.create({ type: TASK, title: 'Daten von Anna', values: { [F.project]: [other.id], [F.waitingFor]: [anna.id] } }, USER)
    s.create({ type: TASK, title: 'Erledigt', values: { [F.project]: [asCustomer.id], [F.status]: 'done' } }, USER)
    s.create({ type: TASK, title: 'Fremd', values: { [F.project]: [other.id] } }, USER)
    assert.deepEqual(companyTasks(src(s), firm.id).map((x) => x.id), [b.id, a.id, c.id])
  })
})

test('Letzter Kontakt einer Firma ist der neueste ihrer Personen', () => {
  withService((s) => {
    const firm = s.create({ type: COMPANY, title: 'Nordwind Logistik' }, USER)
    const anna = s.create({ type: PERSON, title: 'Anna Berg', values: { [F.company]: [firm.id] } }, USER)
    const ben = s.create({ type: PERSON, title: 'Ben Graf', values: { [F.company]: [firm.id] } }, USER)
    const contacts: Record<string, LastContact> = {}
    const get = (id: string) => contacts[id]
    assert.equal(itemLastContact(src(s), s.item(firm.id)!, get), undefined)
    contacts[anna.id] = { at: 0, kind: 'mail', checkedAt: NOW }
    assert.equal(itemLastContact(src(s), s.item(firm.id)!, get)!.at, 0)
    contacts[ben.id] = { at: NOW - 3_600_000, kind: 'chat', title: 'Ben', checkedAt: NOW }
    contacts[anna.id] = { at: NOW - 7_200_000, kind: 'mail', title: 'Lager', checkedAt: NOW }
    assert.equal(itemLastContact(src(s), s.item(firm.id)!, get)!.title, 'Ben')
    // Bei Personen der eigene
    assert.equal(itemLastContact(src(s), s.item(anna.id)!, get)!.title, 'Lager')
  })
})

test('Brett nach Beziehung: Eine Firma mit zwei Beziehungen steht in beiden Spalten', () => {
  withService((s) => {
    const both = s.create({ type: COMPANY, title: 'Litware', values: { [F.relationship]: ['partner', 'supplier'] } }, USER)
    const none = s.create({ type: COMPANY, title: 'Ohne Angabe' }, USER)
    const groups = groupItems(src(s), s.type(COMPANY)!, s.liveItems().filter((x) => x.type === COMPANY), F.relationship, { none: 'Ohne', due: { overdue: '', today: '', week: '', later: '', none: '' } })
    const at = (key: string) => groups.find((g) => g.key === key)!.items.map((x) => x.id)
    assert.deepEqual(at('partner'), [both.id])
    assert.deepEqual(at('supplier'), [both.id])
    assert.deepEqual(at('customer'), [])
    assert.deepEqual(at(''), [none.id])
    // Ziehen: Nur die Option der Herkunftsspalte weicht, auch nach „Ohne“
    const rel = s.type(COMPANY)!.fields.find((f) => f.id === F.relationship)!
    assert.deepEqual(dropValue(rel, ['partner', 'supplier'], 'supplier', ['customer']), ['partner', 'customer'])
    assert.deepEqual(dropValue(rel, ['partner', 'supplier'], 'partner', null), ['supplier'])
    assert.equal(dropValue(rel, ['partner'], 'partner', null), null)
    assert.deepEqual(dropValue(rel, undefined, '', ['prospect']), ['prospect'])
    assert.equal(dropValue(s.type(TASK)!.fields.find((f) => f.id === F.priority)!, 'high', 'high', 'low'), 'low')
    // Einfachauswahl bleibt bei der ersten passenden Gruppe
    const task = s.create({ type: TASK, title: 'Eins', values: { [F.priority]: 'high' } }, USER)
    const prio = groupItems(src(s), s.type(TASK)!, [s.item(task.id)!], F.priority, { none: 'Ohne', due: { overdue: '', today: '', week: '', later: '', none: '' } })
    assert.deepEqual(prio.filter((g) => g.items.length).map((g) => g.key), ['high'])
  })
})
