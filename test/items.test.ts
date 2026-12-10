import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setLocale } from '../src/shared/i18n/index.ts'
import { ITEMS_VERSION, asList, statusGroup, type Item } from '../src/shared/items/model.ts'
import { F, PERSON, PROJECT, TASK, ensureSystemTypes, fieldName, optionName, typeName } from '../src/shared/items/system.ts'
import { parseDay, parseLocalNumber, ValueError } from '../src/shared/items/values.ts'
import { mirrorIds } from '../src/shared/items/ops.ts'
import { groupItems, itemSource, matches, progress, sortItems, todaySections } from '../src/shared/items/query.ts'
import { parseQuick } from '../src/shared/items/quick.ts'
import { agentOrigin, originLabel, PLENUM_AGENT, USER } from '../src/shared/items/origin.ts'
import { FileItemsStore } from '../src/main/items/store.ts'
import { ItemService } from '../src/main/items/service.ts'

process.env.TZ = 'Europe/Berlin'
setLocale('de')

// Mittwoch, 9. Dezember 2026, 10 Uhr
const NOW = new Date(2026, 11, 9, 10, 0).getTime()

function withService<T>(fn: (s: ItemService, dir: string) => T, now = () => NOW): T {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-items-'))
  try {
    const s = new ItemService({ backend: new FileItemsStore(dir), now, snapshotDelay: 10_000 })
    return fn(s, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const src = (s: ItemService) => itemSource(s.liveTypes(), s.liveItems())

test('Datum lesen: ISO, deutsch, englisch, Wörter und Wochentage', () => {
  assert.equal(parseDay('2026-12-24', NOW), '2026-12-24')
  assert.equal(parseDay('24.12.2026', NOW), '2026-12-24')
  assert.equal(parseDay('24.12.', NOW), '2026-12-24')
  // Ohne Jahr der nächste solche Tag
  assert.equal(parseDay('1.3.', NOW), '2027-03-01')
  assert.equal(parseDay('12/24/2026', NOW), '2026-12-24')
  assert.equal(parseDay('heute', NOW), '2026-12-09')
  assert.equal(parseDay('Morgen', NOW), '2026-12-10')
  assert.equal(parseDay('übermorgen', NOW), '2026-12-11')
  assert.equal(parseDay('Freitag', NOW), '2026-12-11')
  assert.equal(parseDay('friday', NOW), '2026-12-11')
  // Heute ist Mittwoch: Mittwoch ist heute, Dienstag in einer Woche
  assert.equal(parseDay('Mittwoch', NOW), '2026-12-09')
  assert.equal(parseDay('di', NOW), '2026-12-15')
  assert.equal(parseDay('nächste Woche', NOW), '2026-12-14')
  assert.equal(parseDay('+3d', NOW), '2026-12-12')
  assert.equal(parseDay('in 2 Wochen', NOW), '2026-12-23')
  assert.equal(parseDay('31.02.2026', NOW), undefined)
  assert.equal(parseDay('irgendwann', NOW), undefined)
})

test('Systemtypen kommen von selbst, Namen folgen der Sprache', () => {
  withService((s) => {
    const task = s.type(TASK)!
    assert.equal(typeName(task), 'Aufgaben')
    assert.equal(fieldName(task, task.fields.find((f) => f.id === F.due)!), 'Fällig')
    setLocale('en')
    try {
      assert.equal(typeName(task), 'Tasks')
      const status = task.fields.find((f) => f.id === F.status)!
      assert.deepEqual(status.options!.map((o) => optionName(task, status, o)), ['Open', 'In progress', 'Done', 'Dropped'])
    } finally {
      setLocale('de')
    }
    assert.ok(s.type(PROJECT) && s.type(PERSON))
  })
})

test('Fehlendes Kernfeld kommt nach einem Update dazu, eigene Optionen bleiben', () => {
  withService((s) => {
    const task = structuredClone(s.type(TASK)!)
    task.fields = task.fields.filter((f) => f.id !== F.waitingFor)
    const status = task.fields.find((f) => f.id === F.status)!
    status.options = [...status.options!, { id: 'o_review', name: 'Review', group: 'active' }]
    const next = ensureSystemTypes([task, s.type(PROJECT)!, s.type(PERSON)!], NOW)!
    const upgraded = next.find((x) => x.id === TASK)!
    assert.ok(upgraded.fields.some((f) => f.id === F.waitingFor))
    assert.ok(upgraded.fields.find((f) => f.id === F.status)!.options!.some((o) => o.name === 'Review'))
    // An seiner Stelle: nach Projekt, vor Quelle
    const ids = upgraded.fields.map((f) => f.id)
    assert.ok(ids.indexOf(F.waitingFor) === ids.indexOf(F.project) + 1)
    assert.equal(ensureSystemTypes(next, NOW), null)
  })
})

test('Aufgabe anlegen: offen, freie Werte, Projekt mit Gegenseite und Fortschritt', () => {
  withService((s) => {
    const project = s.create({ type: PROJECT, title: 'Website-Relaunch' }, USER)
    assert.equal(statusGroup(s.type(PROJECT), project), 'todo')
    const a = s.create({ type: TASK, title: '  Entwurf   abstimmen ', values: { due: 'morgen', priority: 'Hoch', project: 'website' } }, USER)
    assert.equal(a.title, 'Entwurf abstimmen')
    assert.equal(a.values.due, '2026-12-10')
    assert.equal(a.values.priority, 'high')
    assert.deepEqual(a.values.project, [project.id])
    assert.equal(a.values.status, 'open')
    const b = s.create({ type: TASK, title: 'Texte schreiben', values: { project: [project.id], status: 'erledigt' } }, USER)
    assert.equal(b.values.status, 'done')
    const tasksField = s.type(PROJECT)!.fields.find((f) => f.id === F.tasks)!
    assert.deepEqual(mirrorIds(s.view(), project, tasksField).sort(), [a.id, b.id].sort())
    const progressField = s.type(PROJECT)!.fields.find((f) => f.id === F.progress)!
    assert.deepEqual(progress(src(s), s.type(PROJECT)!, s.item(project.id)!, progressField), { done: 1, total: 2 })
  })
})

test('Gegenseite setzen schreibt auf der speichernden Seite, Projekt wechselt', () => {
  withService((s) => {
    const p1 = s.create({ type: PROJECT, title: 'Eins' }, USER)
    const p2 = s.create({ type: PROJECT, title: 'Zwei' }, USER)
    const t1 = s.create({ type: TASK, title: 'A', values: { project: [p1.id] } }, USER)
    const t2 = s.create({ type: TASK, title: 'B' }, USER)
    s.update(p2.id, { values: { tasks: [t1.id, t2.id] } }, USER)
    assert.deepEqual(s.item(t1.id)!.values.project, [p2.id])
    assert.deepEqual(s.item(t2.id)!.values.project, [p2.id])
    s.update(p2.id, { values: { tasks: [t2.id] } }, USER)
    assert.equal(s.item(t1.id)!.values.project, undefined)
    // Verlauf der Aufgabe zeigt den Wechsel mit Herkunft
    const h = s.history(t1.id)
    assert.equal(h.length, 3)
    assert.deepEqual(h[1].diff?.project, [[p1.id], [p2.id]])
  })
})

test('Abgelehnt wird mit Grund: leerer Titel, unbekannte Option, berechnetes Feld, mehrdeutig', () => {
  withService((s) => {
    assert.throws(() => s.create({ type: TASK, title: '  ' }, USER), ValueError)
    assert.throws(() => s.create({ type: TASK, title: 'x', values: { priority: 'sofort' } }, USER), /Möglich: Dringend, Hoch, Mittel, Niedrig/)
    const p = s.create({ type: PROJECT, title: 'P' }, USER)
    assert.throws(() => s.update(p.id, { values: { progress: 3 } }, USER), /berechnet/)
    s.create({ type: PROJECT, title: 'Angebot Nord' }, USER)
    s.create({ type: PROJECT, title: 'Angebot Süd' }, USER)
    assert.throws(() => s.create({ type: TASK, title: 'x', values: { project: 'angebot' } }, USER), /nicht eindeutig/)
    assert.throws(() => s.create({ type: TASK, title: 'x', values: { due: 'bald' } }, USER), /kein Datum/)
    // Nichts davon steht im Protokoll
    assert.equal(s.liveItems().length, 3)
  })
})

test('Person per Mailadresse: gefunden oder (wenn erlaubt) angelegt, im selben Schritt', () => {
  withService((s) => {
    const anna = s.create({ type: PERSON, title: 'Anna Berg', values: { emails: ['Anna@Example.com'] } }, USER)
    assert.deepEqual(anna.values.emails, ['anna@example.com'])
    const t = s.create({ type: TASK, title: 'Rückruf', values: { assignee: 'anna@example.com' } }, PLENUM_AGENT)
    assert.deepEqual(t.values.assignee, [anna.id])
    assert.throws(() => s.create({ type: TASK, title: 'x', values: { waitingFor: 'Bernd Klein <bernd@example.org>' } }, USER), /Keine Person/)
    const t2 = s.create({ type: TASK, title: 'Angebot', values: { waitingFor: 'Bernd Klein <bernd@example.org>' } }, PLENUM_AGENT, { createPeople: true })
    const bernd = s.item(asList(t2.values.waitingFor)[0])!
    assert.equal(bernd.title, 'Bernd Klein')
    assert.equal(bernd.createdBy, PLENUM_AGENT)
  })
})

test('Eigene Datenbank mit Relation und Gegenseite, Feld löschen nimmt die Gegenseite mit', () => {
  withService((s) => {
    const [firms] = s.typeOp({ op: 'createType', type: { name: 'Verträge', singular: 'Vertrag', fields: [{ name: 'Art', kind: 'select', options: [{ name: 'Handel' }, { name: 'Industrie' }] }] } }, USER)
    assert.equal(typeName(firms), 'Verträge')
    const changed = s.typeOp({ op: 'addField', type: PERSON, field: { name: 'Vertrag', kind: 'relation', target: 'Verträge', inverseName: 'Ansprechpartner' } }, USER)
    assert.equal(changed.length, 2)
    const firmaField = s.type(PERSON)!.fields.find((f) => f.name === 'Vertrag')!
    const mirror = s.type(firms.id)!.fields.find((f) => f.name === 'Ansprechpartner')!
    assert.equal(mirror.mirror, firmaField.id)
    const acme = s.create({ type: firms.id, title: 'Muster GmbH', values: { [firms.fields[0].id]: 'Handel' } }, USER)
    const p = s.create({ type: PERSON, title: 'Clara Weiß', values: { [firmaField.id]: 'muster' } }, USER)
    assert.deepEqual(mirrorIds(s.view(), acme, mirror), [p.id])
    assert.throws(() => s.typeOp({ op: 'removeField', type: TASK, field: F.due }, USER), /Kernfeld/)
    s.typeOp({ op: 'removeField', type: PERSON, field: firmaField.id }, USER)
    assert.equal(s.type(firms.id)!.fields.some((f) => f.id === mirror.id), false)
    assert.throws(() => s.typeOp({ op: 'createType', type: { name: 'verträge' } }, USER), /gibt es schon/)
    // Auch die eingebauten Namen sind vergeben
    assert.throws(() => s.typeOp({ op: 'createType', type: { name: 'Firmen' } }, USER), /gibt es schon/)
  })
})

test('Status-Option löschen: Einträge bekommen die erste Option derselben Gruppe', () => {
  withService((s) => {
    const task = s.type(TASK)!
    const status = task.fields.find((f) => f.id === F.status)!
    s.typeOp({ op: 'updateField', type: TASK, field: F.status, patch: { options: [...status.options!.map((o) => ({ id: o.id, name: optionName(task, status, o) })), { name: 'Review', group: 'active' }] } }, USER)
    const review = s.type(TASK)!.fields.find((f) => f.id === F.status)!.options!.find((o) => o.name === 'Review')!
    // Mitgelieferte Optionen behalten ihre Übersetzung, solange niemand sie umbenennt
    assert.equal(s.type(TASK)!.fields.find((f) => f.id === F.status)!.options!.find((o) => o.id === 'open')!.name, undefined)
    const t = s.create({ type: TASK, title: 'Prüfen', values: { status: 'Review' } }, USER)
    assert.equal(t.values.status, review.id)
    const without = s.type(TASK)!.fields.find((f) => f.id === F.status)!.options!.filter((o) => o.id !== review.id)
    s.typeOp({ op: 'updateField', type: TASK, field: F.status, patch: { options: without.map((o) => ({ id: o.id })) } }, USER)
    assert.equal(s.item(t.id)!.values.status, 'doing')
    // Ohne erledigte Option geht es nicht
    assert.throws(() => s.typeOp({ op: 'updateField', type: TASK, field: F.status, patch: { options: [{ id: 'open' }] } }, USER), /Erledigt/)
  })
})

test('Eigene Datenbank mit Status: drei Optionen von selbst, neue Einträge offen, nur ein Status', () => {
  withService((s) => {
    const [offers] = s.typeOp({ op: 'createType', type: { name: 'Angebote', fields: [{ name: 'Status', kind: 'status' }] } }, USER)
    const status = offers.fields[0]
    assert.deepEqual(
      status.options!.map((o) => [o.name, o.group]),
      [
        ['Offen', 'todo'],
        ['In Arbeit', 'active'],
        ['Erledigt', 'done']
      ]
    )
    const x = s.create({ type: offers.id, title: 'Wartung 2027' }, USER)
    assert.equal(statusGroup(s.type(offers.id), x), 'todo')
    s.update(x.id, { values: { [status.id]: 'Erledigt' } }, USER)
    assert.equal(statusGroup(s.type(offers.id), s.item(x.id)!), 'done')
    assert.throws(() => s.typeOp({ op: 'addField', type: offers.id, field: { name: 'Phase', kind: 'status' } }, USER), /schon einen Status/)
    assert.throws(() => s.typeOp({ op: 'addField', type: TASK, field: { name: 'Phase', kind: 'status' } }, USER), /schon einen Status/)
    s.typeOp({ op: 'removeField', type: offers.id, field: status.id }, USER)
    const [again] = s.typeOp({ op: 'addField', type: offers.id, field: { name: 'Phase', kind: 'status', options: [{ name: 'Entwurf', group: 'todo' }, { name: 'Angenommen', group: 'done' }] } }, USER)
    assert.deepEqual(
      again.fields.find((f) => f.kind === 'status')!.options!.map((o) => o.name),
      ['Entwurf', 'Angenommen']
    )
  })
})

test('Zwei Gegenseiten auf denselben Eintrag in einem Schritt: beide Schreibvorgänge bleiben', () => {
  withService((s) => {
    s.typeOp({ op: 'addField', type: TASK, field: { name: 'Prüfer', kind: 'relation', target: PERSON, inverseName: 'Prüft' } }, USER)
    const reviewer = s.type(TASK)!.fields.find((f) => f.name === 'Prüfer')!
    const reviews = s.type(PERSON)!.fields.find((f) => f.name === 'Prüft')!
    const t = s.create({ type: TASK, title: 'Vertrag lesen' }, USER)
    const p = s.create({ type: PERSON, title: 'Clara Weiß' }, USER)
    s.update(p.id, { values: { [F.tasks]: [t.id], [reviews.id]: [t.id] } }, USER)
    assert.deepEqual(s.item(t.id)!.values[F.assignee], [p.id])
    assert.deepEqual(s.item(t.id)!.values[reviewer.id], [p.id])
    // Über eine Gegenseite mit sich selbst verknüpfen geht nicht
    s.typeOp({ op: 'addField', type: TASK, field: { name: 'Blockiert durch', kind: 'relation', target: TASK, multiple: true, inverseName: 'Blockiert' } }, USER)
    const blocks = s.type(TASK)!.fields.find((f) => f.name === 'Blockiert')!
    assert.throws(() => s.update(t.id, { title: 'Vertrag prüfen', values: { [blocks.id]: [t.id] } }, USER), /mit sich selbst/)
    const blockedBy = s.type(TASK)!.fields.find((f) => f.name === 'Blockiert durch')!
    assert.throws(() => s.update(t.id, { values: { [blockedBy.id]: [t.id] } }, USER), /mit sich selbst/)
    assert.equal(s.item(t.id)!.title, 'Vertrag lesen')
  })
})

test('Gelöschte Verknüpfung bleibt beim Speichern stehen, neu verknüpfen lässt sie sich nicht', () => {
  withService((s) => {
    const p = s.create({ type: PROJECT, title: 'Alt' }, USER)
    const t = s.create({ type: TASK, title: 'Aufräumen', values: { project: [p.id] } }, USER)
    const bernd = s.create({ type: PERSON, title: 'Bernd Klein' }, USER)
    s.remove(p.id, USER)
    s.remove(bernd.id, USER)
    // Die Oberfläche schickt den alten Wert mit, wenn sich ein anderes Feld ändert
    s.update(t.id, { values: { project: [p.id], priority: 'high' } }, USER)
    assert.deepEqual(s.item(t.id)!.values.project, [p.id])
    assert.equal(s.item(t.id)!.values.priority, 'high')
    assert.throws(() => s.update(t.id, { values: { assignee: [bernd.id] } }, USER), /gelöscht/)
    assert.throws(() => s.create({ type: TASK, title: 'Neu', values: { project: [p.id] } }, USER), /gelöscht/)
  })
})

test('Status leeren gibt die erste offene Option, das Brett zeigt Einträge ohne Status als offen', () => {
  withService((s) => {
    const t = s.create({ type: TASK, title: 'Entwurf', values: { status: 'doing' } }, USER)
    s.update(t.id, { values: { status: null } }, USER)
    assert.equal(s.item(t.id)!.values.status, 'open')
    // Einträge von vor dem Status-Feld haben keinen Wert
    const [db] = s.typeOp({ op: 'createType', type: { name: 'Ideen' } }, USER)
    const idea = s.create({ type: db.id, title: 'Idee' }, USER)
    const [withStatus] = s.typeOp({ op: 'addField', type: db.id, field: { name: 'Stand', kind: 'status' } }, USER)
    const sf = withStatus.fields.find((f) => f.kind === 'status')!
    assert.equal(s.item(idea.id)!.values[sf.id], undefined)
    const labels = { none: 'Ohne', due: { overdue: 'Überfällig', today: 'Heute', week: 'Woche', later: 'Später', none: 'Ohne Datum' } }
    const columns = groupItems(src(s), s.type(db.id)!, [s.item(idea.id)!], sf.id, labels, NOW)
    assert.deepEqual(columns.map((c) => [c.label, c.items.length]), [['Offen', 1], ['In Arbeit', 0], ['Erledigt', 0]])
  })
})

test('Zahlen aus dem Eingabefeld in der Sprache der App', () => {
  assert.equal(parseLocalNumber('1.234', 'de'), 1234)
  assert.equal(parseLocalNumber('1.234.567', 'de'), 1234567)
  assert.equal(parseLocalNumber('1,5', 'de'), 1.5)
  assert.equal(parseLocalNumber('1.234,5', 'de'), 1234.5)
  // Kein Tausenderblock: auf Deutsch trotzdem ein Komma
  assert.equal(parseLocalNumber('1.5', 'de'), 1.5)
  assert.equal(parseLocalNumber('1,234', 'en'), 1234)
  assert.equal(parseLocalNumber('1,234.5', 'en'), 1234.5)
  assert.equal(parseLocalNumber('1,5', 'en'), 1.5)
  assert.equal(parseLocalNumber('12,34.5', 'en'), undefined)
  assert.equal(parseLocalNumber('-3', 'de'), -3)
  assert.equal(parseLocalNumber('drei', 'de'), undefined)
  assert.equal(parseLocalNumber('', 'de'), undefined)
})

test('Löschen und Wiederherstellen, gelöschte Datenbank versteckt ihre Einträge', () => {
  withService((s) => {
    const t = s.create({ type: TASK, title: 'Weg damit' }, USER)
    s.remove(t.id, USER)
    assert.equal(s.liveItems().some((x) => x.id === t.id), false)
    s.restore(t.id, USER)
    assert.equal(s.liveItems().some((x) => x.id === t.id), true)
    const [db] = s.typeOp({ op: 'createType', type: { name: 'Ideen' } }, USER)
    s.create({ type: db.id, title: 'Idee' }, USER)
    assert.throws(() => s.typeOp({ op: 'deleteType', id: TASK }, USER), /gehört zu Plenum/)
    s.typeOp({ op: 'deleteType', id: db.id }, USER)
    assert.equal(s.state().items.some((x) => x.title === 'Idee'), false)
    assert.equal(s.state().types.some((x) => x.id === db.id), false)
  })
})

test('Speicher: Protokoll vor dem Stand, nach Absturz nachgespielt, abgerissene Zeile übersprungen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-items-'))
  try {
    let s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
    const a = s.create({ type: TASK, title: 'Eins' }, USER)
    s.flush()
    s.create({ type: TASK, title: 'Zwei' }, agentOrigin('claude-code'))
    s.update(a.id, { values: { status: 'done' } }, USER)
    // Absturz: kein zweiter Stand, dafür eine halbe Zeile am Ende
    appendFileSync(join(dir, 'changes.jsonl'), '{"seq":99,"op":"item.cre')
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
    const titles = s.liveItems().map((x) => x.title).sort()
    assert.deepEqual(titles, ['Eins', 'Zwei'])
    assert.equal(s.item(a.id)!.values.status, 'done')
    assert.equal(s.liveItems().find((x) => x.title === 'Zwei')!.createdBy, 'agent:claude-code')
    // Es geht mit der richtigen Nummer weiter, und die nächste Aktion klebt nicht an der abgerissenen Zeile
    const before = s.lastSeq
    s.create({ type: TASK, title: 'Drei' }, USER)
    assert.equal(s.lastSeq, before + 1)
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
    assert.deepEqual(s.liveItems().map((x) => x.title).sort(), ['Drei', 'Eins', 'Zwei'])
    // Eine Aktion mit mehreren Änderungen (Aufgabe samt Projekt) fällt bei einem Abriss ganz weg
    const p = s.create({ type: PROJECT, title: 'Website' }, USER)
    const t = s.create({ type: TASK, title: 'Texte' }, USER)
    const at = s.lastSeq
    const half = JSON.stringify({ v: ITEMS_VERSION, changes: [
      { seq: at + 1, at: NOW, by: USER, op: 'item.update', id: t.id, item: { ...t, values: { ...t.values, project: [p.id] } } },
      { seq: at + 2, at: NOW, by: USER, op: 'item.update', id: p.id, item: p }
    ] })
    appendFileSync(join(dir, 'changes.jsonl'), half.slice(0, Math.floor(half.length * 0.7)))
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
    assert.deepEqual(s.item(t.id)!.values.project, undefined)
    assert.equal(s.lastSeq, at)
    // Auch eine vollständige Zeile ohne Zeilenende gilt als abgerissen: nie nachgespielt, beim nächsten Start nicht anders
    appendFileSync(join(dir, 'changes.jsonl'), half)
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
    assert.deepEqual(s.item(t.id)!.values.project, undefined)
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW, snapshotDelay: 10_000 })
    assert.equal(s.lastSeq, at)
    s.flush()
    const snap = JSON.parse(readFileSync(join(dir, 'items.json'), 'utf8'))
    assert.equal(snap.format, 'plenum-items')
    assert.equal(snap.version, ITEMS_VERSION)
    assert.equal(snap.seq, s.lastSeq)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Speicher: kaputter Stand fällt auf die Sicherung zurück, neuere Version nur lesen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plenum-items-'))
  try {
    let s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW })
    s.create({ type: TASK, title: 'Bleibt' }, USER)
    s.flush()
    s.create({ type: TASK, title: 'Auch' }, USER)
    s.flush()
    writeFileSync(join(dir, 'items.json'), '{kaputt')
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW })
    assert.deepEqual(s.liveItems().map((x) => x.title).sort(), ['Auch', 'Bleibt'])

    const snap = JSON.parse(readFileSync(join(dir, 'items.json.bak'), 'utf8'))
    writeFileSync(join(dir, 'items.json'), JSON.stringify({ ...snap, version: ITEMS_VERSION + 1, seq: 10_000 }))
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW })
    assert.equal(s.readOnly, true)
    assert.throws(() => s.create({ type: TASK, title: 'Neu' }, USER), /neueren Plenum-Version/)
    // Auch wenn die neuere Version das Format geändert hat: nur lesen, nicht die ältere Sicherung nehmen
    writeFileSync(join(dir, 'items.json'), JSON.stringify({ format: 'plenum-items', version: ITEMS_VERSION + 1, seq: 10_000, data: {} }))
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW })
    assert.equal(s.readOnly, true)
    // Eine neuere Version hat nur ins Protokoll geschrieben (noch kein Stand)
    rmSync(join(dir, 'items.json'))
    rmSync(join(dir, 'items.json.bak'))
    appendFileSync(join(dir, 'changes.jsonl'), JSON.stringify({ v: ITEMS_VERSION + 1, changes: [] }) + '\n')
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW })
    assert.equal(s.readOnly, true)
    // … auch in einem anderen Zeilenformat
    writeFileSync(join(dir, 'changes.jsonl'), JSON.stringify({ v: ITEMS_VERSION + 1, ops: [{ kind: 'neu' }] }) + '\n')
    s = new ItemService({ backend: new FileItemsStore(dir), now: () => NOW })
    assert.equal(s.readOnly, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Heute: überfällig, heute, wartet, in Arbeit, demnächst; fremde Aufgaben nicht', () => {
  withService((s) => {
    const me = s.create({ type: PERSON, title: 'Ich', values: { emails: ['me@example.com'] } }, USER)
    const other = s.create({ type: PERSON, title: 'Jemand', values: { emails: ['x@example.com'] } }, USER)
    const mk = (title: string, values: Record<string, unknown>) => s.create({ type: TASK, title, values: values as Item['values'] }, USER)
    mk('alt', { due: '2026-12-01' })
    mk('heute dringend', { due: 'heute', priority: 'urgent' })
    mk('heute normal', { due: 'heute', priority: 'low', assignee: [me.id] })
    mk('läuft', { status: 'doing' })
    mk('wartet', { waitingFor: [other.id] })
    mk('Freitag', { due: 'Freitag' })
    mk('in drei Wochen', { due: '+21d' })
    mk('fremd', { due: 'heute', assignee: [other.id] })
    mk('fertig', { status: 'done' })
    const sections = todaySections(src(s), [me.id], NOW)
    const titles = (xs: Item[]) => xs.map((x) => x.title)
    assert.deepEqual(titles(sections.overdue), ['alt'])
    assert.deepEqual(titles(sections.today), ['heute dringend', 'heute normal'])
    assert.deepEqual(titles(sections.waiting), ['wartet'])
    assert.deepEqual(titles(sections.active), ['läuft'])
    assert.deepEqual(titles(sections.upcoming), ['Freitag'])
    assert.deepEqual(titles(sections.doneToday), ['fertig'])
  })
})

