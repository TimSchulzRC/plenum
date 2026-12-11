import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFolder, downloadDriveItem, driveItemAddress, driveSources, entryLocation, graphNext, listDrive, MAX_DOWNLOAD, PartialUpload, PREVIEW_MAX, previewDriveItem, previewKind, readDriveItem, snippetText, TEXT_PREVIEW_MAX, toEntry, uploadToFolder } from '../src/main/engine/drive.ts'
import { GRAPH } from '../src/main/engine/chat-files.ts'
import { ancestorKeys, cachedPage, childFolders, driveKey, expandable, onPageStored, sortEntries, sortedLocation, storePage } from '../src/renderer/src/lib/drive.ts'
import { usageFor } from '../src/main/usage-events.ts'

type Call = { url: string; init?: { method?: string; body?: unknown; headers?: Record<string, string> } }

// Graph-Attrappe: Antwort je Adressanfang, merkt sich alle Aufrufe
function fakeGraph(routes: [string | RegExp, (c: Call) => unknown][]) {
  const calls: Call[] = []
  const graph = async (url: string, init?: Call['init']) => {
    const c = { url, init }
    calls.push(c)
    const hit = routes.find(([p]) => (typeof p === 'string' ? url.startsWith(p) : p.test(url)))
    if (!hit) throw Object.assign(new Error(`unerwartet: ${url}`), { status: 404 })
    return hit[1](c)
  }
  return { graph, calls }
}

const FILE = {
  id: 'F1',
  name: 'Angebot Nord.docx',
  size: 2048,
  file: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  webUrl: 'https://contoso.sharepoint.com/sites/Vertrieb/Freigegebene%20Dokumente/Angebote/Angebot%20Nord.docx',
  lastModifiedDateTime: '2026-12-01T09:30:00Z',
  lastModifiedBy: { user: { displayName: 'Erika Muster' } },
  parentReference: { driveId: 'b!team', path: '/drives/b!team/root:/Angebote' }
}
const FOLDER = { id: 'D1', name: 'Angebote', folder: { childCount: 3 }, parentReference: { driveId: 'b!team' } }

test('Eintrag: Datei und Ordner aus Graph', () => {
  assert.deepEqual(toEntry(FILE), {
    id: 'F1',
    driveId: 'b!team',
    name: 'Angebot Nord.docx',
    folder: false,
    childCount: undefined,
    size: 2048,
    modified: Date.parse('2026-12-01T09:30:00Z'),
    modifiedBy: 'Erika Muster',
    webUrl: FILE.webUrl,
    mimeType: FILE.file.mimeType
  })
  const f = toEntry(FOLDER)!
  assert.equal(f.folder, true)
  assert.equal(f.childCount, 3)
  // Ohne Bibliothek lässt sich nichts öffnen
  assert.equal(toEntry({ id: 'x', name: 'y' }), null)
})

test('Eintrag: Freigegebene Datei liegt in remoteItem einer fremden Bibliothek', () => {
  const e = toEntry(
    {
      id: 'local',
      name: 'Plan.xlsx',
      parentReference: { driveId: 'b!mine' },
      remoteItem: {
        id: 'R9',
        size: 10,
        file: {},
        webUrl: 'https://contoso-my.sharepoint.com/personal/max_contoso_com/Documents/Projekte/Plan.xlsx',
        parentReference: { driveId: 'b!max' },
        shared: { sharedBy: { user: { displayName: 'Max Beispiel' } } }
      }
    },
    true
  )!
  assert.equal(e.id, 'R9')
  assert.equal(e.driveId, 'b!max')
  assert.equal(e.sharedBy, 'Max Beispiel')
  assert.equal(e.location, 'OneDrive › Projekte')
})

test('Eintrag: Notizbuch nur im Browser', () => {
  assert.equal(toEntry({ id: 'n', name: 'Notizen', package: { type: 'oneNote' }, parentReference: { driveId: 'd' } })?.package, true)
})

test('Ort: aus dem Pfad, sonst aus der Web-Adresse', () => {
  assert.equal(entryLocation(FILE), 'Angebote')
  assert.equal(entryLocation({ parentReference: { path: '/drive/root:' } }), 'Meine Dateien')
  assert.equal(entryLocation({ parentReference: { path: '/drives/x/root:/A%20B/C' } }), 'A B › C')
  assert.equal(entryLocation({ webUrl: FILE.webUrl }), 'Vertrieb › Freigegebene Dokumente › Angebote')
  assert.equal(entryLocation({}), undefined)
})

test('Folgeseiten nur von Graph, der Token geht an keine andere Adresse', () => {
  assert.equal(graphNext(`${GRAPH}/me/drive/root/children?$skiptoken=abc`), `${GRAPH}/me/drive/root/children?$skiptoken=abc`)
  assert.equal(graphNext('https://contoso.sharepoint.com/_api/x'), undefined)
  assert.equal(graphNext('https://graph.microsoft.com.evil.example/v1.0/x'), undefined)
  assert.equal(graphNext(42), undefined)
})

test('Meine Dateien: Ordner und Inhalt zugleich, Folgeseite und Ordner zum Hochladen', async () => {
  const { graph, calls } = fakeGraph([
    [`${GRAPH}/me/drive/root/children`, () => ({ value: [FILE, FOLDER], '@odata.nextLink': `${GRAPH}/me/drive/root/children?$skiptoken=2` })],
    [`${GRAPH}/me/drive/root?`, () => ({ id: 'ROOT', name: 'root', webUrl: 'https://contoso-my.sharepoint.com/personal/x/Documents', parentReference: { driveId: 'b!mine' } })]
  ])
  const page = await listDrive(graph, { kind: 'my' })
  assert.equal(page.items.length, 2)
  assert.equal(page.next, `${GRAPH}/me/drive/root/children?$skiptoken=2`)
  assert.deepEqual(page.folder, { driveId: 'b!mine', itemId: 'ROOT', name: 'root', webUrl: 'https://contoso-my.sharepoint.com/personal/x/Documents' })
  assert.match(calls.find((c) => c.url.includes('/children'))!.url, /\$top=200/)
})

