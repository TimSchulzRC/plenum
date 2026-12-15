import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  agentLink,
  agentPrompt,
  chatTitle,
  cleanTitle,
  claudeCandidates,
  claudeInstallOptions,
  chatUnread,
  contextBlock,
  filesBlock,
  groupAgentChats,
  groupAgentItems,
  parseAgentLink,
  parseAuthStatus,
  parseVersion,
  plenumAllowedTools,
  retitlePrompt,
  safeFileName,
  sdkPermissionMode,
  signInUrl,
  toolLabel,
  toolNeedsPermission,
  titlePrompt,
  type AgentAction,
  type AgentItem,
  type AgentRef
} from '../src/shared/agent.ts'
import { createAppTools, draftMailTool } from '../src/main/agent/app-tools.ts'
import { inProcessServer } from '../src/main/agent/inprocess.ts'
import { McpProtocol } from '../src/main/mcp/protocol.ts'
import type { McpAccount, McpMail } from '../src/main/mcp/tools.ts'
import type { AccountInfo, ChatSummary } from '../src/shared/types.ts'

// ---------- Links und Kontext ----------

test('plenum links round-trip, also with odd ids', () => {
  const link = { kind: 'mail' as const, account: 'tim@firma.de', id: 'AAMk/abc+def==' }
  const href = agentLink(link)
  assert.equal(href, 'plenum://mail/tim%40firma.de/AAMk%2Fabc%2Bdef%3D%3D')
  assert.deepEqual(parseAgentLink(href), link)
  assert.deepEqual(parseAgentLink('plenum://chat/acc-1/19:abc@thread.v2'), { kind: 'chat', account: 'acc-1', id: '19:abc@thread.v2' })
  assert.equal(parseAgentLink('https://example.com'), null)
  assert.equal(parseAgentLink('plenum://event/acc/1'), null)
})

test('context block carries content, links and the open item', () => {
  const mail: AgentRef = { kind: 'mail', accountId: 'acc-1', id: 'm1', title: 'Angebot "Q4"', subtitle: 'Kim Fabrik' }
  const person: AgentRef = { kind: 'person', accountId: 'acc-1', id: '8:orgid:anna', title: 'Anna Berg', subtitle: 'anna@firma.de' }
  const block = contextBlock(
    [
      { ref: mail, content: '{"subject":"Angebot"}' },
      { ref: person },
      { ref: { kind: 'chat', accountId: 'acc-1', id: '19:x', title: 'Team' }, error: 'nicht gefunden' }
    ],
    mail
  )
  assert.match(block, /^<plenum_context>/)
  assert.match(block, /<item kind="mail" account="acc-1" id="m1" title="Angebot &quot;Q4&quot;" subtitle="Kim Fabrik" link="plenum:\/\/mail\/acc-1\/m1" open_in_app="true">/)
  assert.match(block, /\{"subject":"Angebot"\}/)
  assert.match(block, /<item kind="person"[^>]*subtitle="anna@firma.de">\n<\/item>/)
  assert.match(block, /\(not readable: nicht gefunden\)/)
  assert.equal(agentPrompt('Hallo', []), 'Hallo')
  assert.match(agentPrompt('Fasse zusammen', [{ ref: mail }]), /<\/plenum_context>\n\nFasse zusammen$/)
})

test('Dateien des Nutzers stehen mit Pfad vor der Frage', () => {
  const file = { name: 'Preis "liste".pdf', contentType: 'application/pdf', size: 1234, path: '/w/uploads/c1/Preis "liste".pdf' }
  const block = filesBlock([file])
  assert.equal(block, '<attached_files>\n<file name="Preis &quot;liste&quot;.pdf" type="application/pdf" size="1234" path="/w/uploads/c1/Preis &quot;liste&quot;.pdf" />\n</attached_files>')
  assert.equal(filesBlock([]), '')
  assert.equal(agentPrompt('Was steht drin?', [], undefined, [file]), `${block}\n\nWas steht drin?`)
  const mail: AgentRef = { kind: 'mail', accountId: 'a', id: 'm1', title: 'Angebot' }
  assert.match(agentPrompt('Vergleiche', [{ ref: mail, content: '{}' }], undefined, [file]), /<\/plenum_context>\n\n<attached_files>[\s\S]*<\/attached_files>\n\nVergleiche$/)
})