test('Liste: filtern nach Gruppe und Text, sortieren nach Priorität, gruppieren für das Brett', () => {
  withService((s) => {
    const p = s.create({ type: PROJECT, title: 'Messe' }, USER)
    s.create({ type: TASK, title: 'Stand buchen', values: { priority: 'low', project: [p.id] } }, USER)
    s.create({ type: TASK, title: 'Flyer drucken', values: { priority: 'urgent', status: 'doing' } }, USER)
    s.create({ type: TASK, title: 'Hotel', values: { status: 'done' } }, USER)
    const all = s.liveItems().filter((x) => x.type === TASK)
    const open = all.filter((x) => matches(src(s), x, { type: TASK, groups: ['todo', 'active'] }))
    assert.equal(open.length, 2)
    assert.equal(all.filter((x) => matches(src(s), x, { text: 'messe' })).length, 1)
    assert.deepEqual(sortItems(src(s), open, { key: F.priority }).map((x) => x.title), ['Flyer drucken', 'Stand buchen'])
    const labels = { none: 'Ohne', due: { overdue: 'Überfällig', today: 'Heute', week: 'Woche', later: 'Später', none: 'Ohne Datum' } }
    const columns = groupItems(src(s), s.type(TASK)!, all, F.status, labels, NOW)
    assert.deepEqual(columns.map((c) => [c.key, c.items.length]), [['open', 1], ['doing', 1], ['done', 1], ['dropped', 0]])
    const byProject = groupItems(src(s), s.type(TASK)!, all, F.project, labels, NOW)
    assert.deepEqual(byProject.map((c) => c.label), ['Messe', 'Ohne'])
  })
})

