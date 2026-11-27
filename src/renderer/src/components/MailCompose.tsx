import { Button, Checkbox, Dropdown, Field, Input, Option, Spinner, Textarea } from '@fluentui/react-components'
import { Attach20Regular, Dismiss12Regular, Send20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { AccountInfo, MailFile, MailMessage, MailReplyKind } from '@shared/types'
import { msg, t, type Msg } from '@shared/i18n'
import { api } from '../api'
import { accountTitle } from '@shared/accounts'
import { ipcErrorText, parseAttendees } from '../lib/calendar'
import { addressLabel, fileSize, replyDraft } from '../lib/mail'
import { fmt } from '../lib/format'
import { signatureForSend } from '../lib/mail-html'
import { confirmOwnSignature, disableOwnSignature, learnOwnSignature } from '../lib/own-signature'
import { SignaturePreview } from './SignaturePreview'
import { useStore } from '../store'

export type ComposeState = { kind: 'new'; accountId: string } | { kind: MailReplyKind; accountId: string; source: MailMessage }
// Was gesendet wurde, damit die Chat-Ansicht die Antwort sofort zeigt
export interface SentMail {
  accountId: string
  to: string[]
  cc: string[]
  text: string
  files: number
  at: number
  // mitgesendete Signatur (HTML)
  signature?: string
}

const TITLES: Record<ComposeState['kind'], Msg> = { new: msg('Neue E-Mail'), reply: msg('Antworten'), replyAll: msg('Allen antworten'), forward: msg('Weiterleiten') }
// Graph nimmt Anhänge direkt nur unter 3 MB, jede Datei in einer eigenen Anfrage
const MAX_BYTES = 3_000_000

function readFile(file: File): Promise<MailFile> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve({ name: file.name, contentType: file.type || 'application/octet-stream', data: String(r.result).replace(/^data:[^,]*,/, '') })
    r.onerror = () => reject(r.error ?? new Error(t('Datei nicht lesbar')))
    r.readAsDataURL(file)
  })
}