test('Folgeseite: nur die Liste, fremde Adressen lehnt sie ab', async () => {
  const { graph, calls } = fakeGraph([[`${GRAPH}/me/drive/root/children?$skiptoken=2`, () => ({ value: [FOLDER] })]])
  const page = await listDrive(graph, { kind: 'my' }, `${GRAPH}/me/drive/root/children?$skiptoken=2`)
  assert.deepEqual(page.items.map((e) => e.id), ['D1'])
  assert.equal(page.folder, undefined)
  await assert.rejects(listDrive(graph, { kind: 'my' }, 'https://evil.example/x'))
  assert.equal(calls.length, 1)
})

test('Ordner in einer Bibliothek, auch deren Wurzel', async () => {
  const { graph, calls } = fakeGraph([[/./, () => ({ value: [], id: 'X', parentReference: { driveId: 'b!d' } })]])
  await listDrive(graph, { kind: 'folder', driveId: 'b!d', itemId: 'I/1' })
  assert.ok(calls.some((c) => c.url.startsWith(`${GRAPH}/drives/b!d/items/I%2F1/children?`)))
  calls.length = 0
  await listDrive(graph, { kind: 'folder', driveId: 'b!d', itemId: 'root' })
  assert.ok(calls.some((c) => c.url.startsWith(`${GRAPH}/drives/b!d/root/children?`)))
})

test('Kanal: Dateiordner über die Gruppe des Teams, ohne Gruppe ein Fehler', async () => {
  const { graph, calls } = fakeGraph([
    [`${GRAPH}/teams/group-1/channels/19%3Aabc%40thread.tacv2/filesFolder`, () => ({ id: 'CF', name: 'Allgemein', webUrl: 'https://contoso.sharepoint.com/sites/T/Allgemein', parentReference: { driveId: 'b!team' } })],
    [`${GRAPH}/drives/b!team/items/CF/children`, () => ({ value: [FILE] })]
  ])
  const page = await listDrive(graph, { kind: 'channel', channelId: '19:abc@thread.tacv2' }, undefined, (c) => (c === '19:abc@thread.tacv2' ? 'group-1' : undefined))
  assert.deepEqual(page.folder, { driveId: 'b!team', itemId: 'CF', name: 'Allgemein', webUrl: 'https://contoso.sharepoint.com/sites/T/Allgemein' })
  assert.equal(page.items[0].name, 'Angebot Nord.docx')
  // Der Ordner kam schon mit filesFolder, kein zweiter Abruf
  assert.equal(calls.length, 2)
  await assert.rejects(listDrive(graph, { kind: 'channel', channelId: 'unbekannt' }, undefined, () => undefined))
})

test('Team: Bibliothek der Gruppe', async () => {
  const { graph, calls } = fakeGraph([[/./, () => ({ value: [], id: 'R', parentReference: { driveId: 'b!g' } })]])
  await listDrive(graph, { kind: 'group', groupId: 'g-1' })
  assert.ok(calls.some((c) => c.url.startsWith(`${GRAPH}/groups/g-1/drive/root/children?`)))
})

test('Website: eine Bibliothek gleich öffnen, mehrere als Ordner zeigen', async () => {
  const one = fakeGraph([
    [`${GRAPH}/sites/s1/drives`, () => ({ value: [{ id: 'b!only', name: 'Dokumente' }] })],
    [`${GRAPH}/drives/b!only/root`, () => ({ value: [FILE], id: 'R', parentReference: { driveId: 'b!only' } })]
  ])
  const p1 = await listDrive(one.graph, { kind: 'site', siteId: 's1' })
  assert.equal(p1.folder?.driveId, 'b!only')
  const many = fakeGraph([[`${GRAPH}/sites/s2/drives`, () => ({ value: [{ id: 'b!a', name: 'Dokumente' }, { id: 'b!b', name: 'Vorlagen', webUrl: 'https://x.sharepoint.com/sites/s/Vorlagen' }] })]])
  const p2 = await listDrive(many.graph, { kind: 'site', siteId: 's2' })
  assert.deepEqual(
    p2.items.map((e) => [e.driveId, e.id, e.folder]),
    [
      ['b!a', 'root', true],
      ['b!b', 'root', true]
    ]
  )
  assert.equal(p2.folder, undefined)
})

test('Zuletzt verwendet und freigegeben: mit Ort', async () => {
  const { graph } = fakeGraph([[`${GRAPH}/me/drive/`, () => ({ value: [FILE] })]])
  assert.equal((await listDrive(graph, { kind: 'recent' })).items[0].location, 'Angebote')
  assert.equal((await listDrive(graph, { kind: 'shared' })).items[0].location, 'Angebote')
})

test('Suche: Fundstelle aus Microsoft Search als Klartext', async () => {
  const summary = 'Lieferung bis <c0>Ende</c0> März<ddd/>Preis &amp; Menge &lt;fest&gt;'
  const { graph } = fakeGraph([
    [`${GRAPH}/search/query`, () => ({ value: [{ hitsContainers: [{ hits: [{ resource: FILE, summary }, { resource: FOLDER }] }] }] })]
  ])
  const p = await listDrive(graph, { kind: 'search', query: 'Ende' })
  assert.equal(p.items[0].snippet, 'Lieferung bis Ende März … Preis & Menge <fest>')
  assert.equal(p.items[1].snippet, undefined)
  assert.equal(snippetText(''), undefined)
  assert.equal(snippetText(42), undefined)
})

