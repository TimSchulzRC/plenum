// Screenshots for the README: starts the built app with invented example data, no sign-in.
// Needs Linux with xvfb-run and a build (pnpm run build). Writes assets/screenshots/*.png.
// Usage: node scripts/readme-screenshots.mjs [chat,calendar,mail]
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const repo = process.cwd()
const out = join(repo, 'assets/screenshots')
const only = process.argv[2]
const scenes = only ? only.split(',') : ['chat', 'calendar', 'mail']
const PAGE_PORT = 9721
const MAIN_PORT = 9722
const W = 1360
const H = 860
const DATA = mkdtempSync(join(tmpdir(), 'plenum-shots-'))
mkdirSync(out, { recursive: true })
writeFileSync(`${DATA}/accounts.json`, JSON.stringify([{ id: 'ms1', displayName: 'Maya Lindholm', upn: 'maya@contoso.example', createdAt: 1 }]))
writeFileSync(`${DATA}/settings.json`, JSON.stringify({ language: 'en', timeFormat: '24h', theme: 'light' }))

const app = spawn('xvfb-run', ['-a', '-s', `-screen 0 ${W}x${H}x24`, 'node_modules/electron/dist/electron', '--no-sandbox', '--force-device-scale-factor=2', `--inspect=${MAIN_PORT}`, '.'], {
  cwd: repo,
  env: { ...process.env, PLENUM_USER_DATA_DIR: DATA, TM_DEBUG_PORT: String(PAGE_PORT) },
  stdio: 'ignore',
  detached: true
})

async function json(url) {
  for (let i = 0; i < 60; i++) {
    try {
      return await (await fetch(url)).json()
    } catch {
      await sleep(500)
    }
  }
  throw new Error('no answer from ' + url)
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let id = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  const ready = new Promise((r) => (ws.onopen = r))
  const send = async (method, params = {}) => {
    await ready
    const n = ++id
    ws.send(JSON.stringify({ id: n, method, params }))
    const msg = await new Promise((r) => pending.set(n, r))
    if (msg.error) throw new Error(JSON.stringify(msg.error))
    return msg.result
  }
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
    return r.result.value
  }
  return { send, evaluate }
}