test('Schnellerfassung: Datum, Priorität, Projekt und Person aus einer Zeile', () => {
  const q = parseQuick('Angebot an Muster GmbH schicken bis Freitag !! #Website @Anna', NOW)
  assert.equal(q.title, 'Angebot an Muster GmbH schicken')
  assert.equal(q.due, '2026-12-11')
  assert.equal(q.priority, 'urgent')
  assert.equal(q.project, 'Website')
  assert.equal(q.person, 'Anna')
  assert.deepEqual(q.tokens.map((x) => x.text), ['bis Freitag', '!!', '#Website', '@Anna'])
  const r = parseQuick('Rechnung prüfen 24.12. #"Neue Website"', NOW)
  assert.equal(r.title, 'Rechnung prüfen')
  assert.equal(r.due, '2026-12-24')
  assert.equal(r.project, 'Neue Website')
  // Kurzformen von Wochentagen bleiben Wörter, nur das erste #Projekt zählt
  const t = parseQuick('Mo fragen wegen #A und #B', NOW)
  assert.equal(t.due, undefined)
  assert.equal(t.title, 'Mo fragen wegen und #B')
  assert.equal(parseQuick('Bericht nächste Woche', NOW).due, '2026-12-14')
})

test('Herkunft: Mensch, Agent in Plenum, Agent über MCP', () => {
  assert.equal(originLabel(USER), 'Du')
  assert.equal(originLabel(PLENUM_AGENT), 'Agent in Plenum')
  assert.equal(agentOrigin('Claude Code'), 'agent:claude-code')
  assert.equal(originLabel(agentOrigin('claude-code')), 'Claude Code')
  assert.equal(originLabel(agentOrigin('codex-mcp-client')), 'Codex')
  assert.equal(agentOrigin('  '), 'agent:mcp')
  assert.equal(originLabel('agent:my-bot'), 'my-bot')
})