test('Suche: Ordner und Notizbücher, die Microsoft Search als Datei liefert, per $batch erkennen', async () => {
  const at = (id: string, extra: object) => ({ id, parentReference: { driveId: 'b!x' }, file: {}, ...extra })
  const { graph, calls } = fakeGraph([
    [
      `${GRAPH}/search/query`,
      () => ({
        value: [
          {
            hitsContainers: [
              {
                hits: [
                  { resource: at('d', { name: 'Angebote 2026', size: 0 }) },
                  { resource: at('f', { name: 'Angebot.docx', size: 0 }) },
                  { resource: at('n', { name: 'Notizen' }) },
                  { resource: at('g', { name: 'LIESMICH', size: 0 }) },
                  { resource: at('h', { name: 'Makefile', size: 12 }) }
                ]
              }
            ]
          }
        ]
      })
    ],
    [
      `${GRAPH}/$batch`,
      () => ({
        responses: [
          { id: '0', status: 200, body: { id: 'd', folder: { childCount: 4 } } },
          { id: '2', status: 200, body: { id: 'n', package: { type: 'oneNote' } } },
          { id: '3', status: 200, body: { id: 'g' } }
        ]
      })
    ]
  ])
  const p = await listDrive(graph, { kind: 'search', query: 'x' })
  assert.deepEqual(
    p.items.map((e) => [e.id, e.folder, e.package ?? false, e.childCount]),
    [
      ['d', true, false, 4],
      ['f', false, false, undefined],
      ['n', false, true, undefined],
      ['g', false, false, undefined],
      ['h', false, false, undefined]
    ]
  )
  // Nur die unklaren Treffer, in einer Anfrage
  const batch = calls.filter((c) => c.url === `${GRAPH}/$batch`)
  assert.equal(batch.length, 1)
  assert.deepEqual(
    (batch[0].init?.body as any).requests.map((r: any) => r.url),
    ['/drives/b!x/items/d?$select=id,folder,package', '/drives/b!x/items/n?$select=id,folder,package', '/drives/b!x/items/g?$select=id,folder,package']
  )
})

test('Suche: Microsoft Search mit Versatz, sonst nur das eigene OneDrive', async () => {
  const { graph, calls } = fakeGraph([
    [`${GRAPH}/search/query`, () => ({ value: [{ hitsContainers: [{ hits: [{ resource: FILE }], moreResultsAvailable: true }] }] })]
  ])
  const p = await listDrive(graph, { kind: 'search', query: 'Angebot' })
  assert.equal(p.items[0].id, 'F1')
  assert.equal(p.next, 'search:50')
  const body = calls[0].init?.body as any
  assert.deepEqual(body.requests[0], { entityTypes: ['driveItem'], query: { queryString: 'Angebot' }, from: 0, size: 50 })
  await listDrive(graph, { kind: 'search', query: 'Angebot' }, p.next)
  assert.equal((calls[1].init?.body as any).requests[0].from, 50)

  const fallback = fakeGraph([
    [`${GRAPH}/search/query`, () => Promise.reject(Object.assign(new Error('graph 400'), { status: 400 }))],
    [`${GRAPH}/me/drive/root/search`, () => ({ value: [FOLDER] })]
  ])
  const f = await listDrive(fallback.graph, { kind: 'search', query: "O'Brien" })
  assert.equal(f.items[0].id, 'D1')
  assert.equal(f.onlyMine, true)
  assert.equal(p.onlyMine, undefined)
  // Drosselung ist kein Grund, auf die Namenssuche auszuweichen
  const throttled = fakeGraph([[`${GRAPH}/search/query`, () => Promise.reject(Object.assign(new Error('graph 429'), { status: 429 }))]])
  await assert.rejects(listDrive(throttled.graph, { kind: 'search', query: 'x' }), (e: any) => e.status === 429)
  assert.equal(throttled.calls.length, 1)
  assert.match(fallback.calls[1].url, /search\(q='O''Brien'\)/)
  // Leere Suche fragt nichts
  const empty = fakeGraph([])
  assert.deepEqual(await listDrive(empty.graph, { kind: 'search', query: '  ' }), { items: [] })
  assert.equal(empty.calls.length, 0)
})

test('Suche: Treffer ohne ID (wie in der Doku von Microsoft) holt ein $batch über Website und Liste', async () => {
  // Form wie im Beispiel „Search files“: kein id im resource
  const hit = (n: number) => ({
    hitId: `FlULeN/ui/${n}`,
    resource: {
      '@odata.type': '#microsoft.graph.driveItem',
      name: `Entwurf ${n}.docx`,
      webUrl: `https://contoso.sharepoint.com/sites/contoso-team/Shared%20Documents/Entwurf%20${n}.docx`,
      parentReference: {
        siteId: 'contoso.sharepoint.com,5724d91f-1111-2222-3333-444455556666,c3ba25dc-1111-2222-3333-444455556666',
        driveId: 'b!site',
        sharepointIds: { listId: 'c61d1892-1111-2222-3333-444455556666', listItemId: String(1000 + n) }
      }
    }
  })
  const { graph, calls } = fakeGraph([
    [`${GRAPH}/search/query`, () => ({ value: [{ hitsContainers: [{ hits: [hit(1), { resource: FILE }, hit(2), { resource: { name: 'ohne alles' } }] }] }] })],
    [
      `${GRAPH}/$batch`,
      (c) => ({
        responses: (c.init?.body as any).requests.map((r: any) => ({
          id: r.id,
          status: r.url.includes('/items/1002/') ? 404 : 200,
          body: { id: `ITEM-${r.url.match(/items\/(\d+)/)![1]}`, name: 'x', parentReference: { driveId: 'b!site' } }
        }))
      })
    ]
  ])
  const p = await listDrive(graph, { kind: 'search', query: 'Entwurf' })
  // Treffer 1 nachgeholt, FILE direkt, Treffer 2 nicht gefunden, der letzte ohne Angaben
  assert.deepEqual(
    p.items.map((e) => e.id),
    ['ITEM-1001', 'F1']
  )
  assert.equal(p.items[0].location, 'contoso-team › Shared Documents')
  const batch = calls.find((c) => c.url === `${GRAPH}/$batch`)!
  assert.deepEqual(
    (batch.init?.body as any).requests.map((r: any) => [r.id, r.method, r.url.split('?')[0]]),
    [
      ['0', 'GET', '/sites/contoso.sharepoint.com,5724d91f-1111-2222-3333-444455556666,c3ba25dc-1111-2222-3333-444455556666/lists/c61d1892-1111-2222-3333-444455556666/items/1001/driveItem'],
      ['2', 'GET', '/sites/contoso.sharepoint.com,5724d91f-1111-2222-3333-444455556666,c3ba25dc-1111-2222-3333-444455556666/lists/c61d1892-1111-2222-3333-444455556666/items/1002/driveItem']
    ]
  )
})

