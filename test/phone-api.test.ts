import assert from 'node:assert/strict'
import { test } from 'node:test'
import { messageHtml, PhoneApi, PhoneFailure, signatureForSend, type PhoneDeps, type PhoneLocalAccount } from '../src/main/phone/api.ts'
import { phoneAccounts, readyAccountKeys } from '../src/main/phone/host.ts'
import type { MailDraftSave, OutlookSignature } from '../src/shared/types.ts'

const AMS = 'https://eu-api.asm.skype.com/v1/objects/0-weu-d1-abc/views/imgo'
const LOGO = 'iVBORw0KGgo='

type Calls = { name: string; args: unknown[] }[]

function fakeMicrosoft(calls: Calls, over: Record<string, unknown> = {}) {
  const rec = (name: string, result: unknown = undefined) => async (...args: unknown[]) => {
    calls.push({ name, args })
    return typeof result === 'function' ? (result as (...a: unknown[]) => unknown)(...args) : result
  }
  return {
    info: () => ({ id: 'l1', label: 'Anna', upn: 'anna@example.com', displayName: 'Anna', tenantName: 'Beispiel', status: 'ready', unread: 2, teamsUnread: 1, activityUnread: 3 }),
    snapshot: () => ({ accountId: 'l1', chats: [{ id: 'c1' }], teams: [], folders: [], people: { '8:orgid:1': { mri: '8:orgid:1', displayName: 'Ben' }, '8:orgid:2': { mri: '8:orgid:2' } }, presence: {}, syncedAt: 5 }),
    getMessages: rec('getMessages', []),
    sendMessage: rec('sendMessage', { id: 'm9' }),
    markRead: rec('markRead'),
    setReaction: rec('setReaction'),
    getActivity: rec('getActivity', []),
    getCallHistory: rec('getCallHistory', []),
    searchPeople: rec('searchPeople', []),
    getCalendars: rec('getCalendars', []),
    getCalendar: rec('getCalendar', []),
    respondToEvent: rec('respondToEvent'),
    getMailFolders: rec('getMailFolders', []),
    listMail: rec('listMail', { items: [{ id: 'x', accountId: 'l1', subject: 'Hallo' }], next: 'n2' }),
    getMail: rec('getMail', { id: 'x', accountId: 'l1', bodyType: 'html', body: '<img src="cid:logo@1">', inlineImages: {} }),
    getMailImageIndex: rec('getMailImageIndex', { a1: 'logo@1', a2: 'doc@1' }),
    mailImage: rec('mailImage', (_id: unknown, cid: unknown) => (cid === 'logo@1' ? { cid, type: 'image/png', data: new Uint8Array([1, 2, 3]) } : { cid, type: 'application/pdf', data: new Uint8Array([9]) })),
    setMailRead: rec('setMailRead'),
    setMailFlag: rec('setMailFlag'),
    archiveMail: rec('archiveMail'),
    deleteMail: rec('deleteMail'),
    saveMailDraft: rec('saveMailDraft', { id: 'draft-1', added: {} }),
    sendMailDraft: rec('sendMailDraft'),
    ...over
  }
}

function fakeICloud(calls: Calls) {
  return {
    info: () => ({ id: 'i1', kind: 'icloud', label: 'iCloud', appleId: 'anna@icloud.example', status: 'ready', unread: 4, teamsUnread: 0, activityUnread: 0 }),
    getCalendars: async () => [],
    getCalendar: async (...args: unknown[]) => {
      calls.push({ name: 'icloud.getCalendar', args })
      return []
    },
    getMailFolders: async () => [],
    listMail: async () => ({ items: [] }),
    getMail: async () => ({ id: 'y', bodyType: 'text', body: 'hi', inlineImages: {} }),
    getMailImageIndex: async () => ({}),
    mailImage: async () => undefined,
    setMailRead: async () => undefined,
    setMailFlag: async () => undefined,
    archiveMail: async () => undefined,
    deleteMail: async () => undefined
  }
}

const LOCAL: PhoneLocalAccount[] = [
  { key: 'ms:anna@example.com', localId: 'l1', kind: 'microsoft' },
  { key: 'ms:anna@example.com:t2', localId: 'g1', kind: 'microsoft', parentKey: 'ms:anna@example.com' },
  { key: 'icloud:anna@icloud.example', localId: 'i1', kind: 'icloud' }
]