// Verfassen im Lesebereich. Neue Mails wählen das Konto, Antworten bleiben im Konto der Mail.
export function MailCompose({
  state,
  accounts,
  color,
  docked,
  onClose,
  onSent
}: {
  state: ComposeState
  accounts: AccountInfo[]
  color: (id: string) => string
  // Unten im Lesebereich unter dem Verlauf: ohne Betreff und ohne Vorschau der Mail, die steht darüber
  docked?: boolean
  onClose: () => void
  onSent: (sent: SentMail) => void
}): JSX.Element {
  const source = state.kind === 'new' ? undefined : state.source
  const [accountId, setAccountId] = useState(state.accountId)
  const account = accounts.find((a) => a.id === accountId)
  const initial = useMemo(
    () => (source && state.kind !== 'new' ? replyDraft(source, state.kind, account?.upn ? [account.upn] : []) : { to: [], cc: [], subject: '' }),
    // Nur beim Öffnen vorschlagen, spätere Eingaben bleiben
    []
  )
  const [to, setTo] = useState(initial.to.join(', '))
  const [cc, setCc] = useState(initial.cc.join(', '))
  const [showCc, setShowCc] = useState(initial.cc.length > 0)
  const [subject, setSubject] = useState(initial.subject)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<(MailFile & { size: number })[]>([])
  const [busy, setBusy] = useState(false)
  // Dateien werden noch eingelesen: so lange kein Senden, sonst fehlten sie in der Mail
  const [reading, setReading] = useState(0)
  const [error, setError] = useState<string>()
  const picker = useRef<HTMLInputElement>(null)
  // Eigene Signatur des Kontos. Beim ersten Verfassen liest die App sie aus den gesendeten Mails.
  const own = useStore((s) => s.settings?.mailSignatures?.[accountId])
  const [learning, setLearning] = useState(false)
  const [withSignature, setWithSignature] = useState(true)
  const ready = account?.status === 'ready'
  useEffect(() => {
    // Sobald die Signatur in den Einstellungen steht, ist das Lesen fertig
    if (own || !ready) {
      setLearning(false)
      return
    }
    let alive = true
    setLearning(true)
    learnOwnSignature(accountId)
      .catch(() => {})
      .finally(() => alive && setLearning(false))
    return () => {
      alive = false
    }
  }, [accountId, !!own, ready])
  // Angehängt wird nur eine bestätigte Signatur. Eine neu gefundene zeigt die App einmal zur Prüfung.
  const found = own?.source === 'sent' && !!own.html
  const pending = found && !own.confirmed
  const signature = found && own.confirmed ? own.html : ''

  const toList = parseAttendees(to)
  const ccList = parseAttendees(cc)
  const big = files.find((f) => f.size > MAX_BYTES)
  const problem = !toList.valid.length && !ccList.valid.length
    ? t('Empfänger fehlt')
    : toList.invalid.length || ccList.invalid.length
      ? t('Keine E-Mail-Adresse: {list}', { list: [...toList.invalid, ...ccList.invalid].join(', ') })
      : big
        ? t('{name} ist größer als 3 MB', { name: big.name })
        : reading
          ? t('Dateien werden noch gelesen')
          : learning && withSignature
            ? 'Signatur wird noch gelesen'
          : account && account.status !== 'ready'
          ? t('{name} ist nicht verbunden', { name: accountTitle(account).name })
          : undefined

  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return
    const all = [...list]
    const tooBig = all.filter((f) => f.size > MAX_BYTES)
    if (tooBig.length) setError(t('Größer als 3 MB, nicht angehängt: {list}', { list: tooBig.map((f) => f.name).join(', ') }))
    const ok = all.filter((f) => f.size <= MAX_BYTES)
    if (!ok.length) return
    setReading((n) => n + 1)
    try {
      const read = await Promise.all(ok.map(async (f) => ({ ...(await readFile(f)), size: f.size })))
      setFiles((cur) => [...cur, ...read])
    } catch (e) {
      setError(ipcErrorText(e))
    } finally {
      setReading((n) => n - 1)
    }
  }

  const send = async () => {
    if (problem || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const sig = withSignature && signature ? signatureForSend(signature) : undefined
      const draft = {
        to: toList.valid,
        cc: ccList.valid,
        subject,
        text,
        signature: sig?.html,
        attachments: [...files.map(({ name, contentType, data }) => ({ name, contentType, data })), ...(sig?.files ?? [])]
      }
      await api.sendMail(accountId, draft, source && state.kind !== 'new' ? { id: source.id, kind: state.kind } : undefined)
      onSent({ accountId, to: draft.to, cc: draft.cc, text, files: files.length, at: Date.now(), signature: sig ? signature : undefined })
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }

  return (
    <form
      className={`mail-compose${docked ? ' docked' : ''}`}
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          void send()
        }
      }}
    >
      <div className="mail-actions">
        <Button type="submit" size="small" appearance="primary" icon={<Send20Regular />} disabled={!!problem || busy} title={problem ?? '⌘ Enter'}>
          {busy ? t('Wird gesendet …') : t('Senden')}
        </Button>
        <Button size="small" icon={<Attach20Regular />} disabled={busy} onClick={() => picker.current?.click()}>
          {t('Datei anhängen')}
        </Button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles(e.currentTarget.files)
            e.currentTarget.value = ''
          }}
        />
        <div style={{ flex: 1 }} />
        <span className="compose-title">{t(TITLES[state.kind])}</span>
        <Button size="small" appearance="subtle" disabled={busy} onClick={onClose}>
          {t('Verwerfen')}
        </Button>
      </div>
      <div className="compose-fields">
        {state.kind === 'new' && accounts.length > 1 ? (
          <Field label={t('Von')} orientation="horizontal">
            <Dropdown
              value={account ? accountTitle(account).name : ''}
              selectedOptions={[accountId]}
              onOptionSelect={(_e, d) => d.optionValue && setAccountId(d.optionValue)}
              button={{ children: <From a={account} color={color} /> }}
            >
              {accounts.map((a) => (
                <Option key={a.id} value={a.id} text={accountTitle(a).name} disabled={a.status !== 'ready'}>
                  <From a={a} color={color} />
                </Option>
              ))}
            </Dropdown>
          </Field>
        ) : (
          accounts.length > 1 && (
            <Field label={t('Von')} orientation="horizontal">
              <div className="compose-from">
                <From a={account} color={color} />
              </div>
            </Field>
          )
        )}
        <Field label={t('An')} orientation="horizontal">
          <Input
            autoFocus={state.kind === 'new' || state.kind === 'forward'}
            value={to}
            onChange={(_e, d) => setTo(d.value)}
            placeholder={t('name@firma.de, …')}
            contentAfter={
              !showCc ? (
                <button type="button" className="link-btn" onClick={() => setShowCc(true)}>
                  Cc
                </button>
              ) : undefined
            }
          />
        </Field>
        {showCc && (
          <Field label="Cc" orientation="horizontal">
            <Input value={cc} onChange={(_e, d) => setCc(d.value)} />
          </Field>
        )}
        {!docked && (
          <Field label={t('Betreff')} orientation="horizontal">
            <Input value={subject} readOnly={state.kind !== 'new'} onChange={(_e, d) => setSubject(d.value)} placeholder={t('Betreff hinzufügen')} />
          </Field>
        )}
        {files.length > 0 && (
          <div className="mail-attachments">
            {files.map((f, i) => (
              <span key={i} className="mail-attachment chip-file">
                <span className="att-name">{f.name}</span>
                <span className="att-size">{fileSize(f.size)}</span>
                <button type="button" className="icon-btn" title={t('Entfernen')} onClick={() => setFiles(files.filter((_x, j) => j !== i))}>
                  <Dismiss12Regular />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="compose-body">
        <Textarea
          className="compose-text"
          autoFocus={state.kind === 'reply' || state.kind === 'replyAll'}
          value={text}
          onChange={(_e, d) => setText(d.value)}
          placeholder={source ? (docked ? 'Deine Antwort. Der bisherige Verlauf kommt automatisch darunter.' : t('Deine Nachricht. Die ursprüngliche Mail hängt die App darunter.')) : t('Deine Nachricht')}
          resize="none"
        />
      </div>
      <div className="compose-signature">
        {learning ? (
          <>
            <Spinner size="extra-tiny" />
            <span>Signatur wird aus deinen gesendeten Mails gelesen …</span>
          </>
        ) : pending && own ? (
          <div className="sig-confirm">
            <div>In deinen gesendeten Mails steht diese Signatur. Soll die App sie an deine Mails hängen?</div>
            <SignaturePreview html={own.html} />
            <div className="sig-actions">
              <Button size="small" appearance="primary" onClick={() => void confirmOwnSignature(accountId, own)}>
                Übernehmen
              </Button>
              <Button size="small" appearance="subtle" onClick={() => void disableOwnSignature(accountId)}>
                Nicht anhängen
              </Button>
            </div>
          </div>
        ) : signature ? (
          <Checkbox
            size="medium"
            checked={withSignature}
            onChange={(_e, d) => setWithSignature(!!d.checked)}
            label={
              <span className="sig-label" title={own?.text}>
                Signatur anhängen: <span className="sig-text">{own?.text.split('\n').join(' · ')}</span>
              </span>
            }
          />
        ) : (
          <span>{own?.source === 'off' ? 'Signatur abgeschaltet, in den Einstellungen wieder einlesen.' : 'Keine Signatur in deinen gesendeten Mails gefunden. Einstellungen › E-Mail liest sie neu ein.'}</span>
        )}
      </div>
      {error && <div className="mail-error">{error}</div>}
      {source && !docked && (
        <div className="compose-quote">
          <div>
            <b>{t('Von:')}</b> {addressLabel(source.from)} · {fmt(source.received, 'mailQuoteDate')}
          </div>
          <div>
            <b>{t('Betreff:')}</b> {source.subject}
          </div>
          <div className="quote-preview">{source.preview}</div>
        </div>
      )}
    </form>
  )
}

function From({ a, color }: { a?: AccountInfo; color: (id: string) => string }): JSX.Element {
  if (!a) return <span>{t('Konto wählen')}</span>
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
      <span className="acct-dot" style={{ background: color(a.id) } as CSSProperties} />
      <span>{accountTitle(a).name}</span>
      {a.upn && <span style={{ color: 'var(--fg-3)', fontSize: 12 }}>{a.upn}</span>}
    </span>
  )
}