test('Teams und Websites: was fehlt, steht als Fehler daneben', async () => {
  const ok = fakeGraph([
    [`${GRAPH}/me/joinedTeams`, () => ({ value: [{ id: 'g2', displayName: 'Vertrieb' }, { id: 'g1', displayName: 'Einkauf' }] })],
    [`${GRAPH}/sites?search=*`, () => ({ value: [{ id: 's1', displayName: 'Intranet', webUrl: 'https://x.sharepoint.com/sites/intranet' }] })]
  ])
  const s = await driveSources(ok.graph)
  assert.deepEqual(
    s.teams.map((x) => x.name),
    ['Einkauf', 'Vertrieb']
  )
  assert.equal(s.sites[0].webUrl, 'https://x.sharepoint.com/sites/intranet')
  assert.equal(s.error, undefined)
  // Weitere Websites auf Folgeseiten, aber nur von Graph
  const paged = fakeGraph([
    [`${GRAPH}/me/joinedTeams`, () => ({ value: [] })],
    [`${GRAPH}/sites?search=*&$skiptoken=2`, () => ({ value: [{ id: 's2', displayName: 'Zwei' }], '@odata.nextLink': 'https://evil.example/sites' })],
    [`${GRAPH}/sites?search=*`, () => ({ value: [{ id: 's1', displayName: 'Eins' }], '@odata.nextLink': `${GRAPH}/sites?search=*&$skiptoken=2` })]
  ])
  assert.deepEqual(
    (await driveSources(paged.graph)).sites.map((x) => x.id),
    ['s1', 's2']
  )
  assert.equal(paged.calls.length, 3)
  // Scheitert eine Folgeseite, bleiben die schon geladenen Websites
  const broken = fakeGraph([
    [`${GRAPH}/me/joinedTeams`, () => ({ value: [] })],
    [`${GRAPH}/sites?search=*&$skiptoken=2`, () => Promise.reject(Object.assign(new Error('graph 503'), { status: 503 }))],
    [`${GRAPH}/sites?search=*`, () => ({ value: [{ id: 's1', displayName: 'Eins' }], '@odata.nextLink': `${GRAPH}/sites?search=*&$skiptoken=2` })]
  ])
  const b = await driveSources(broken.graph)
  assert.deepEqual(
    b.sites.map((x) => x.id),
    ['s1']
  )
  assert.equal(b.error, 'Nicht alle Websites konnten geladen werden')
  // Teams gescheitert und Websites unvollständig: beides im Fehler
  const both = fakeGraph([
    [`${GRAPH}/sites?search=*&$skiptoken=2`, () => Promise.reject(Object.assign(new Error('graph 503'), { status: 503 }))],
    [`${GRAPH}/sites?search=*`, () => ({ value: [{ id: 's1', displayName: 'Eins' }], '@odata.nextLink': `${GRAPH}/sites?search=*&$skiptoken=2` })]
  ])
  assert.equal((await driveSources(both.graph)).error, 'Teams und Websites konnten nicht geladen werden')
  const half = fakeGraph([[`${GRAPH}/me/joinedTeams`, () => ({ value: [] })]])
  const h = await driveSources(half.graph)
  assert.ok(h.error)
  assert.deepEqual(h.teams, [])
})