function setup(opts: { ms?: Record<string, unknown>; signature?: OutlookSignature; guest?: Record<string, unknown> } = {}) {
  const calls: Calls = []
  const ms = fakeMicrosoft(calls, opts.ms)
  const guest = fakeMicrosoft(calls, { info: () => ({ ...ms.info(), id: 'g1', tenantName: 'Gast', status: 'login-required' }), ...opts.guest })
  const ic = fakeICloud(calls)
  const deps: PhoneDeps = {
    accounts: () => LOCAL,
    microsoft: (id) => ({ l1: ms, g1: guest })[id] as never,
    icloud: (id) => (id === 'i1' ? (ic as never) : undefined),
    photo: async (id, mri) => {
      calls.push({ name: 'photo', args: [id, mri] })
      return { type: 'image/jpeg', base64: 'AA==' }
    },
    amsImage: async (id, url) => {
      calls.push({ name: 'amsImage', args: [id, url] })
      return null
    },
    signature: async (id, reply) => {
      calls.push({ name: 'signature', args: [id, reply] })
      return opts.signature
    },
    log: { warn: () => undefined }
  }
  return { api: new PhoneApi(deps), calls }
}

async function failure(p: Promise<unknown>): Promise<PhoneFailure> {
  try {
    await p
  } catch (e) {
    assert.ok(e instanceof PhoneFailure, `kein PhoneFailure: ${(e as Error).message}`)
    return e
  }
  assert.fail('kein Fehler')
}

const A = 'ms:anna@example.com'

test('Konten: Schlüssel statt lokaler IDs, Gastmandant ohne Postfach, iCloud ohne Chats', async () => {
  const { api } = setup()
  const list = (await api.run('accounts', undefined, {})) as { key: string; kind: string; label: string; chats: boolean; mail: boolean; parentKey?: string; status: string; unread: number }[]
  assert.deepEqual(
    list.map((a) => [a.key, a.kind, a.label, a.chats, a.mail, a.parentKey, a.status]),
    [
      [A, 'microsoft', 'anna@example.com', true, true, undefined, 'ready'],
      ['ms:anna@example.com:t2', 'microsoft', 'anna@example.com', true, false, A, 'login-required'],
      ['icloud:anna@icloud.example', 'icloud', 'anna@icloud.example', false, true, undefined, 'ready']
    ]
  )
  assert.ok(list.every((a) => !('localId' in a) && !('id' in a)))
})

test('Konten: Schlüssel wie bei Plenum Sync, doppelte Gastmandanten nicht', () => {
  const ms = new Map<string, unknown>([
    ['l1', { isDuplicate: false, record: { id: 'l1', upn: 'Anna@Example.com', homeTenantId: 'home' }, engine: { status: 'ready' } }],
    ['g1', { isDuplicate: false, record: { id: 'g1', parentId: 'l1', tenantId: 'T2' }, engine: { status: 'connecting' } }],
    ['g2', { isDuplicate: true, record: { id: 'g2', parentId: 'l1', tenantId: 'home' }, engine: { status: 'ready' } }],
    ['neu', { isDuplicate: false, record: { id: 'neu' }, engine: { status: 'login-required' } }]
  ])
  const ic = new Map<string, unknown>([['i1', { record: { id: 'i1', appleId: 'Anna@iCloud.example' }, status: 'ready' }]])
  const host = { microsoft: () => ms as never, icloud: () => ic as never }
  assert.deepEqual(phoneAccounts(host), [
    { key: 'ms:anna@example.com', localId: 'l1', kind: 'microsoft', parentKey: undefined },
    { key: 'ms:anna@example.com:t2', localId: 'g1', kind: 'microsoft', parentKey: 'ms:anna@example.com' },
    { key: 'icloud:anna@icloud.example', localId: 'i1', kind: 'icloud', parentKey: undefined }
  ])
  assert.deepEqual(readyAccountKeys(host), ['icloud:anna@icloud.example', 'ms:anna@example.com'])
})

test('Konto unbekannt oder nicht angemeldet: account-unavailable', async () => {
  const { api } = setup()
  assert.equal((await failure(api.run('chats', undefined, { account: 'ms:fremd@example.com' }))).code, 'account-unavailable')
  assert.equal((await failure(api.run('chats', undefined, { account: 'ms:anna@example.com:t2' }))).code, 'account-unavailable')
  // Ohne Konto
  assert.equal((await failure(api.run('chats', undefined, {}))).code, 'invalid')
})