test('safeFileName lässt nur einen Dateinamen ohne Pfad übrig', () => {
  assert.equal(safeFileName('Bericht.pdf'), 'Bericht.pdf')
  assert.equal(safeFileName('../../etc/passwd'), 'passwd')
  assert.equal(safeFileName('C:\\Users\\x\\a:b?.txt'), 'a_b_.txt')
  assert.equal(safeFileName('..'), 'Datei')
  assert.equal(safeFileName('  .versteckt '), 'versteckt')
  assert.equal(safeFileName('a\u0000b.txt'), 'a_b.txt')
  assert.equal(safeFileName(''), 'Datei')
  assert.ok(safeFileName('x'.repeat(300) + '.pdf').endsWith('.pdf'))
  // Grenze in Bytes, nicht in Zeichen: 90 chinesische Zeichen sind 270 Bytes
  const cjk = safeFileName('报'.repeat(90) + '.pdf')
  assert.ok(cjk.endsWith('.pdf'))
  assert.ok(Buffer.byteLength(cjk) <= 200)
  assert.equal(cjk, '报'.repeat(65) + '.pdf')
})

test('chat titles come from the first question or the first reference', () => {
  assert.equal(chatTitle('  Was ist   offen? ', []), 'Was ist offen?')
  assert.equal(chatTitle('', [{ kind: 'mail', accountId: 'a', id: '1', title: 'Rechnung 42' }]), 'Rechnung 42')
  assert.equal(chatTitle('x'.repeat(80), []).length, 59)
})

test('cleanTitle liest den Titel aus der Antwort des Titelmodells', () => {
  assert.equal(cleanTitle('Language: German\nTitle: Rechnung von Contoso prüfen'), 'Rechnung von Contoso prüfen')
  assert.equal(cleanTitle('Language: German\nTitle: "Offene Punkte der Woche."\n'), 'Offene Punkte der Woche')
  assert.equal(cleanTitle('Language: German\nTitel: „Urlaub planen“'), 'Urlaub planen')
  assert.equal(cleanTitle('**Language:** English\n**Title:** Summarize project status'), 'Summarize project status')
  assert.equal(cleanTitle('Title: ' + 'x'.repeat(80))?.length, 59)
  // Ohne Titelzeile hat das Modell die Frage beantwortet
  assert.equal(cleanTitle('Ich kann im Moment nicht auf dein Postfach zugreifen.'), undefined)
  assert.equal(cleanTitle('Language: English'), undefined)
  assert.equal(cleanTitle('  \n '), undefined)
})

test('titlePrompt gibt die Frage und die Bezüge nur mit Titel mit', () => {
  const p = titlePrompt('Fass das zusammen', [{ kind: 'mail', accountId: 'a', id: '1', title: 'Angebot Q1', subtitle: 'Anna' }])
  assert.match(p, /<message>\nFass das zusammen\n<\/message>/)
  assert.match(p, /- mail: Angebot Q1 \(Anna\)/)
  assert.doesNotMatch(titlePrompt('Hallo', []), /referenced_items/)
  assert.match(titlePrompt('Was ist das?', [], ['Rechnung 42.pdf']), /<referenced_items>\n- file: Rechnung 42.pdf\n<\/referenced_items>/)
})

test('retitlePrompt nimmt den Verlauf mit, die letzte Frage als <message>', () => {
  const mail: AgentRef = { kind: 'mail', accountId: 'a', id: '1', title: 'Angebot Q1' }
  const chat: AgentRef = { kind: 'chat', accountId: 'a', id: '2', title: 'Urlaubsplanung', subtitle: 'Ben' }
  const items: AgentItem[] = [
    { kind: 'user', id: 'u1', text: 'Fass das Angebot zusammen', refs: [mail] },
    { kind: 'tool', id: 't1', tool: 'mcp__plenum__read_mail', label: 'Mail gelesen', state: 'done' },
    { kind: 'assistant', id: 'a1', text: 'Das Angebot umfasst ' + 'x'.repeat(1000) },
    { kind: 'user', id: 'u2', text: 'Ganz anderes Thema: Wann ist Ben im Urlaub?', refs: [chat, mail] },
    { kind: 'assistant', id: 'a2', text: 'Ben ist ab Montag weg.' }
  ]
  const p = retitlePrompt(items)!
  assert.match(p, /<conversation>\n<user>Fass das Angebot zusammen<\/user>\n<assistant>Das Angebot umfasst x+ …<\/assistant>\n<\/conversation>/)
  assert.match(p, /<message>\nGanz anderes Thema: Wann ist Ben im Urlaub\?\n<\/message>/)
  // Antworten gekürzt, keine Werkzeugzeilen, die Antwort auf die letzte Frage extra
  assert.ok(!p.includes('x'.repeat(400)))
  assert.doesNotMatch(p, /read_mail/)
  assert.match(p, /<\/message>\n<reply>\nBen ist ab Montag weg\.\n<\/reply>/)
  // Bezüge aller Fragen einmal, der zuletzt genannte zuletzt
  assert.match(p, /<referenced_items>\n- chat: Urlaubsplanung \(Ben\)\n- mail: Angebot Q1\n<\/referenced_items>/)
})