// Runs in the main process: replaces the IPC answers with example data
function stub() {
  const { ipcMain, BrowserWindow, protocol } = process.mainModule.require('electron')
  const orig = ipcMain._invokeHandlers.get('api')
  const now = Date.now()
  const min = 60e3, hour = 3600e3, day = 24 * hour

  const people = {
    me: { mri: '8:orgid:maya', displayName: 'Maya Lindholm', email: 'maya@contoso.example', jobTitle: 'Product Lead' },
    jonas: { mri: '8:orgid:jonas', displayName: 'Jonas Keller', email: 'jonas@contoso.example', jobTitle: 'Engineering' },
    priya: { mri: '8:orgid:priya', displayName: 'Priya Nair', email: 'priya@contoso.example', jobTitle: 'Design' },
    sam: { mri: '8:orgid:sam', displayName: 'Sam Ortega', email: 'sam@contoso.example', jobTitle: 'Sales' },
    lena: { mri: '8:orgid:lena', displayName: 'Lena Fischer', email: 'lena@contoso.example', jobTitle: 'Support' },
    noah: { mri: '8:orgid:noah', displayName: 'Noah Brandt', email: 'noah@fabrikam.example', jobTitle: 'Purchasing' },
    elif: { mri: '8:orgid:elif', displayName: 'Elif Demir', email: 'elif@fabrikam.example', jobTitle: 'Project Manager' }
  }
  const colors = { maya: '#5b5fc7', jonas: '#0f7b6c', priya: '#c2410c', sam: '#0369a1', lena: '#a21caf', noah: '#4d7c0f', elif: '#b45309' }
  const byMri = Object.fromEntries(Object.values(people).map((p) => [p.mri, p]))

  const ms = { id: 'ms1', label: 'Maya Lindholm', displayName: 'Maya Lindholm', upn: 'maya@contoso.example', tenantName: 'Contoso', mri: people.me.mri, status: 'ready', unread: 2, teamsUnread: 1, activityUnread: 3, presence: { availability: 'Available' } }
  const guest = { id: 'ms2', parentId: 'ms1', label: 'Maya Lindholm', displayName: 'Maya Lindholm', upn: 'maya@contoso.example', tenantName: 'Fabrikam', mri: people.me.mri, status: 'ready', unread: 1, teamsUnread: 0, activityUnread: 0, presence: { availability: 'Available' } }
  const ic = { id: 'ic1', kind: 'icloud', label: 'Maya', displayName: 'Maya', upn: 'maya@icloud.example', tenantName: 'iCloud', status: 'ready', unread: 0, teamsUnread: 0, activityUnread: 0 }
  const accounts = [ms, guest]

  const preview = (p, text, ago) => ({ id: 'p' + ago, from: p.mri, fromName: p.displayName, text, time: now - ago, isMine: p === people.me })
  const chat = (id, kind, title, members, last, extra = {}) => ({ id, kind, title, members: members.map((p) => p.mri), memberNames: Object.fromEntries(members.map((p) => [p.mri, p.displayName])), memberCount: members.length + 1, lastMessage: last, lastActivity: last.time, unread: false, ...extra })
  const P = people
  const chats1 = [
    chat('19:launch@thread.v2', 'group', 'Launch crew', [P.jonas, P.priya, P.sam], preview(P.priya, 'Uploading the final screens now', 4 * min)),
    chat('19:jonas@unq.gbl.spaces', 'oneOnOne', 'Jonas Keller', [P.jonas], preview(P.jonas, 'Build is green again, shipping at 3', 22 * min), { unread: true }),
    chat('19:priya@unq.gbl.spaces', 'oneOnOne', 'Priya Nair', [P.priya], preview(P.me, 'Love the new onboarding flow', 2 * hour)),
    chat('19:sam@unq.gbl.spaces', 'oneOnOne', 'Sam Ortega', [P.sam], preview(P.sam, 'Customer call moved to Thursday', 5 * hour), { unread: true }),
    chat('19:meeting_weekly@thread.v2', 'meeting', 'Weekly product sync', [P.jonas, P.priya, P.sam, P.lena], preview(P.lena, 'Notes are in the channel', 1 * day)),
    chat('19:lena@unq.gbl.spaces', 'oneOnOne', 'Lena Fischer', [P.lena], preview(P.lena, 'Ticket backlog is down to 12', 2 * day)),
    chat('19:support@thread.v2', 'group', 'Support rotation', [P.lena, P.sam], preview(P.sam, 'I can take Friday', 3 * day))
  ]
  const chats2 = [
    chat('19:noah@unq.gbl.spaces', 'oneOnOne', 'Noah Brandt', [P.noah], preview(P.noah, 'Contract draft is with legal', 50 * min), { unread: true }),
    chat('19:rollout@thread.v2', 'group', 'Rollout Fabrikam', [P.noah, P.elif], preview(P.elif, 'Pilot starts on Monday', 6 * hour))
  ]
  const channel = (teamId, id, name, extra = {}) => ({ id, teamId, displayName: name, isGeneral: name === 'General', unread: false, ...extra })
  const teams1 = [
    { id: '19:team-product@thread.tacv2', displayName: 'Product', unread: true, channels: [channel('19:team-product@thread.tacv2', '19:product-general@thread.tacv2', 'General'), channel('19:team-product@thread.tacv2', '19:product-releases@thread.tacv2', 'Releases', { unread: true }), channel('19:team-product@thread.tacv2', '19:product-research@thread.tacv2', 'Research')] },
    { id: '19:team-company@thread.tacv2', displayName: 'Contoso All Hands', unread: false, channels: [channel('19:team-company@thread.tacv2', '19:company-general@thread.tacv2', 'General')] }
  ]
  const folders1 = [{ id: 'fav', name: 'Favorites', type: 'Favorites', sort: '0', items: ['19:launch@thread.v2', '19:jonas@unq.gbl.spaces'], expanded: true }]
  const presence = {
    [P.jonas.mri]: { availability: 'Available' },
    [P.priya.mri]: { availability: 'Busy', activity: 'InAMeeting' },
    [P.sam.mri]: { availability: 'Away' },
    [P.lena.mri]: { availability: 'DoNotDisturb' },
    [P.noah.mri]: { availability: 'Available' },
    [P.elif.mri]: { availability: 'Offline' }
  }
  const snaps = {
    ms1: { accountId: 'ms1', me: P.me, chats: chats1, teams: teams1, folders: folders1, people: byMri, presence, syncedAt: now },
    ms2: { accountId: 'ms2', me: P.me, chats: chats2, teams: [{ id: '19:team-fab@thread.tacv2', displayName: 'Fabrikam Purchasing', unread: false, channels: [channel('19:team-fab@thread.tacv2', '19:fab-general@thread.tacv2', 'General')] }], folders: [], people: byMri, presence, syncedAt: now }
  }

  let n = 0
  const m = (p, ago, text, extra = {}) => ({ id: String(now - ago), conversationId: '19:launch@thread.v2', type: 'RichText/Html', kind: 'text', from: p.mri, fromName: p.displayName, isMine: p === P.me, time: now - ago, html: '<p>' + text + '</p>', text: text.replace(/<[^>]+>/g, ''), reactions: [], attachments: [], ...extra, _n: ++n })
  const r = (key, ...who) => ({ key, users: who.map((p, i) => ({ mri: p.mri, time: now - i })) })
  const launch = [
    m(P.sam, 26 * hour, 'Two customers asked about the release date on yesterday’s calls. Are we still on for Thursday?'),
    m(P.me, 25.8 * hour, 'Yes, Thursday 10:00. The pricing page goes live at the same time.', { reactions: [r('like', P.sam, P.jonas)] }),
    m(P.jonas, 3.1 * hour, 'Morning! Release candidate is on staging. The import bug from Friday is fixed, and the installer is 40 MB smaller.'),
    m(P.jonas, 3.05 * hour, 'Only thing left on my side is the migration test with a large account.', { reactions: [r('heart', P.me)] }),
    m(P.priya, 2.4 * hour, 'Nice. I reviewed the onboarding screens on staging. Two small things, both in the last step: the button label wraps on narrow windows, and the illustration is still the old one.'),
    m(P.me, 2.2 * hour, 'Good catch. Can you swap the illustration today? I’ll shorten the label.'),
    m(P.priya, 2.1 * hour, 'On it, should take an hour.', { reactions: [r('like', P.me)] }),
    m(P.sam, 48 * min, 'I drafted the customer mail. <b>Maya</b>, could you read it before I send it to the list?'),
    m(P.me, 31 * min, 'Reads well. I’d move the migration note up, people will look for that first.', { reactions: [r('like', P.sam), r('laugh', P.jonas)] }),
    m(P.jonas, 12 * min, 'Migration test passed with 80k items in 4 minutes. We’re good to go from engineering.', { reactions: [r('heart', P.me, P.priya, P.sam)] }),
    m(P.priya, 4 * min, 'Uploading the final screens now')
  ]

  // Calendar
  const d0 = new Date(); d0.setHours(0, 0, 0, 0); d0.setDate(d0.getDate() - ((d0.getDay() + 6) % 7))
  const mon = d0.getTime()
  let e = 0
  const ev = (cal, dayN, from, to, subject, extra = {}) => ({ id: 'e' + ++e, calendarId: cal, subject, start: mon + dayN * day + from * hour, end: mon + dayN * day + to * hour, isAllDay: false, isOnlineMeeting: false, ...extra })
  const online = { isOnlineMeeting: true, joinUrl: 'https://teams.microsoft.com/l/meetup-join/x', location: 'Microsoft Teams Meeting' }
  const cals = {
    ms1: [{ id: 'default', name: 'Calendar', isDefault: true }, { id: 'hol', name: 'Holidays', color: '#0078d4' }, { id: 'team', name: 'Product team', color: '#ca5010' }],
    ms2: [{ id: 'default', name: 'Calendar', isDefault: true }],
    ic1: [{ id: 'https://caldav.example/c/home/', name: 'Home', color: '#1badf8' }, { id: 'https://caldav.example/c/sports/', name: 'Sports', color: '#ff2968' }, { id: 'https://caldav.example/c/family/', name: 'Family', color: '#63da38' }]
  }
  const events = {
    ms1: [
      ev('default', 0, 9, 9.5, 'Daily standup', online), ev('default', 1, 9, 9.5, 'Daily standup', online), ev('default', 2, 9, 9.5, 'Daily standup', online), ev('default', 3, 9, 9.5, 'Daily standup', online), ev('default', 4, 9, 9.5, 'Daily standup', online),
      ev('default', 0, 10, 11.5, 'Weekly product sync', online),
      ev('default', 0, 14, 15, 'Pricing page review', { location: 'Room Oslo' }),
      ev('default', 1, 11, 12, '1:1 Jonas', online),
      ev('default', 1, 13.5, 15, 'Customer call: Fabrikam', online),
      ev('default', 2, 10.5, 12, 'Design critique', { location: 'Room Lisbon' }),
      ev('default', 2, 15, 16, 'Release go/no-go', online),
      ev('default', 3, 10, 11, 'Release 4.0', { location: 'Launch crew' }),
      ev('default', 3, 14, 15.5, 'Support handover', online),
      ev('default', 4, 11, 12, 'Retro', online),
      ev('team', 2, 13, 14, 'Lunch & learn: analytics'),
      ev('team', 4, 15, 17, 'Team afternoon')
    ],
    ms2: [ev('default', 1, 16, 17, 'Fabrikam rollout planning', online), ev('default', 3, 16, 16.75, 'Pilot check-in', online)],
    ic1: [
      ev('https://caldav.example/c/sports/', 0, 7, 8, 'Run'), ev('https://caldav.example/c/sports/', 2, 7, 8, 'Run'), ev('https://caldav.example/c/sports/', 4, 7, 8, 'Swim'),
      ev('https://caldav.example/c/home/', 1, 18, 19, 'Dentist'),
      ev('https://caldav.example/c/family/', 3, 18, 20, 'Dinner with parents'),
      ev('https://caldav.example/c/home/', 0, 17.5, 18.5, 'Pick up bike')
    ]
  }

  // Mail
  const addr = (p) => ({ name: p.displayName, address: p.email })
  const ext = (name, address) => ({ name, address })
  const mail = (id, acct, from, ago, subject, pv, extra = {}) => ({ id, accountId: acct, conversationId: 'c' + id, subject, from, to: [addr(P.me)], preview: pv, received: now - ago, isRead: true, isDraft: false, hasAttachments: false, importance: 'normal', flagged: false, ...extra })
  const inbox = {
    ms1: [
      mail('m1', 'ms1', addr(P.sam), 35 * min, 'Draft: release announcement for customers', 'Hi Maya, here is the draft for Thursday. I kept it short and moved the migration note up as you suggested.', { isRead: false, hasAttachments: true }),
      mail('m2', 'ms1', ext('Northwind Billing', 'billing@northwind.example'), 2 * hour, 'Invoice 2026-1184', 'Your invoice for December is attached. Payment is due within 14 days.', { hasAttachments: true }),
      mail('m4', 'ms1', addr(P.jonas), 6 * hour, 'Migration test results', 'Ran the migration against the large test account: 80k items in 4 minutes, no errors. Details below.', { flagged: true }),
      mail('m5', 'ms1', addr(P.priya), 1 * day, 'Onboarding illustrations', 'Final versions in light and dark are in the shared folder. Let me know if the last step still feels crowded.'),
      mail('m7', 'ms1', ext('Adventure Works Events', 'events@adventure-works.example'), 2 * day, 'Your ticket for the product conference', 'Thanks for registering. Your ticket and the schedule are attached.', { hasAttachments: true }),
      mail('m8', 'ms1', addr(P.lena), 3 * day, 'Support numbers for November', 'Median first response time is down to 38 minutes. Full report in the sheet.')
    ],
    ms2: [
      mail('m3', 'ms2', addr(P.noah), 3 * hour, 'Contract draft v3', 'Legal had two comments on section 4. I marked them in the document, the rest is approved.', { isRead: false, hasAttachments: true }),
      mail('m6', 'ms2', addr(P.elif), 1.2 * day, 'Pilot group for the rollout', 'We have 25 volunteers from purchasing and logistics. Start is Monday.')
    ]
  }
  const body1 = '<div style="font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:11pt;color:#242424"><p>Hi Maya,</p><p>here is the draft for Thursday. I kept it short and moved the migration note up as you suggested.</p><p><b>Subject:</b> Version 4.0 is here</p><ul><li>Import is three times faster</li><li>Your data moves over automatically, nothing to do on your side</li><li>The installer is 40 MB smaller</li></ul><p>If this works for you, I will send it to the customer list at 10:00, right when the pricing page goes live.</p><p>Thanks,<br>Sam</p></div>'
  const allMail = [...inbox.ms1, ...inbox.ms2]
  const folderList = (id) => [
    { id: 'inbox-id', name: 'Inbox', kind: 'inbox', unread: inbox[id].filter((x) => !x.isRead).length, total: inbox[id].length },
    { id: 'drafts', name: 'Drafts', kind: 'drafts', unread: 0, total: 1 },
    { id: 'sent', name: 'Sent Items', kind: 'sentitems', unread: 0, total: 0 },
    { id: 'archive', name: 'Archive', kind: 'archive', unread: 0, total: 0 },
    { id: 'deleted', name: 'Deleted Items', kind: 'deleteditems', unread: 0, total: 0 },
    ...(id === 'ms1' ? [{ id: 'f1', name: 'Customers', unread: 0, total: 0 }, { id: 'f2', name: 'Receipts', unread: 0, total: 0 }] : [])
  ]

  // Profile pictures: coloured squares with initials instead of a request to Microsoft
  try { protocol.unhandle('tmimg') } catch {}
  protocol.handle('tmimg', (req) => {
    const u = new URL(req.url)
    const key = decodeURIComponent(u.pathname).toLowerCase()
    const name = u.searchParams.get('name') || ''
    const hit = Object.keys(colors).find((k) => key.includes(k) || name.toLowerCase().startsWith(k))
    if (!hit || u.hostname === 'team') return new Response('', { status: 404 })
    const full = hit === 'maya' ? 'Maya Lindholm' : Object.values(people).find((p) => p.displayName.toLowerCase().startsWith(hit)).displayName
    const ini = full.split(' ').map((w) => w[0]).join('')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="' + colors[hit] + '"/><text x="48" y="59" font-family="Helvetica,Arial,sans-serif" font-size="36" font-weight="600" fill="#fff" text-anchor="middle">' + ini + '</text></svg>'
    return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } })
  })

  globalThis.__unknown = new Set()
  ipcMain._invokeHandlers.set('api', async (ev0, name, ...args) => {
    const id = args[0]
    if (name === 'listAccounts') return accounts
    if (name === 'listICloudAccounts') return [ic]
    if (name === 'getSnapshot') return snaps[id] ?? null
    if (name === 'getMessages') return id === 'ms1' && args[1] === '19:launch@thread.v2' && !args[2] ? launch : []
    if (name === 'getPeople') return (args[1] ?? []).map((x) => byMri[x]).filter(Boolean)
    if (name === 'getPresence') return presence
    if (name === 'getReadHorizons') return { [P.jonas.mri]: now - 12 * min, [P.sam.mri]: now - 31 * min, [P.priya.mri]: now - 4 * min }
    if (name === 'getCalendars') return cals[id] ?? []
    if (name === 'getCalendar') { const want = args[3] ?? (cals[id] ?? []).map((c) => c.id); return (events[id] ?? []).filter((x) => want.includes(x.calendarId)) }
    if (name === 'getEventAttendees') return { attendees: [] }
    if (name === 'getMailFolders') return inbox[id] ? folderList(id) : []
    if (name === 'getMailUnread') return inbox[id] ? inbox[id].filter((x) => !x.isRead).length : 0
    if (name === 'listMail') return { items: inbox[id] && (args[1] === 'inbox' || args[1] === 'inbox-id') ? inbox[id] : [] }
    if (name === 'getMail') { const i = allMail.find((x) => x.id === args[1]); return { ...i, cc: [], replyTo: [], bodyType: 'html', body: i.id === 'm1' ? body1 : '<div>' + i.preview + '</div>', attachments: i.id === 'm1' ? [{ id: 'a1', name: 'Release announcement.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 48200, isInline: false }] : [], inlineImages: {} } }
    if (['setMailRead', 'markRead', 'markActivityRead', 'setTyping'].includes(name)) return
    if (name === 'getMailThread') return { files: [], replies: [], others: [] }
    if (name === 'getMailImageIndex') return {}
    if (['promoteMailList', 'prefetchMailImages'].includes(name)) return
    if (['getActivity', 'getCallHistory', 'searchMailPeople', 'getChannelThreads'].includes(name)) return []
    globalThis.__unknown.add(name)
    return orig(ev0, name, ...args)
  })
  const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('#/main'))
  const wc = win.webContents
  const send = wc.send.bind(wc)
  const push = () => { send('event', 'accounts', accounts); send('event', 'snapshot', snaps.ms1); send('event', 'snapshot', snaps.ms2); send('event', 'icloud-accounts', [ic]) }
  wc.send = (ch, name, ...rest) => (ch === 'event' && ['accounts', 'snapshot', 'icloud-accounts'].includes(name) ? undefined : send(ch, name, ...rest))
  wc.once('did-finish-load', () => setTimeout(push, 1500))
  wc.reload()
  return true
}

let main
try {
  main = cdp((await json(`http://127.0.0.1:${MAIN_PORT}/json/list`))[0].webSocketDebuggerUrl)
  let page
  for (let i = 0; i < 60 && !page; i++) {
    page = (await json(`http://127.0.0.1:${PAGE_PORT}/json/list`)).find((p) => p.type === 'page' && p.url.includes('#/main'))
    if (!page) await sleep(500)
  }
  await sleep(1500)
  await main.evaluate(`(${stub.toString()})()`)
  await sleep(5000)
  const r = cdp(page.webSocketDebuggerUrl)
  await r.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false })
  const shot = async (name) => {
    const { data } = await r.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${out}/${name}.png`, Buffer.from(data, 'base64'))
    console.log('wrote', name)
  }
  const theme = async (t) => {
    await r.evaluate(`window.teams.invoke('setSettings', { theme: '${t}' })`)
    await sleep(1200)
  }
  const both = async (name) => {
    await shot(`${name}-light`)
    await theme('dark')
    await shot(`${name}-dark`)
    await theme('light')
  }
  const rail = (re) => r.evaluate(`(() => { const b = [...document.querySelectorAll('button.rail-item')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? '')); b?.click(); return [...document.querySelectorAll('button.rail-item')].map((b) => b.getAttribute('aria-label')) })()`)
  const click = async (expr) => {
    const box = await r.evaluate(`(() => { const e = ${expr}; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })()`)
    if (!box) return false
    await r.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y })
    await r.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
    await r.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
    return true
  }
  const park = () => r.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: W - 4, y: H - 4 })

  if (scenes.includes('chat')) {
    await rail(/^Chat/)
    await sleep(1500)
    console.log('chat opened:', await click(`[...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent === 'Launch crew')`))
    await sleep(2500)
    await park()
    await sleep(400)
    await both('chat')
  }
  if (scenes.includes('calendar')) {
    await rail(/^Calendar/)
    await sleep(3500)
    await park()
    await both('calendar')
  }
  if (scenes.includes('mail')) {
    await rail(/^(Mail|E-mail|Email)/)
    await sleep(3000)
    console.log('mail opened:', await click(`[...document.querySelectorAll('.mail-item')].find((e) => e.textContent.includes('release announcement'))`))
    await sleep(2500)
    await park()
    await sleep(400)
    await both('mail')
  }
  console.log('calls not replaced:', await main.evaluate('[...globalThis.__unknown].join(", ")'))
} catch (err) {
  console.error(err)
} finally {
  try {
    await main?.evaluate(`process.mainModule.require('electron').app.exit(0)`)
  } catch {}
  await sleep(500)
  try {
    process.kill(-app.pid)
  } catch {}
  rmSync(DATA, { recursive: true, force: true })
  process.exit(0)
}