test('Argumente: Methode, Typen und Längen werden geprüft', async () => {
  const { api, calls } = setup()
  assert.equal((await failure(api.run('deleteEverything', A, {}))).code, 'invalid')
  assert.equal((await failure(api.run('messages', A, { account: A }))).code, 'invalid')
  assert.equal((await failure(api.run('messages', A, { account: A, conversationId: 42 }))).code, 'invalid')
  assert.equal((await failure(api.run('messages', A, { account: A, conversationId: 'c'.repeat(501) }))).code, 'invalid')
  assert.equal((await failure(api.run('messages', A, { account: A, conversationId: 'c1', before: 'gestern' }))).code, 'invalid')
  assert.equal((await failure(api.run('setReaction', A, { account: A, conversationId: 'c1', messageId: 'm1', key: 'like', on: 'ja' }))).code, 'invalid')
  assert.equal((await failure(api.run('calendar', A, { account: A, start: 10, end: 5 }))).code, 'invalid')
  assert.equal((await failure(api.run('respondToEvent', A, { account: A, eventId: 'e1', response: { reply: 'maybe', sendResponse: true } }))).code, 'invalid')
  assert.equal((await failure(api.run('chats', A, 'kein Objekt'))).code, 'invalid')
  // Der Server hat für ein anderes Konto verteilt als in den Argumenten steht
  assert.equal((await failure(api.run('chats', 'icloud:anna@icloud.example', { account: A }))).code, 'invalid')
  assert.equal(calls.length, 0)
  await api.run('messages', A, { account: A, conversationId: 'c1', before: 123 })
  assert.deepEqual(calls.at(-1), { name: 'getMessages', args: ['c1', 123] })
})

test('Chats: Namen der Personen aus dem Stand des Kontos', async () => {
  const { api } = setup()
  assert.deepEqual(await api.run('chats', A, { account: A }), { me: undefined, chats: [{ id: 'c1' }], teams: [], folders: [], names: { '8:orgid:1': 'Ben' }, syncedAt: 5 })
})

test('iCloud: keine Chats, kein Senden', async () => {
  const { api } = setup()
  const ic = 'icloud:anna@icloud.example'
  assert.equal((await failure(api.run('chats', ic, { account: ic }))).code, 'invalid')
  const draft = { kind: 'new', to: ['ben@example.com'], cc: [], subject: 'Hi', text: 'Hallo' }
  assert.equal((await failure(api.run('sendMail', ic, { account: ic, draft }))).code, 'invalid')
})

test('sendMessage: Text wird zu Absätzen, HTML darin bleibt Text', async () => {
  const { api, calls } = setup()
  await api.run('sendMessage', A, { account: A, conversationId: 'c1', text: '<b>Hallo</b> & "du"\n\nSiehe https://example.com/a?b=1&c=2', replyToId: 'r1' })
  assert.deepEqual(calls.at(-1), {
    name: 'sendMessage',
    args: [
      'c1',
      '<p>&lt;b&gt;Hallo&lt;/b&gt; &amp; &quot;du&quot;</p><p>&nbsp;</p><p>Siehe <a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a></p>',
      { replyToId: 'r1' }
    ]
  })
  assert.equal(messageHtml('<script>x</script>'), '<p>&lt;script&gt;x&lt;/script&gt;</p>')
  assert.equal((await failure(api.run('sendMessage', A, { account: A, conversationId: 'c1', text: '   ' }))).code, 'invalid')
})

test('Mails: Liste und Mail tragen den Schlüssel, eingebettete Bilder als data:', async () => {
  const { api } = setup()
  const page = (await api.run('mailList', A, { account: A, folderId: 'inbox' })) as { items: { accountId: string }[]; next: string }
  assert.equal(page.items[0].accountId, A)
  assert.equal(page.next, 'n2')
  const mail = (await api.run('mail', A, { account: A, messageId: 'x' })) as { accountId: string; inlineImages: Record<string, string> }
  assert.equal(mail.accountId, A)
  // Nur Bilder, kein PDF als Bild
  assert.deepEqual(mail.inlineImages, { 'logo@1': 'data:image/png;base64,AQID' })
  assert.equal((await failure(api.run('mailFolders', 'ms:anna@example.com:t2', { account: 'ms:anna@example.com:t2' }))).code, 'account-unavailable')
})

test('Fehler von Microsoft: 404 wird not-found, anderes failed', async () => {
  const notFound = Object.assign(new Error('HTTP 404'), { status: 404 })
  const { api } = setup({
    ms: {
      getMail: async () => {
        throw notFound
      },
      getActivity: async () => {
        throw new Error('Drosselung')
      }
    }
  })
  assert.equal((await failure(api.run('mail', A, { account: A, messageId: 'weg' }))).code, 'not-found')
  const e = await failure(api.run('activity', A, { account: A }))
  assert.equal(e.code, 'failed')
  assert.equal(e.message, 'Drosselung')
})

test('Bilder: nur von Teams, Profilbilder nur mit MRI', async () => {
  const { api, calls } = setup()
  assert.equal((await failure(api.run('image', A, { account: A, url: 'https://fremd.example/v1/objects/x/views/imgo' }))).code, 'invalid')
  assert.equal((await failure(api.run('image', A, { account: A, url: 'http://eu-api.asm.skype.com/v1/objects/x/views/imgo' }))).code, 'invalid')
  assert.equal(calls.length, 0)
  assert.equal(await api.run('image', A, { account: A, url: AMS }), null)
  assert.deepEqual(calls.at(-1), { name: 'amsImage', args: ['l1', AMS] })
  assert.equal((await failure(api.run('photo', A, { account: A, mri: 'anna@example.com' }))).code, 'invalid')
  assert.deepEqual(await api.run('photo', A, { account: A, mri: '8:orgid:1' }), { type: 'image/jpeg', base64: 'AA==' })
})