test('retitlePrompt kürzt lange Verläufe vom Anfang her und braucht eine Frage mit Text', () => {
  const items: AgentItem[] = []
  for (let i = 0; i < 40; i++) items.push({ kind: 'user', id: `u${i}`, text: `Frage ${i} ` + 'y'.repeat(900), refs: [] })
  const p = retitlePrompt(items)!
  assert.doesNotMatch(p, /Frage 0 /)
  assert.match(p, /Frage 38 /)
  assert.match(p, /<message>\nFrage 39 /)
  assert.ok(p.length < 14000)
  assert.equal(retitlePrompt([{ kind: 'user', id: 'u', text: ' ', refs: [{ kind: 'mail', accountId: 'a', id: '1', title: 'X' }] }]), undefined)
  assert.equal(retitlePrompt([]), undefined)
})

// ---------- Rückfragen ----------

test('auto is the default mode and maps to the SDK modes', () => {
  assert.equal(sdkPermissionMode('auto'), 'auto')
  assert.equal(sdkPermissionMode('bypass'), 'bypassPermissions')
  assert.equal(sdkPermissionMode('ask'), 'default')
})

test('in ask mode reading runs without asking, changing asks', () => {
  assert.equal(toolNeedsPermission('Read'), false)
  assert.equal(toolNeedsPermission('WebFetch'), false)
  assert.equal(toolNeedsPermission('Bash'), true)
  assert.equal(toolNeedsPermission('Write'), true)
  assert.equal(toolNeedsPermission('mcp__plenum__get_mail'), false)
  assert.equal(toolNeedsPermission('mcp__plenum__draft_mail'), false)
  assert.equal(toolNeedsPermission('mcp__plenum__set_out_of_office'), true)
  assert.equal(toolNeedsPermission('mcp__orbis__create'), true)
})

test('Plenum tools that only read or draft skip approval in every mode', () => {
  assert.deepEqual(plenumAllowedTools(['get_mail', 'draft_mail', 'set_out_of_office']), ['mcp__plenum__get_mail', 'mcp__plenum__draft_mail'])
})

test('tool rows name the action and the key input', () => {
  assert.deepEqual(toolLabel('mcp__plenum__search_mail', { query: 'Rechnung' }), { label: 'Mails durchsucht', detail: 'Rechnung' })
  assert.equal(toolLabel('mcp__orbis__add_update', {}).label, 'Orbis: add update')
  assert.equal(toolLabel('mcp__claude_ai_Docs__search_documents', {}).label, 'Docs: search documents')
  assert.equal(toolLabel('Bash', { command: 'ls' }).detail, 'ls')
})

// ---------- Claude Code ----------

test('auth status, version and sign-in URL from the CLI output', () => {
  assert.deepEqual(parseAuthStatus('{"loggedIn":true,"authMethod":"claude.ai","email":"kim@beispiel.de","orgName":"Beispiel","subscriptionType":"team"}'), {
    loggedIn: true,
    method: 'claude.ai',
    email: 'kim@beispiel.de',
    org: 'Beispiel',
    subscription: 'team'
  })
  assert.deepEqual(parseAuthStatus('{"loggedIn":false}'), { loggedIn: false, method: undefined, email: undefined, org: undefined, subscription: undefined })
  assert.equal(parseAuthStatus('not json'), undefined)
  assert.equal(parseVersion('2.1.340 (Claude Code)'), '2.1.340')
  const out = "Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&client_id=x\nPaste code here if prompted >"
  assert.equal(signInUrl(out), 'https://claude.ai/oauth/authorize?code=true&client_id=x')
  // Fremde Adressen zählen nicht
  assert.equal(signInUrl('visit https://claude.ai.evil.example/login'), undefined)
  assert.equal(signInUrl('visit https://console.anthropic.com/oauth'), 'https://console.anthropic.com/oauth')
})

test('install hint offers the command for the system first', () => {
  const ids = (p: string) => claudeInstallOptions(p).map((o) => o.id)
  assert.deepEqual(ids('darwin'), ['script', 'brew'])
  assert.deepEqual(ids('linux'), ['script'])
  assert.deepEqual(ids('win32'), ['script', 'winget'])
  assert.match(claudeInstallOptions('linux')[0].command, /^curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash$/)
  assert.match(claudeInstallOptions('win32')[0].command, /install\.ps1/)
})

test('claude is searched in PATH first, then the usual folders', () => {
  const list = claudeCandidates('/home/kim', 'linux', '/usr/bin:/opt/x/bin')
  assert.equal(list[0], '/usr/bin/claude')
  assert.equal(list[1], '/opt/x/bin/claude')
  assert.ok(list.includes('/home/kim/.local/bin/claude'))
  assert.ok(list.includes('/opt/homebrew/bin/claude'))
  assert.equal(new Set(list).size, list.length)
})

// ---------- Werkzeuge der App ----------