test('Download: vorsignierte Adresse ohne Token, Ordner, Notizbücher und große Dateien nicht', async () => {
  const fetched: string[] = []
  const fetchBytes = async (url: string) => (fetched.push(url), new Uint8Array([1, 2, 3]))
  const link = 'https://contoso.sharepoint.com/_layouts/15/download.aspx?UniqueId=abc&tempauth=xyz'
  const { graph } = fakeGraph([
    [`${GRAPH}/drives/d/items/file`, () => ({ name: 'a.pdf', size: 3, file: { mimeType: 'application/pdf' }, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/dir`, () => ({ name: 'x', folder: {} })],
    [`${GRAPH}/drives/d/items/note`, () => ({ name: 'n', package: { type: 'oneNote' } })],
    [`${GRAPH}/drives/d/items/big`, () => ({ name: 'b', size: MAX_DOWNLOAD + 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/plain`, () => ({ name: 'p', size: 1, '@microsoft.graph.downloadUrl': 'http://insecure.example/x' })]
  ])
  const f = await downloadDriveItem(graph, fetchBytes, { driveId: 'd', itemId: 'file' })
  assert.deepEqual(f, { name: 'a.pdf', contentType: 'application/pdf', data: new Uint8Array([1, 2, 3]) })
  assert.deepEqual(fetched, [link])
  for (const id of ['dir', 'note', 'big', 'plain']) await assert.rejects(downloadDriveItem(graph, fetchBytes, { driveId: 'd', itemId: id }))
  assert.equal(fetched.length, 1)
})

test('Vorschau: Art nach Endung, Office-Dateien als PDF, HTML und SVG-Quelltext nie als Seite', () => {
  assert.deepEqual(previewKind('Bericht.PDF'), { kind: 'pdf', mime: 'application/pdf' })
  assert.deepEqual(previewKind('Angebot Nord.docx'), { kind: 'pdf', mime: 'application/pdf', convert: 'pdf' })
  assert.equal(previewKind('Zahlen.xlsx')?.convert, 'pdf')
  assert.equal(previewKind('Folien.pptx')?.convert, 'pdf')
  assert.deepEqual(previewKind('foto.JPG'), { kind: 'image', mime: 'image/jpeg' })
  assert.equal(previewKind('logo.svg')?.kind, 'image')
  assert.equal(previewKind('clip.mp4')?.kind, 'video')
  assert.equal(previewKind('memo.m4a')?.kind, 'audio')
  assert.deepEqual(previewKind('seite.html'), { kind: 'text', mime: 'text/plain' })
  assert.equal(previewKind('notizen.md')?.kind, 'text')
  assert.equal(previewKind('archiv.zip'), null)
  assert.equal(previewKind('ohne-endung'), null)
  assert.equal(previewKind('.pdf'), null)
})

test('Vorschau: direkt geladen, umgewandelt über die Weiterleitung, sonst Grund statt Fehler', async () => {
  const fetched: string[] = []
  const located: string[] = []
  const fetchBytes = async (url: string) => (fetched.push(url), new Uint8Array([7]))
  const link = 'https://contoso.sharepoint.com/_layouts/15/download.aspx?UniqueId=abc&tempauth=xyz'
  const pdfLink = 'https://contoso.sharepoint.com/transform/pdf?tempauth=xyz'
  const locate = async (url: string) => {
    located.push(url)
    if (url.includes('/items/broken/')) throw Object.assign(new Error('graph 406'), { status: 406 })
    if (url.includes('/items/gone/')) throw Object.assign(new Error('graph 404'), { status: 404 })
    return pdfLink
  }
  const { graph } = fakeGraph([
    [`${GRAPH}/drives/d/items/img`, () => ({ name: 'Foto.png', size: 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/doc`, () => ({ name: 'Angebot.docx', size: 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/broken`, () => ({ name: 'Alt.doc', size: 1 })],
    [`${GRAPH}/drives/d/items/gone`, () => ({ name: 'Weg.xlsx', size: 1 })],
    [`${GRAPH}/drives/d/items/zip`, () => ({ name: 'a.zip', size: 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/note`, () => ({ name: 'Notizen', package: { type: 'oneNote' } })],
    [`${GRAPH}/drives/d/items/huge`, () => ({ name: 'film.mp4', size: PREVIEW_MAX + 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/longtext`, () => ({ name: 'log.txt', size: TEXT_PREVIEW_MAX + 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/dir`, () => ({ name: 'x', folder: {} })]
  ])
  assert.deepEqual(await previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'img' }), { kind: 'image', name: 'Foto.png', mime: 'image/png', data: new Uint8Array([7]) })
  assert.deepEqual(fetched, [link])
  assert.deepEqual(located, [])

  // Office: nicht die Datei selbst laden, sondern die umgewandelte, ohne Token über die vorsignierte Adresse
  const doc = await previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'doc' })
  assert.deepEqual(doc, { kind: 'pdf', name: 'Angebot.docx', mime: 'application/pdf', data: new Uint8Array([7]) })
  assert.deepEqual(located, [`${GRAPH}/drives/d/items/doc/content?format=pdf`])
  assert.deepEqual(fetched, [link, pdfLink])

  assert.deepEqual(await previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'broken' }), { kind: 'none', name: 'Alt.doc', reason: 'convert' })
  await assert.rejects(previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'gone' }), (e: any) => e.status === 404)
  assert.deepEqual(await previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'zip' }), { kind: 'none', name: 'a.zip', reason: 'type' })
  assert.deepEqual(await previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'note' }), { kind: 'none', name: 'Notizen', reason: 'type' })
  assert.deepEqual(await previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'huge' }), { kind: 'none', name: 'film.mp4', reason: 'size' })
  assert.deepEqual(await previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'longtext' }), { kind: 'none', name: 'log.txt', reason: 'size' })
  await assert.rejects(previewDriveItem(graph, fetchBytes, locate, { driveId: 'd', itemId: 'dir' }))
  // Nichts davon hat weitere Dateien geladen
  assert.equal(fetched.length, 2)
})

test('Vorschau einer Datei aus einer Nachricht: Graph findet sie über /shares, umgewandelt über ihre Bibliothek', async () => {
  const url = 'https://contoso.sharepoint.com/sites/Vertrieb/Shared%20Documents/General/Angebot Nord.docx'
  // u! und die Adresse in base64url, ohne Füllzeichen
  const share = `u!${Buffer.from(url).toString('base64url')}`
  assert.equal(driveItemAddress({ url }), `${GRAPH}/shares/${share}/driveItem`)
  assert.equal(driveItemAddress({ driveId: 'b!x', itemId: 'F1' }), `${GRAPH}/drives/b!x/items/F1`)
  // Nur SharePoint und OneDrive, sonst ginge eine beliebige Adresse an Graph
  assert.throws(() => driveItemAddress({ url: 'https://evil.example/a.docx' }))
  assert.throws(() => driveItemAddress({ url: 'http://contoso.sharepoint.com/a.docx' }))

  const located: string[] = []
  const fetched: string[] = []
  const link = 'https://contoso.sharepoint.com/_layouts/15/download.aspx?UniqueId=abc&tempauth=xyz'
  const { graph, calls } = fakeGraph([
    [`${GRAPH}/shares/${share}/driveItem`, () => ({ id: 'F7', name: 'Angebot Nord.docx', size: 10, parentReference: { driveId: 'b!team' }, '@microsoft.graph.downloadUrl': link })]
  ])
  const p = await previewDriveItem(
    graph,
    async (u) => (fetched.push(u), new Uint8Array([3])),
    async (u) => (located.push(u), 'https://contoso.sharepoint.com/transform/pdf?tempauth=xyz'),
    { url }
  )
  assert.deepEqual(p, { kind: 'pdf', name: 'Angebot Nord.docx', mime: 'application/pdf', data: new Uint8Array([3]) })
  assert.deepEqual(located, [`${GRAPH}/drives/b!team/items/F7/content?format=pdf`])
  assert.deepEqual(fetched, ['https://contoso.sharepoint.com/transform/pdf?tempauth=xyz'])
  assert.equal(calls.length, 1)

  // Video direkt über die vorsignierte Adresse; ohne Bibliothek lässt sich nichts umwandeln
  const video = fakeGraph([[`${GRAPH}/shares/`, () => ({ id: 'V1', name: 'clip.mp4', size: 5, '@microsoft.graph.downloadUrl': link })]])
  const v = await previewDriveItem(video.graph, async () => new Uint8Array([5]), async () => '', { url: 'https://contoso.sharepoint.com/:v:/s/Vertrieb/EAbc?e=x' })
  assert.deepEqual(v, { kind: 'video', name: 'clip.mp4', mime: 'video/mp4', data: new Uint8Array([5]) })
  const noDrive = fakeGraph([[`${GRAPH}/shares/`, () => ({ id: 'D1', name: 'a.docx', size: 5 })]])
  assert.deepEqual(await previewDriveItem(noDrive.graph, async () => new Uint8Array(), async () => '', { url }), { kind: 'none', name: 'a.docx', reason: 'convert' })

  // Mandant sperrt das Herunterladen von Office-Dateien: Umwandeln antwortet 403, Office im Browser zeigt sie
  // (in der Ansicht „Dateien“ bleibt es ein Fehler)
  const doc = () => ({ id: 'F7', name: 'Angebot Nord.docx', size: 10, parentReference: { driveId: 'b!team' } })
  const office = fakeGraph([[`${GRAPH}/shares/`, doc], [`${GRAPH}/drives/`, doc]])
  const blocked = async () => Promise.reject(Object.assign(new Error('graph 403'), { status: 403 }))
  assert.deepEqual(await previewDriveItem(office.graph, async () => new Uint8Array(), blocked, { url }), { kind: 'none', name: 'Angebot Nord.docx', reason: 'browser' })
  await assert.rejects(previewDriveItem(office.graph, async () => new Uint8Array(), blocked, { driveId: 'b!team', itemId: 'F7' }), (e: any) => e.status === 403)

  // Herunterladen nimmt denselben Weg
  const dl = await downloadDriveItem(graph, async () => new Uint8Array([1]), { url })
  assert.equal(dl.name, 'Angebot Nord.docx')

  // Datei aus einem anderen Mandanten: kein Fehler, sondern ein Grund, damit der Browser sie öffnet.
  // Teams liefert den Pfad mit echten Leerzeichen, auch unter sharepoint.de.
  const denied = () => Promise.reject(Object.assign(new Error('graph 403'), { status: 403 }))
  const foreign = fakeGraph([
    [`${GRAPH}/shares/`, denied],
    [`${GRAPH}/drives/`, denied]
  ])
  const other = 'https://fabrikam.sharepoint.de/sites/Partner/Freigegebene Dokumente/Allgemein/Specs 2.pdf'
  assert.deepEqual(await previewDriveItem(foreign.graph, async () => new Uint8Array(), async () => '', { url: other }), { kind: 'none', name: 'Specs 2.pdf', reason: 'browser' })
  assert.equal(foreign.calls[0].url, `${GRAPH}/shares/u!${Buffer.from(other).toString('base64url')}/driveItem`)
  // In der Ansicht „Dateien“ bleibt es ein Fehler
  await assert.rejects(previewDriveItem(foreign.graph, async () => new Uint8Array(), async () => '', { driveId: 'd', itemId: 'x' }), (e: any) => e.status === 403)

  // Ein Link, der auf einen Ordner zeigt (Ordnername mit Punkt), geht ebenfalls an den Browser
  const folder = fakeGraph([[`${GRAPH}/shares/`, () => ({ id: 'D', name: 'Release 1.0', folder: { childCount: 2 } })]])
  const folderUrl = 'https://contoso.sharepoint.com/sites/Vertrieb/Shared%20Documents/Release%201.0'
  assert.deepEqual(await previewDriveItem(folder.graph, async () => new Uint8Array(), async () => '', { url: folderUrl }), { kind: 'none', name: 'Release 1.0', reason: 'browser' })
})

test('Meine Dateien: Wurzel ohne parentReference bekommt die Bibliothek nachgefragt, Kinder mit remoteItem', async () => {
  const { graph, calls } = fakeGraph([
    [`${GRAPH}/me/drive/root/children`, () => ({ value: [] })],
    [`${GRAPH}/me/drive/root?`, () => ({ id: 'R', name: 'root', webUrl: 'https://contoso-my.sharepoint.com/personal/x/Documents' })],
    [`${GRAPH}/me/drive?`, () => ({ id: 'b!mine' })]
  ])
  const page = await listDrive(graph, { kind: 'my' })
  assert.deepEqual(page.folder, { driveId: 'b!mine', itemId: 'R', name: 'root', webUrl: 'https://contoso-my.sharepoint.com/personal/x/Documents' })
  assert.ok(calls.some((c) => c.url.includes('/children?') && /\$select=[^&]*remoteItem/.test(c.url)))
  // Scheitert die Nachfrage, bleibt die Liste, nur ohne Ordner zum Hochladen
  const down = fakeGraph([
    [`${GRAPH}/me/drive/root/children`, () => ({ value: [{ id: 'x', name: 'a.txt', file: {}, parentReference: { driveId: 'b!mine' } }] })],
    [`${GRAPH}/me/drive/root?`, () => ({ id: 'R', name: 'root' })]
  ])
  const partial = await listDrive(down.graph, { kind: 'my' })
  assert.equal(partial.items.length, 1)
  assert.equal(partial.folder, undefined)
})

test('Hochladen in den gezeigten Ordner, neuer Ordner mit Nummer bei gleichem Namen', async () => {
  const { graph, calls } = fakeGraph([
    // Antwort ohne parentReference wie im Beispiel von Graph, Nachfragen scheitert: Der Upload zählt trotzdem
    [/\/content\?/, () => ({ id: 'N1', name: 'a.txt' })],
    [`${GRAPH}/drives/b!d/items/N1?`, () => {
      throw Object.assign(new Error('graph 503'), { status: 503 })
    }],
    [`${GRAPH}/drives/b!d/items/P/children`, (c) => ({ id: 'NF', name: (c.init?.body as any).name, folder: { childCount: 0 }, parentReference: { driveId: 'b!d' } })]
  ])
  assert.equal(await uploadToFolder(graph, async () => ({}), { driveId: 'b!d', itemId: 'P' }, [{ name: 'a.txt', data: new Uint8Array([1]) }]), 1)
  assert.ok(calls[0].url.startsWith(`${GRAPH}/drives/b!d/items/P:/a.txt:/content`))
  // Scheitert die zweite Datei, sagt der Fehler, dass eine schon oben ist
  let n = 0
  const flaky = async (url: string, init?: Call['init']) => {
    if (url.includes('/content?') && ++n === 2) throw Object.assign(new Error('graph 507'), { status: 507 })
    return graph(url, init)
  }
  const err = await uploadToFolder(flaky, async () => ({}), { driveId: 'b!d', itemId: 'P' }, [
    { name: 'a.txt', data: new Uint8Array([1]) },
    { name: 'b.txt', data: new Uint8Array([2]) }
  ]).catch((e) => e)
  assert.ok(err instanceof PartialUpload)
  assert.equal(err.done, 1)
  n = 1
  // Scheitert schon die erste, bleibt es der Fehler von Graph
  const first = await uploadToFolder(flaky, async () => ({}), { driveId: 'b!d', itemId: 'P' }, [{ name: 'c.txt', data: new Uint8Array([3]) }]).catch((e) => e)
  assert.equal(first.status, 507)
  const made = await createFolder(graph, { driveId: 'b!d', itemId: 'P' }, 'Neu: 2026?')
  assert.equal(made.name, 'Neu_ 2026_')
  const post = calls.find((c) => c.init?.method === 'POST')!
  assert.deepEqual(post.init?.body, { name: 'Neu_ 2026_', folder: {}, '@microsoft.graph.conflictBehavior': 'rename' })
})

test('Liste: Ordner zuerst, Zahlen nach Wert, Suche und Zuletzt in Graph-Reihenfolge', () => {
  const c = new Intl.Collator('de', { numeric: true, sensitivity: 'base' })
  const e = (name: string, folder = false) => ({ id: name, driveId: 'd', name, folder })
  assert.deepEqual(
    sortEntries([e('Datei 10'), e('b', true), e('Datei 2'), e('A', true)], c).map((x) => x.name),
    ['A', 'b', 'Datei 2', 'Datei 10']
  )
  assert.equal(sortedLocation({ kind: 'folder', driveId: 'd', itemId: 'i' }), true)
  assert.equal(sortedLocation({ kind: 'recent' }), false)
  assert.equal(sortedLocation({ kind: 'search', query: 'x' }), false)
  assert.notEqual(driveKey('a', { kind: 'folder', driveId: 'd', itemId: '1' }), driveKey('a', { kind: 'folder', driveId: 'd', itemId: '2' }))
  assert.notEqual(driveKey('a', { kind: 'my' }), driveKey('b', { kind: 'my' }))
})

test('Baum: Unterordner sortiert, Bibliotheken als Ordner, aufklappen nur entlang des Pfads', () => {
  const c = new Intl.Collator('de', { numeric: true, sensitivity: 'base' })
  const items = [
    { id: 'f', driveId: 'd', name: 'Datei.docx', folder: false },
    { id: '10', driveId: 'd', name: 'Projekt 10', folder: true },
    { id: '2', driveId: 'd', name: 'Projekt 2', folder: true },
    { id: 'root', driveId: 'lib', name: 'Dokumente', folder: true }
  ]
  assert.deepEqual(childFolders(items, c), [
    { loc: { kind: 'folder', driveId: 'lib', itemId: 'root' }, name: 'Dokumente' },
    { loc: { kind: 'folder', driveId: 'd', itemId: '2' }, name: 'Projekt 2' },
    { loc: { kind: 'folder', driveId: 'd', itemId: '10' }, name: 'Projekt 10' }
  ])
  assert.equal(expandable({ kind: 'group', groupId: 'g' }), true)
  assert.equal(expandable({ kind: 'recent' }), false)
  assert.equal(expandable({ kind: 'search', query: 'x' }), false)
  const team = { loc: { kind: 'group', groupId: 'g' } as const, name: 'Vertrieb' }
  const sub = { loc: { kind: 'folder', driveId: 'd', itemId: '2' } as const, name: 'Projekt 2' }
  const leaf = { loc: { kind: 'folder', driveId: 'd', itemId: '3' } as const, name: 'Angebote' }
  assert.deepEqual(ancestorKeys('a', [team, sub, leaf]), [driveKey('a', team.loc), driveKey('a', sub.loc)])
  assert.deepEqual(ancestorKeys('a', [team]), [])
  // Aus „Zuletzt verwendet“ geöffnete Ordner stehen nicht im Baum
  assert.deepEqual(ancestorKeys('a', [{ loc: { kind: 'recent' }, name: 'Zuletzt' }, sub]), [])
})

test('Seiten-Cache: Liste und Baum sehen dieselben Seiten', () => {
  const seen: string[] = []
  const off = onPageStored((key, page) => seen.push(`${key}:${page.items.length}`))
  storePage('a|my', { items: [{ id: 'x', driveId: 'd', name: 'x', folder: true }] })
  assert.equal(cachedPage('a|my')?.items.length, 1)
  off()
  storePage('a|my', { items: [] })
  assert.deepEqual(seen, ['a|my:1'])
})

test('Nutzungsdaten: Art des Orts und Anzahlen, nie Namen, Suchbegriffe oder IDs', () => {
  const ctx = { conversationKind: () => undefined }
  const list = usageFor('listDrive', ['acc-1', { kind: 'folder', driveId: 'b!secret', itemId: 'item-9' }], ctx)
  assert.deepEqual(list, { event: 'files_listed', props: { location: 'folder' }, throttleMs: undefined })
  assert.equal(usageFor('listDrive', ['acc-1', { kind: 'my' }, `${GRAPH}/next`], ctx), null)
  const search = usageFor('listDrive', ['acc-1', { kind: 'search', query: 'Gehaltsliste' }], ctx)
  assert.equal(search?.event, 'files_searched')
  assert.ok(search?.throttleMs)
  const up = usageFor('uploadDriveFiles', ['acc-1', { driveId: 'b!secret', itemId: 'P' }, [{ name: 'Vertrag.pdf', contentType: 'application/pdf', data: new Uint8Array() }]], ctx)
  assert.deepEqual(up, { event: 'files_uploaded', props: { count: 1 } })
  assert.deepEqual(usageFor('openDriveItem', ['acc-1', { driveId: 'b!secret', itemId: 'item-9' }, 'download'], ctx), { event: 'file_opened', props: { mode: 'download', from: 'drive' } })
  assert.deepEqual(usageFor('previewDriveItem', ['acc-1', { driveId: 'b!secret', itemId: 'F1' }], ctx), { event: 'file_previewed', props: { from: 'drive' } })
  // Dateien aus Nachrichten: nur woher, nie die Adresse
  const fromChat = usageFor('previewDriveItem', ['acc-1', { url: 'https://contoso.sharepoint.com/sites/Geheim/Shared%20Documents/Vertrag.mp4' }], ctx)
  assert.deepEqual(fromChat, { event: 'file_previewed', props: { from: 'message' } })
  assert.deepEqual(usageFor('openDriveItem', ['acc-1', { url: 'https://contoso.sharepoint.com/:v:/s/Geheim/EAbc' }, 'download'], ctx), { event: 'file_opened', props: { mode: 'download', from: 'message' } })
  assert.deepEqual(usageFor('createDriveFolder', ['acc-1', { driveId: 'b!secret', itemId: 'P' }, 'Geheim'], ctx), { event: 'files_folder_created' })
  assert.doesNotMatch(JSON.stringify([list, search, up, fromChat]), /secret|item-9|Gehalt|Geheim|Vertrag|acc-1/)
})

test('Lesen für den Agenten: Word und PowerPoint als PDF, Tabellen im Original, PDF auf Wunsch', async () => {
  const fetched: string[] = []
  const located: string[] = []
  const fetchBytes = async (url: string) => (fetched.push(url), new Uint8Array([9]))
  const link = 'https://contoso.sharepoint.com/_layouts/15/download.aspx?UniqueId=abc&tempauth=xyz'
  const pdfLink = 'https://contoso.sharepoint.com/transform/pdf?tempauth=xyz'
  const locate = async (url: string) => {
    located.push(url)
    if (url.includes('/items/broken/')) throw Object.assign(new Error('graph 406'), { status: 406 })
    if (url.includes('/items/denied/')) throw Object.assign(new Error('graph 403'), { status: 403 })
    return pdfLink
  }
  const { graph } = fakeGraph([
    [`${GRAPH}/drives/d/items/doc`, () => ({ name: 'Angebot Nord.docx', size: 1, file: { mimeType: 'application/msword' }, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/xls`, () => ({ name: 'Zahlen.xlsx', size: 1, file: { mimeType: 'application/vnd.ms-excel' }, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/broken`, () => ({ name: 'Alt.doc', size: 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/denied`, () => ({ name: 'Geheim.pptx', size: 1, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/txt`, () => ({ name: 'notiz.txt', size: 1, file: { mimeType: 'text/plain' }, '@microsoft.graph.downloadUrl': link })],
    [`${GRAPH}/drives/d/items/dir`, () => ({ name: 'Ordner.docx', folder: {} })],
    [`${GRAPH}/drives/d/items/big`, () => ({ name: 'Aufnahme.mp4', size: MAX_DOWNLOAD + 1, file: { mimeType: 'video/mp4' }, '@microsoft.graph.downloadUrl': link })]
  ])

  // Große Dateien nur, wenn der Aufrufer sie als Strom auf die Platte schreibt (MCP-Server, max Infinity)
  await assert.rejects(readDriveItem(graph, fetchBytes, locate, 'd', 'big', 'auto'), /größer als 250 MB/)
  assert.equal((await readDriveItem(graph, fetchBytes, locate, 'd', 'big', 'auto', Infinity)).name, 'Aufnahme.mp4')
  fetched.length = 0

  assert.deepEqual(await readDriveItem(graph, fetchBytes, locate, 'd', 'doc', 'auto'), {
    name: 'Angebot Nord.pdf',
    contentType: 'application/pdf',
    data: new Uint8Array([9]),
    convertedFrom: 'Angebot Nord.docx'
  })
  assert.deepEqual(located, [`${GRAPH}/drives/d/items/doc/content?format=pdf`])
  assert.deepEqual(fetched, [pdfLink])

  // Tabellen bleiben bei auto im Original, mit pdf umgewandelt
  assert.equal((await readDriveItem(graph, fetchBytes, locate, 'd', 'xls', 'auto')).name, 'Zahlen.xlsx')
  assert.equal((await readDriveItem(graph, fetchBytes, locate, 'd', 'xls', 'pdf')).name, 'Zahlen.pdf')
  assert.equal((await readDriveItem(graph, fetchBytes, locate, 'd', 'doc', 'original')).name, 'Angebot Nord.docx')
  // pdf für Dateien, die Graph nicht umwandelt: das Original
  assert.equal((await readDriveItem(graph, fetchBytes, locate, 'd', 'txt', 'pdf')).contentType, 'text/plain')

  // Scheitert die Umwandlung, liefert auto das Original, pdf den Fehler; fehlende Rechte immer als Fehler
  assert.equal((await readDriveItem(graph, fetchBytes, locate, 'd', 'broken', 'auto')).name, 'Alt.doc')
  await assert.rejects(readDriveItem(graph, fetchBytes, locate, 'd', 'broken', 'pdf'), (e: any) => e.status === 406)
  await assert.rejects(readDriveItem(graph, fetchBytes, locate, 'd', 'denied', 'auto'), (e: any) => e.status === 403)
  await assert.rejects(readDriveItem(graph, fetchBytes, locate, 'd', 'dir', 'auto'))
})