test('Kalender: iCloud über dieselbe Methode, Antwort nur Microsoft', async () => {
  const { api, calls } = setup()
  const ic = 'icloud:anna@icloud.example'
  await api.run('calendar', ic, { account: ic, start: 1, end: 2, calendarIds: ['home'] })
  assert.deepEqual(calls.at(-1), { name: 'icloud.getCalendar', args: [1, 2, ['home']] })
  await api.run('respondToEvent', A, { account: A, eventId: 'e1', response: { reply: 'accept', sendResponse: false, extra: 'x' } })
  assert.deepEqual(calls.at(-1), { name: 'respondToEvent', args: ['e1', { reply: 'accept', sendResponse: false }] })
})

test('sendMail: Entwurf mit Signatur speichern, dann senden', async () => {
  const signature = { name: 'Firma', html: `<html><head><style>p{}</style></head><body><p>Anna</p><img src="data:image/png;base64,${LOGO}"><script>x()</script></body></html>`, text: 'Anna' }
  const { api, calls } = setup({ signature })
  await api.run('sendMail', A, { account: A, draft: { kind: 'reply', source: 'src-1', to: [' ben@example.com '], cc: ['cara@example.com'], subject: 'ignoriert', text: 'Danke!' } })
  assert.deepEqual(calls.find((c) => c.name === 'signature')?.args, ['l1', true])
  const save = calls.find((c) => c.name === 'saveMailDraft')?.args[0] as MailDraftSave
  const sent = signatureForSend(signature)
  assert.ok(sent)
  assert.deepEqual(save, {
    kind: 'reply',
    source: 'src-1',
    to: ['ben@example.com'],
    cc: ['cara@example.com'],
    body: { text: 'Danke!', signature: sent.html },
    add: sent.files,
    remove: []
  })
  assert.match(sent.html, /^<p>Anna<\/p><img src="cid:signatur-1-\w+@te">$/)
  assert.deepEqual(
    sent.files.map((f) => [f.name, f.contentType, f.data, f.key === `sig:${f.contentId}`]),
    [['signatur-1.png', 'image/png', LOGO, true]]
  )
  assert.deepEqual(calls.at(-1), { name: 'sendMailDraft', args: ['draft-1'] })
})

test('sendMail: neue Mail mit Betreff, ohne Signatur, Fehler beim Speichern sendet nicht', async () => {
  const { api, calls } = setup({ ms: {} })
  await api.run('sendMail', A, { account: A, draft: { kind: 'new', to: ['ben@example.com'], cc: [], subject: 'Hallo', text: 'Text' } })
  assert.deepEqual(calls.find((c) => c.name === 'saveMailDraft')?.args[0], {
    kind: 'new',
    to: ['ben@example.com'],
    cc: [],
    subject: 'Hallo',
    body: { text: 'Text' },
    add: [],
    remove: []
  })
  const broken = setup({ ms: { saveMailDraft: async () => ({ id: 'd2', added: {}, error: 'Anhang zu groß' }) } })
  const e = await failure(broken.api.run('sendMail', A, { account: A, draft: { kind: 'new', to: ['ben@example.com'], cc: [], text: 'x' } }))
  assert.equal(e.code, 'failed')
  assert.equal(broken.calls.filter((c) => c.name === 'sendMailDraft').length, 0)
})

test('sendMail: Antwort braucht die Mail und Empfänger, Adressen werden geprüft', async () => {
  const { api, calls } = setup()
  const base = { kind: 'reply', source: 's', to: ['ben@example.com'], cc: [], text: 'x' }
  assert.equal((await failure(api.run('sendMail', A, { account: A, draft: { ...base, source: undefined } }))).code, 'invalid')
  assert.equal((await failure(api.run('sendMail', A, { account: A, draft: { ...base, to: [] } }))).code, 'invalid')
  assert.equal((await failure(api.run('sendMail', A, { account: A, draft: { ...base, to: ['kein adresse'] } }))).code, 'invalid')
  assert.equal((await failure(api.run('sendMail', A, { account: A, draft: { ...base, kind: 'spam' } }))).code, 'invalid')
  assert.equal(calls.filter((c) => c.name === 'saveMailDraft').length, 0)
})

test('Signatur nur als Text: maskiert, Zeilen als <br>', () => {
  assert.deepEqual(signatureForSend({ name: 'x', html: '', text: 'Anna <A&B>\nTel. 1' }), { html: 'Anna &lt;A&amp;B&gt;<br>Tel. 1', files: [] })
  assert.equal(signatureForSend({ name: 'x', html: '<html><body> </body></html>', text: '' }), undefined)
})