function account(id: string, upn: string, o: { parentId?: string; chats?: string[]; mails?: string[] } = {}): McpAccount {
  const info: AccountInfo = { id, label: upn, upn, displayName: upn, status: 'ready', unread: 0, teamsUnread: 0, activityUnread: 0, parentId: o.parentId } as AccountInfo
  const chats = (o.chats ?? []).map((c) => ({ id: c, kind: 'group', title: c, members: [] }) as unknown as ChatSummary)
  return {
    id,
    info: () => info,
    chats: () => chats,
    teams: () => [],
    hasMail: () => !!o.mails,
    async mail(mid: string) {
      if (!o.mails?.includes(mid)) throw Object.assign(new Error('ErrorItemNotFound'), { status: 404 })
      return { id: mid, subject: `Betreff ${mid}` } as McpMail
    }
  } as unknown as McpAccount
}

function tools(accounts: McpAccount[], window = true, primary?: string, roots: string[] = []) {
  const actions: AgentAction[] = []
  const list = createAppTools({ accounts: () => accounts, act: (a) => (window ? (actions.push(a), true) : false), primary: () => primary, fileRoots: () => roots })
  const run = (name: string, args: Record<string, unknown>) => list.find((t) => t.name === name)!.run(args)
  return { run, actions }
}

test('draft_mail replies in the account that has the mail', async () => {
  const { run, actions } = tools([account('a1', 'tim@firma.de', { mails: ['m1'] }), account('a2', 'tim@privat.de', { mails: ['m2'] })])
  const res = (await run('draft_mail', { body: 'Danke, passt so.', reply_to_message_id: 'm2', reply_kind: 'replyAll' })) as Record<string, unknown>
  assert.equal(res.account, 'tim@privat.de')
  assert.deepEqual(actions, [{ kind: 'mail-draft', accountId: 'a2', reply: { mailId: 'm2', kind: 'replyAll' }, to: undefined, cc: undefined, markdown: 'Danke, passt so.' }])
})

test('draft_mail for a new mail uses the main account and checks addresses', async () => {
  const { run, actions } = tools([account('g1', 'tim@gast.de', { parentId: 'a1', mails: [] }), account('a1', 'tim@firma.de', { mails: [] })])
  await run('draft_mail', { body: 'Hallo', to: ['kim@beispiel.de'], subject: 'Termin' })
  assert.equal((actions[0] as { accountId: string }).accountId, 'a1')
  await assert.rejects(run('draft_mail', { body: 'Hallo', to: ['Kim Beispiel'] }), /keine E-Mail-Adresse/)
  await assert.rejects(run('draft_mail', { body: 'Hallo' }), /braucht to oder cc/)
})

test('draft_mail for a new mail prefers the main account from the settings', async () => {
  const { run, actions } = tools([account('a1', 'tim@firma.de', { mails: [] }), account('a2', 'tim@privat.de', { mails: [] })], true, 'a2')
  await run('draft_mail', { body: 'Hallo', to: ['kim@beispiel.de'] })
  assert.equal((actions[0] as { accountId: string }).accountId, 'a2')
})

test('draft_mail attaches files from the allowed folders only', async () => {
  const base = mkdtempSync(join(tmpdir(), 'plenum-attach-'))
  try {
    const work = join(base, 'workspace')
    const other = join(base, 'other')
    mkdirSync(work)
    mkdirSync(other)
    mkdirSync(join(work, 'ordner'))
    writeFileSync(join(work, 'Angebot.pdf'), '%PDF-1')
    writeFileSync(join(other, 'geheim.txt'), 'x')
    symlinkSync(join(other, 'geheim.txt'), join(work, 'link.txt'))
    writeFileSync(join(work, 'gross.bin'), Buffer.alloc(3_000_001))
    writeFileSync(join(work, 'leer.txt'), '')
    execFileSync('mkfifo', [join(work, 'pipe')])
    // Eine Wurzel, die selbst ein Link ist, erlaubt nichts
    symlinkSync(other, join(base, 'linked'))
    const { run, actions } = tools([account('a1', 'tim@firma.de', { mails: ['m1'] })], true, undefined, [work])
    const res = (await run('draft_mail', { body: 'Anbei das Angebot.', reply_to_message_id: 'm1', attachments: [join(work, 'Angebot.pdf')] })) as Record<string, unknown>
    assert.deepEqual(res.attachments, ['Angebot.pdf'])
    const a = actions[0] as Extract<AgentAction, { kind: 'mail-draft' }>
    assert.deepEqual(a.files, [{ name: 'Angebot.pdf', contentType: 'application/pdf', size: 6, data: Buffer.from('%PDF-1').toString('base64') }])
    // Außerhalb, auch über einen Link oder .., zu groß, relativ oder fehlend: kein Entwurf
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(other, 'geheim.txt')] }), /Anhänge nur aus/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(work, 'link.txt')] }), /Anhänge nur aus/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [`${work}/../other/geheim.txt`] }), /Anhänge nur aus/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(work, 'gross.bin')] }), /größer als 3 MB/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: ['Angebot.pdf'] }), /absoluten Pfad/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(work, 'fehlt.pdf')] }), /nicht gefunden/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(work, 'ordner')] }), /keine Datei/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(work, 'leer.txt')] }), /leer/)
    await assert.rejects(run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(work, 'pipe')] }), /keine Datei/)
    const viaLink = tools([account('a1', 'tim@firma.de', { mails: [] })], true, undefined, [join(base, 'linked')])
    await assert.rejects(viaLink.run('draft_mail', { body: 'x', to: ['kim@beispiel.de'], attachments: [join(other, 'geheim.txt')] }), /Anhänge nur aus/)
    assert.equal(actions.length, 1)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('draft_mail over the MCP server: tools/list marks it as non-read-only, non-destructive and names only the given attachment folder', async () => {
  const tool = draftMailTool(
    { accounts: () => [account('a1', 'tim@firma.de', { mails: ['m1'] })], act: () => true, fileRoots: () => ['/tmp/Plenum MCP'] },
    { files: 'saved_to aus read_file. Andere Dateien erst nach /tmp/Plenum MCP kopieren.' }
  )
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '0' }, [tool])
  const list = (await protocol.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: { name: string; description: string; annotations: Record<string, boolean> }[] }
  }
  const t = list.result.tools[0]
  assert.equal(t.name, 'draft_mail')
  // Legt einen Entwurf an: nicht nur lesend, aber auch nichts Bestehendes überschrieben
  assert.equal(t.annotations.readOnlyHint, false)
  assert.equal(t.annotations.destructiveHint, false)
  assert.match(t.description, /Andere Dateien erst nach \/tmp\/Plenum MCP kopieren/)
  assert.doesNotMatch(t.description, /Arbeitsordner/)
})

test('draft_chat_message picks the account that knows the chat', async () => {
  const { run, actions } = tools([account('a1', 'tim@firma.de', { chats: ['19:a'] }), account('a2', 'tim@gast.de', { chats: ['19:b'] })])
  await run('draft_chat_message', { conversation_id: '19:b', body: 'Bin gleich da' })
  assert.deepEqual(actions, [{ kind: 'chat-draft', accountId: 'a2', conversationId: '19:b', markdown: 'Bin gleich da' }])
})

test('app tools fail clearly without a window', async () => {
  const { run } = tools([account('a1', 'tim@firma.de', { chats: ['19:a'] })], false)
  await assert.rejects(run('draft_chat_message', { conversation_id: '19:a', body: 'x' }), /kein offenes Fenster/)
})

// ---------- MCP im Prozess ----------

test('the in-process server answers JSON-RPC over the SDK transport', async () => {
  const protocol = new McpProtocol({ name: 'plenum', title: 'Plenum', version: '1.0.0', instructions: '' }, [
    { name: 'ping', title: 'Ping', description: 'Antwortet', inputSchema: { type: 'object', properties: {} }, run: async () => ({ ok: true }) }
  ])
  const server = inProcessServer(protocol)
  const sent: unknown[] = []
  let started = false
  const transport = {
    onmessage: undefined as ((m: unknown) => void) | undefined,
    start: async () => void (started = true),
    send: async (m: unknown) => void sent.push(m),
    close: async () => undefined
  }
  await server.connect(transport)
  assert.ok(started)
  transport.onmessage!({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  transport.onmessage!({ jsonrpc: '2.0', method: 'notifications/initialized' })
  transport.onmessage!({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ping', arguments: {} } })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(sent.length, 2)
  const list = sent.find((m) => (m as { id: number }).id === 1) as { result: { tools: { name: string }[] } }
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['ping']
  )
  const call = sent.find((m) => (m as { id: number }).id === 2) as { result: { content: { text: string }[] } }
  assert.match(call.result.content[0].text, /"ok":\s*true/)
})

test('groupAgentItems folds finished tool calls once something follows them', () => {
  const tool = (id: string, state: 'running' | 'done' | 'error' = 'done'): AgentItem => ({ kind: 'tool', id, tool: 'x', label: id, state })
  const user: AgentItem = { kind: 'user', id: 'u', text: 'q', refs: [] }
  const answer: AgentItem = { kind: 'assistant', id: 'a', text: 'ok' }
  const rows = groupAgentItems([user, tool('t1'), tool('t2', 'error'), answer, tool('t3')])
  assert.deepEqual(
    rows.map((r) => (r.kind === 'tools' ? `tools:${r.items.map((x) => x.id).join('+')}:${r.settled}` : r.kind)),
    ['user', 'tools:t1+t2:true', 'assistant', 'tools:t3:false']
  )
  // Ein Werkzeug läuft noch: offen, auch wenn schon etwas folgt
  const running = groupAgentItems([tool('t1', 'running'), { kind: 'permission', id: 'p', tool: 'x', label: 'p', state: 'pending' }])
  assert.equal(running[0].kind === 'tools' && running[0].settled, false)
})

test('groupAgentChats puts what waits for the user on top, working and done below', () => {
  const c = (id: string, updatedAt: number, x: Partial<import('../src/shared/agent.ts').AgentChatSummary> = {}) => ({ id, title: id, updatedAt, running: false, ...x })
  const chats = [
    c('old', 10),
    c('unread', 20, { seenAt: 15 }),
    c('approval', 5, { running: true, waiting: true }),
    c('busy', 30, { running: true }),
    c('closed', 40, { done: true }),
    c('reopened-run', 50, { done: true, running: true })
  ]
  const g = groupAgentChats(chats)
  assert.deepEqual(g.attention.map((x) => x.id), ['approval', 'unread', 'old'])
  assert.deepEqual(g.working.map((x) => x.id), ['reopened-run', 'busy'])
  assert.deepEqual(g.done.map((x) => x.id), ['closed'])
  // Ohne seenAt gilt ein Chat als gelesen, während er läuft ebenso
  assert.equal(chatUnread(c('a', 20)), false)
  assert.equal(chatUnread(c('b', 20, { seenAt: 10, running: true })), false)
  assert.equal(chatUnread(c('c', 20, { seenAt: 20 })), false)
})

// ---------- Dateien des Nutzers ----------

test('send speichert Dateien im Arbeitsordner, prüft Grenzen und löscht sie mit dem Chat', async () => {
  const { AgentService, agentWorkspace } = await import('../src/main/agent/service.ts')
  const { readFileSync, existsSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'plenum-agent-'))
  try {
    const svc = new AgentService({
      dir,
      tools: [],
      server: () => {
        throw new Error('kein Server im Test')
      },
      settings: () => ({}),
      emitStatus: () => undefined,
      emitChats: () => undefined,
      emitItem: () => undefined,
      openExternal: () => undefined,
      log: () => undefined
    })
    const up = (name: string, text: string) => ({ name, contentType: 'text/plain', size: 1, data: Buffer.from(text).toString('base64') })
    const store = (svc as unknown as { store(id: string, u: unknown[]): Promise<{ name: string; path: string; size: number }[]> }).store.bind(svc)
    const a = await store('c1', [up('notiz.txt', 'eins'), up('../notiz.txt', 'zwei'), up('NOTIZ.txt', 'drei')])
    assert.deepEqual(a.map((f) => f.name), ['notiz.txt', 'notiz (2).txt', 'NOTIZ (3).txt'])
    for (const f of a) assert.ok(f.path.startsWith(join(agentWorkspace(dir), 'chats', 'c1', 'uploads') + '/'))
    assert.equal(readFileSync(a[1].path, 'utf8'), 'zwei')
    // Zweite Nachricht im selben Chat überschreibt nichts
    const b = await store('c1', [up('notiz.txt', 'vier')])
    assert.equal(b[0].name, 'notiz (4).txt')
    assert.equal(readFileSync(a[0].path, 'utf8'), 'eins')
    // Grenzen gelten auch, wenn die Oberfläche sie umgeht
    await assert.rejects(svc.send(undefined, 'x', [], undefined, Array.from({ length: 11 }, (_, i) => up(`${i}.txt`, 'x'))), /Höchstens 10/)
    await assert.rejects(svc.send(undefined, 'x', [], undefined, [{ name: 'gross.bin', contentType: 'application/octet-stream', size: 1, data: Buffer.alloc(30 * 1024 * 1024 + 1).toString('base64') }]), /größer als 30 MB/)
    svc.delete('c1')
    assert.equal(existsSync(join(agentWorkspace(dir), 'chats', 'c1')), false)
    svc.shutdown()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------- Ordner je Chat ----------

// Zwei gespeicherte Chats mit Sitzung, wie nach einem Neustart
function seedChats(dir: string, chats: { id: string; sessionId: string }[]): void {
  mkdirSync(join(dir, 'chats'), { recursive: true })
  writeFileSync(join(dir, 'chats.json'), JSON.stringify({ chats: chats.map((c, i) => ({ id: c.id, title: c.id, updatedAt: i + 1, running: false })) }))
  for (const c of chats) writeFileSync(join(dir, 'chats', `${c.id}.json`), JSON.stringify({ id: c.id, title: c.id, updatedAt: 1, sessionId: c.sessionId, items: [] }))
}

test('each chat has its own folder; delete removes it, old uploads and the Claude Code session', async () => {
  const { AgentService, agentWorkspace, agentChatFolder } = await import('../src/main/agent/service.ts')
  const { existsSync, readFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'plenum-agent-'))
  const config = mkdtempSync(join(tmpdir(), 'plenum-claude-'))
  const before = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = config
  try {
    const s1 = '11111111-1111-4111-8111-111111111111'
    const s2 = '22222222-2222-4222-8222-222222222222'
    seedChats(dir, [
      { id: 'c1', sessionId: s1 },
      { id: 'c2', sessionId: s2 }
    ])
    const svc = new AgentService({
      dir,
      tools: [],
      server: () => {
        throw new Error('kein Server im Test')
      },
      settings: () => ({}),
      emitStatus: () => undefined,
      emitChats: () => undefined,
      emitItem: () => undefined,
      openExternal: () => undefined,
      log: () => undefined
    })
    // Sitzungen, wie Claude Code sie für den Arbeitsordner ablegt
    // Claude Code löst den Pfad auf (auf macOS liegt /var unter /private/var)
    mkdirSync(agentWorkspace(dir), { recursive: true })
    const project = join(config, 'projects', realpathSync(agentWorkspace(dir)).replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(join(project, s1, 'subagents'), { recursive: true })
    const line = (sid: string) => JSON.stringify({ type: 'user', sessionId: sid, cwd: agentWorkspace(dir), message: { role: 'user', content: 'hi' } }) + '\n'
    writeFileSync(join(project, `${s1}.jsonl`), line(s1))
    writeFileSync(join(project, `${s2}.jsonl`), line(s2))

    // Gleicher Dateiname in zwei Chats landet in zwei Ordnern
    const f1 = svc.folder('c1')!
    const f2 = svc.folder('c2')!
    assert.equal(f1, agentChatFolder(dir, 'c1'))
    assert.notEqual(f1, f2)
    assert.equal(svc.folder('gibt-es-nicht'), null)
    writeFileSync(join(f1, 'Angebot.txt'), 'eins')
    writeFileSync(join(f2, 'Angebot.txt'), 'zwei')
    // Datei aus der Zeit vor den Chat-Ordnern
    mkdirSync(join(agentWorkspace(dir), 'uploads', 'c1'), { recursive: true })
    writeFileSync(join(agentWorkspace(dir), 'uploads', 'c1', 'alt.txt'), 'alt')

    svc.delete('c1')
    assert.equal(existsSync(f1), false)
    assert.equal(existsSync(join(agentWorkspace(dir), 'uploads', 'c1')), false)
    assert.equal(readFileSync(join(f2, 'Angebot.txt'), 'utf8'), 'zwei')
    // Die Sitzung verschwindet asynchron, die des anderen Chats bleibt. deleted.json geht erst danach weg.
    for (let i = 0; i < 100 && existsSync(join(dir, 'deleted.json')); i++) await new Promise((r) => setTimeout(r, 20))
    assert.equal(existsSync(join(project, `${s1}.jsonl`)), false)
    assert.equal(existsSync(join(project, s1)), false)
    assert.equal(existsSync(join(project, `${s2}.jsonl`)), true)
    assert.equal(existsSync(join(dir, 'deleted.json')), false)
    svc.shutdown()

    // Beendet sich Plenum, bevor das Löschen fertig ist, räumt der nächste Start auf
    const s3 = '33333333-3333-4333-8333-333333333333'
    const f3 = agentChatFolder(dir, 'c3')
    mkdirSync(f3, { recursive: true })
    writeFileSync(join(project, `${s3}.jsonl`), line(s3))
    writeFileSync(join(dir, 'deleted.json'), JSON.stringify([{ id: 'c3', sessionId: s3 }]))
    const next = new AgentService({ dir, tools: [], server: () => { throw new Error('kein Server im Test') }, settings: () => ({}), emitStatus: () => undefined, emitChats: () => undefined, emitItem: () => undefined, openExternal: () => undefined, log: () => undefined })
    for (let i = 0; i < 100 && existsSync(join(dir, 'deleted.json')); i++) await new Promise((r) => setTimeout(r, 20))
    assert.equal(existsSync(f3), false)
    assert.equal(existsSync(join(project, `${s3}.jsonl`)), false)
    assert.equal(existsSync(f2), true)
    assert.equal(existsSync(join(dir, 'deleted.json')), false)
    next.shutdown()
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
    rmSync(dir, { recursive: true, force: true })
    rmSync(config, { recursive: true, force: true })
  }
})

test('a chat deleted while send loads its references starts no session', async () => {
  const { AgentService } = await import('../src/main/agent/service.ts')
  const dir = mkdtempSync(join(tmpdir(), 'plenum-agent-'))
  try {
    let started = 0
    const svc = new AgentService({
      dir,
      // Der Nutzer löscht den Chat, während get_mail lädt
      tools: [{ name: 'get_mail', description: '', inputSchema: { type: 'object' }, run: async () => { for (const c of svc.list()) svc.delete(c.id); return { content: [{ type: 'text', text: 'mail' }] } } }] as never,
      server: () => {
        started++
        throw new Error('kein Server im Test')
      },
      settings: () => ({}),
      emitStatus: () => undefined,
      emitChats: () => undefined,
      emitItem: () => undefined,
      openExternal: () => undefined,
      log: () => undefined
    })
    ;(svc as unknown as { getStatus(): Promise<unknown> }).getStatus = async () => ({ cli: { found: true, path: '/bin/false' } })
    await assert.rejects(svc.send(undefined, 'Antworte', [{ kind: 'mail', id: 'm1', accountId: 'a1', title: 'Mail' }]), /gibt es nicht mehr/)
    assert.equal(started, 0)
    assert.deepEqual(svc.list(), [])
    svc.shutdown()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a session whose start fails counts as ended', async () => {
  const { AgentSession } = await import('../src/main/agent/session.ts')
  const s = new AgentSession({ cliPath: '/bin/false', cwd: tmpdir(), env: {}, systemPrompt: '', server: {} as never, permissionMode: 'auto', allowedTools: [], onItem: () => undefined, onSessionId: () => undefined, onIdle: () => undefined, onClose: () => undefined, log: () => undefined })
  // Wie ein synchroner Fehler beim Start (spawn E2BIG)
  ;(s as unknown as { begin(): void }).begin = () => {
    throw new Error('spawn E2BIG')
  }
  assert.throws(() => s.start(), /E2BIG/)
  assert.equal(s.alive, false)
  assert.equal(await Promise.race([s.finished.then(() => 'ended'), new Promise((r) => setTimeout(() => r('pending'), 200))]), 'ended')
})

test('a person reference brings the history with that person across all sources', async () => {
  const { AgentService, AGENT_INSTRUCTIONS } = await import('../src/main/agent/service.ts')
  const dir = mkdtempSync(join(tmpdir(), 'plenum-agent-'))
  try {
    const seen: Record<string, unknown>[] = []
    const svc = new AgentService({
      dir,
      tools: [{ name: 'get_person_timeline', description: '', inputSchema: { type: 'object' }, run: async (args: Record<string, unknown>) => (seen.push(args), { content: [{ type: 'text', text: 'Verlauf mit Anna' }] }) }] as never,
      server: () => {
        throw new Error('kein Server im Test')
      },
      settings: () => ({}),
      emitStatus: () => undefined,
      emitChats: () => undefined,
      emitItem: () => undefined,
      openExternal: () => undefined,
      log: () => undefined
    })
    const resolve = (svc as unknown as { resolve(refs: AgentRef[]): Promise<{ content?: string }[]> }).resolve.bind(svc)
    const [r] = await resolve([{ kind: 'person', accountId: 'acc-1', id: '8:orgid:anna', title: 'Anna Berg', subtitle: 'anna@firma.de' }])
    assert.equal(r.content, 'Verlauf mit Anna')
    assert.deepEqual(seen, [{ person: '8:orgid:anna', limit: 40 }])
    // Und die Regel, vor einer offenen Aufgabe nachzusehen, was danach kam
    assert.match(AGENT_INSTRUCTIONS, /get_person_timeline .*since set to the time of the source/)
    svc.shutdown()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the system prompt names the chat folder', async () => {
  const { chatFolderInstruction, AGENT_INSTRUCTIONS } = await import('../src/main/agent/service.ts')
  assert.match(chatFolderInstruction('/w/chats/c1'), /This chat's folder is \/w\/chats\/c1\./)
  assert.match(AGENT_INSTRUCTIONS, /goes in this chat's folder/)
  assert.doesNotMatch(AGENT_INSTRUCTIONS, /goes in your working directory/)
})

test('pruneOld removes only what was not created or changed within the limit', async () => {
  const { pruneOld } = await import('../src/main/mcp/prune.ts')
  const { existsSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'plenum-prune-'))
  try {
    mkdirSync(join(dir, 'datei-abc'))
    writeFileSync(join(dir, 'datei-abc', 'Preisliste.pdf'), 'x')
    writeFileSync(join(dir, 'kopie.txt'), 'y')
    const week = 7 * 24 * 60 * 60_000
    assert.deepEqual(await pruneOld(dir, week), [])
    assert.equal(existsSync(join(dir, 'datei-abc', 'Preisliste.pdf')), true)
    assert.deepEqual((await pruneOld(dir, week, Date.now() + week + 1000)).sort(), ['datei-abc', 'kopie.txt'])
    assert.equal(existsSync(join(dir, 'datei-abc')), false)
    assert.deepEqual(await pruneOld(join(dir, 'fehlt'), week), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
