import { Button, Dropdown, Field, Input, Option } from '@fluentui/react-components'
import { Attach20Regular, Dismiss12Regular, Send20Regular } from '@fluentui/react-icons'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { mailSendDelayFor, type AccountInfo } from '@shared/types'
import { msg, t, type Msg } from '@shared/i18n'
import { api } from '../api'
import { accountTitle } from '@shared/accounts'
import { ipcErrorText, parseAttendees } from '../lib/calendar'
import { addressLabel, fileSize } from '../lib/mail'
import { fmt } from '../lib/format'
import { cleanSignature } from '../lib/mail-html'
import { mailHtmlForSend } from '../lib/mail-editor'
import { MailEditor } from './MailEditor'
import { defaultSignature, findSignature, useMailSignatures } from '../lib/mail-signatures'
import { ComposeSignature, type SignatureChoice } from './ComposeSignature'
import { AttendeesInput, attendeeAddresses } from './AttendeesInput'
import { shortcut } from '../lib/platform'
import { useStore } from '../store'
import { changeComposeAccount, discardCompose, hasSignature, releaseCompose, sendCompose, updateCompose, useCompose, type ComposeFile, type ComposeKind } from '../lib/mail-compose'

// Was gesendet wurde, damit die Chat-Ansicht die Antwort sofort zeigt
export interface SentMail {
  accountId: string
  to: string[]
  cc: string[]
  text: string
  // Text mit Formatierung (HTML), wie er rausging
  html?: string
  files: number
  at: number
  // mitgesendete Signatur (HTML)
  signature?: string
  // Weiterleitung: Empfänger zur Anzeige (Name, sonst Adresse)
  forward?: string[]
}

const TITLES: Record<ComposeKind, Msg> = { new: msg('Neue E-Mail'), reply: msg('Antworten'), replyAll: msg('Allen antworten'), forward: msg('Weiterleiten') }
// Graph nimmt Anhänge direkt nur unter 3 MB, jede Datei in einer eigenen Anfrage
const MAX_BYTES = 3_000_000

function readFile(file: File): Promise<ComposeFile> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () =>
      resolve({ key: crypto.randomUUID(), name: file.name, contentType: file.type || 'application/octet-stream', size: file.size, data: String(r.result).replace(/^data:[^,]*,/, '') })
    r.onerror = () => reject(r.error ?? new Error(t('Datei nicht lesbar')))
    r.readAsDataURL(file)
  })
}

// Verfassen im Lesebereich. Neue Mails wählen das Konto, Antworten bleiben im Konto der Mail. Der Stand liegt
// in lib/mail-compose: Er übersteht das Schließen (andere Mail, andere Ansicht) und landet als Entwurf in Outlook.
export function MailCompose({
  cid,
  accounts,
  color,
  docked,
  onClose,
  onSent
}: {
  cid: string
  accounts: AccountInfo[]
  color: (id: string) => string
  // Unten im Lesebereich unter dem Verlauf: ohne Betreff und ohne Vorschau der Mail, die steht darüber
  docked?: boolean
  onClose: () => void
  // Die Mail ist raus. Mit Wartezeit (Einstellungen › Mail) erst danach, das Formular ist dann schon zu.
  onSent: (sent: SentMail) => void
}): JSX.Element | null {
  const draft = useCompose((s) => s.items[cid])
  // Beim Schließen ohne Senden oder Verwerfen speichern, ein unberührtes Formular fällt weg
  useEffect(() => () => releaseCompose(cid), [cid])
  if (!draft) return null
  return <ComposeForm key={cid} cid={cid} accounts={accounts} color={color} docked={docked} onClose={onClose} onSent={onSent} />
}

function ComposeForm({
  cid,
  accounts,
  color,
  docked,
  onClose,
  onSent
}: {
  cid: string
  accounts: AccountInfo[]
  color: (id: string) => string
  docked?: boolean
  onClose: () => void
  onSent: (sent: SentMail) => void
}): JSX.Element {
  const d = useCompose((s) => s.items[cid])!
  const set = (p: Parameters<typeof updateCompose>[1]) => updateCompose(cid, p)
  const { accountId, kind, to, cc, toText, ccText, showCc, subject, html, text, files, sig, quote } = d
  const account = accounts.find((a) => a.id === accountId)
  // Was das Feld beim Öffnen zeigt: der gespeicherte Stand
  const [initialHtml] = useState(d.html)
  const [sendingHere, setBusy] = useState(false)
  // Auch nach einem Wechsel der Ansicht gesperrt, solange die Mail noch rausgeht
  const busy = sendingHere || !!d.sending
  // Dateien werden noch eingelesen: so lange kein Senden, sonst fehlten sie in der Mail
  const [reading, setReading] = useState(0)
  const [error, setError] = useState<string>()
  const picker = useRef<HTMLInputElement>(null)
  // Signatur aus Outlook: der Standard für neue Mails oder für Antworten, für diese Mail änderbar.
  // Ein fremder Entwurf hat seine Signatur schon im Text, außer die App hat sie abgetrennt (sigSplit).
  const reply = kind !== 'new'
  const withSig = hasSignature(d)
  const { sigs, status: sigStatus, retry: retrySigs } = useMailSignatures(accountId, account?.status === 'ready' && withSig)
  const setSig = (v: typeof sig) => updateCompose(cid, { sig: v }, false)
  useEffect(() => {
    if (!withSig) return
    if (!sigs) {
      // Anderes Konto, dessen Signaturen noch nicht da sind: Die des alten Kontos gilt nicht mehr
      if (sig && sig.accountId !== accountId) setSig(undefined)
      return
    }
    // Erstes Laden, anderes Konto oder noch nichts gewählt: Standard des Kontos, auch wenn er sich
    // beim Abgleich mit Outlook ändert
    if (!sig || sig.accountId !== accountId || (!sig.chosen && !sig.edited)) {
      const def = defaultSignature(sigs, reply)
      const html = def ? cleanSignature(def) : ''
      if (!sig || sig.accountId !== accountId || sig.name !== (def?.name ?? null) || sig.html !== html) {
        setSig({ accountId, name: def?.name ?? null, html, edited: false, chosen: false })
      }
      return
    }
    // In Outlook gelöscht: weg, auch wenn man sie geändert hat. Die Leiste zeigt sie dann nicht mehr.
    const s = findSignature(sigs, sig.name)
    if (!s) {
      if (sig.name) setSig({ ...sig, name: null, html: '', edited: false })
      return
    }
    // Neue Fassung aus Outlook übernehmen, solange man sie nicht geändert hat
    if (sig.edited) return
    const html = cleanSignature(s)
    if (html !== sig.html) setSig({ ...sig, html })
    // Nach Zurücksetzen gilt wieder der aktuelle Standard, auch wenn er sich beim Bearbeiten geändert hat
  }, [sigs, accountId, sig?.chosen, sig?.edited])
  // Noch nie geladen: kurz warten, sonst ginge die erste Mail ohne Signatur raus
  const sigPending = withSig && !sigs && sigStatus === 'loading' && account?.status === 'ready'

  const toList = attendeeAddresses(to, toText)
  const ccList = attendeeAddresses(cc, ccText)
  // Auch die Chips prüfen, jeden als genau eine Adresse: Antworten übernehmen die Adressen der Mail ungeprüft
  const invalid = [
    ...[...to, ...cc].map((a) => a.address).filter((a) => parseAttendees(a).valid[0] !== a),
    ...parseAttendees(toText).invalid,
    ...parseAttendees(ccText).invalid
  ]
  // Nur was noch hochzuladen ist: Anhänge eines Entwurfs aus Outlook liegen schon dort
  const big = files.find((f) => f.data && f.size > MAX_BYTES)
  // Nur verbundene Konten durchsuchen das Verzeichnis
  const searchIn = account?.status === 'ready' ? accountId : undefined
  const problem = !toList.length && !ccList.length
    ? t('Empfänger fehlt')
    : invalid.length
      ? t('Keine E-Mail-Adresse: {list}', { list: invalid.join(', ') })
      : big
        ? t('{name} ist größer als 3 MB', { name: big.name })
        : reading
          ? t('Dateien werden noch gelesen')
          : sigPending
            ? t('Signatur wird noch geladen')
          : account && account.status !== 'ready'
          ? t('{name} ist nicht verbunden', { name: accountTitle(account).name })
          : undefined

  const addFiles = async (list: FileList | File[] | null) => {
    if (!list?.length) return
    const all = [...list]
    const tooBig = all.filter((f) => f.size > MAX_BYTES)
    if (tooBig.length) setError(t('Größer als 3 MB, nicht angehängt: {list}', { list: tooBig.map((f) => f.name).join(', ') }))
    const ok = all.filter((f) => f.size <= MAX_BYTES)
    if (!ok.length) return
    setReading((n) => n + 1)
    try {
      const read = await Promise.all(ok.map(readFile))
      // Vom aktuellen Stand aus: Während des Lesens kann sich die Liste geändert haben
      const cur = useCompose.getState().items[cid]
      if (cur) updateCompose(cid, { files: [...cur.files, ...read] })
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
      // Was rausgeht, für die Chat-Ansicht: nur die Signatur dieses Kontos
      const sigHtml = withSig && sig?.name && sig.accountId === accountId ? cleanSignature({ html: sig.html, text: '' }) : ''
      const sentHtml = html ? mailHtmlForSend(html) : ''
      const names = new Map([...to, ...cc].map((a) => [a.address.toLowerCase(), a.name]))
      const forward = kind === 'forward' ? [...toList, ...ccList].map((a) => names.get(a.toLowerCase()) || a) : undefined
      const sent = { accountId, to: toList, cc: ccList, text, html: sentHtml || undefined, files: files.length, signature: sigHtml || undefined, forward }
      // Mit Wartezeit geht die Mail in den Postausgang, das Formular schließt gleich
      const delay = mailSendDelayFor(useStore.getState().settings) * 1000
      await sendCompose(cid, delay, () => onSent({ ...sent, at: Date.now() }))
      onClose()
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }

  const discard = () => {
    void discardCompose(cid)
    onClose()
  }

  // Speicherstand wie bei Outlook: „Entwurf gespeichert“ mit Uhrzeit, oder warum nicht
  const saved =
    d.status === 'saving'
      ? t('Wird gespeichert …')
      : d.status === 'error'
        ? t('Entwurf nicht gespeichert')
        : d.status === 'saved' && d.savedAt
          ? t('Entwurf gespeichert um {time}', { time: fmt(d.savedAt, 'time') })
          : undefined

  return (
    <form
      className={`mail-compose${docked ? ' docked' : ''}`}
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
      // Vor den Feldern abfangen: In An oder Cc nähme Enter sonst erst einen Vorschlag, und gesendet
      // würde der Stand davor
      onKeyDownCapture={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          e.stopPropagation()
          void send()
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.target as HTMLElement).classList.contains('attendee-text')) {
          // Enter in An oder Cc übernimmt Adresse oder Vorschlag, schickt die Mail aber nie ab
          e.preventDefault()
        }
      }}
    >
      <div className="mail-actions">
        <Button type="submit" size="small" appearance="primary" icon={<Send20Regular />} disabled={!!problem || busy} title={problem ?? shortcut('Enter')}>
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
        <span className="compose-title">{d.whole ? t('Entwurf') : t(TITLES[kind])}</span>
        {saved && (
          <span className={`compose-saved${d.status === 'error' ? ' error' : ''}`} title={d.status === 'error' ? d.error : undefined}>
            {saved}
          </span>
        )}
        <Button size="small" appearance="subtle" disabled={busy} onClick={discard}>
          {t('Verwerfen')}
        </Button>
      </div>
      {/* Beim Senden fest: Was danach geändert würde, ginge nicht mehr mit */}
      <fieldset className="compose-fields" disabled={busy}>
        {kind === 'new' && !d.whole && accounts.length > 1 ? (
          <Field label={t('Von')} orientation="horizontal">
            <Dropdown
              value={account ? accountTitle(account).name : ''}
              selectedOptions={[accountId]}
              onOptionSelect={(_e, o) => o.optionValue && void changeComposeAccount(cid, o.optionValue)}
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
          <AttendeesInput
            accountId={searchIn}
            ownAddress={account?.upn}
            autoFocus={!initialHtml && (kind === 'new' || kind === 'forward')}
            value={to}
            onChange={(v) => set({ to: v })}
            text={toText}
            onTextChange={(v) => set({ toText: v })}
            label={t('An')}
            placeholder={t('Name oder E-Mail-Adresse')}
            after={
              !showCc ? (
                <button type="button" className="link-btn" onClick={() => updateCompose(cid, { showCc: true }, false)}>
                  Cc
                </button>
              ) : undefined
            }
          />
        </Field>
        {showCc && (
          <Field label="Cc" orientation="horizontal">
            <AttendeesInput accountId={searchIn} ownAddress={account?.upn} value={cc} onChange={(v) => set({ cc: v })} text={ccText} onTextChange={(v) => set({ ccText: v })} label="Cc" />
          </Field>
        )}
        {!docked && (
          <Field label={t('Betreff')} orientation="horizontal">
            <Input value={subject} readOnly={kind !== 'new'} onChange={(_e, v) => set({ subject: v.value })} placeholder={t('Betreff hinzufügen')} />
          </Field>
        )}
        {files.length > 0 && (
          <div className="mail-attachments">
            {files.map((f, i) => (
              <span key={i} className="mail-attachment chip-file">
                <span className="att-name">{f.name}</span>
                <span className="att-size">{fileSize(f.size)}</span>
                <button type="button" className="icon-btn" title={t('Entfernen')} onClick={() => set({ files: files.filter((_x, j) => j !== i) })}>
                  <Dismiss12Regular />
                </button>
              </span>
            ))}
          </div>
        )}
      </fieldset>
      <div className="compose-body">
        <MailEditor
          initialHtml={initialHtml || undefined}
          autoFocus={kind === 'reply' || kind === 'replyAll' || !!initialHtml}
          disabled={busy}
          onChange={(h, x) => {
            set({ html: h, text: x })
          }}
          onFiles={(list) => void addFiles(list)}
          placeholder={reply && !d.whole ? (docked ? t('Deine Antwort. Der bisherige Verlauf kommt automatisch darunter.') : t('Deine Nachricht. Die ursprüngliche Mail hängt die App darunter.')) : t('Deine Nachricht')}
        />
      </div>
      {withSig && (
        <fieldset className="compose-lock" disabled={busy}>
          <ComposeSignature sigs={sigs} status={sigStatus} value={sig} onChange={(v) => set({ sig: v })} onRetry={retrySigs} disabled={busy} />
        </fieldset>
      )}
      {error && <div className="mail-error">{error}</div>}
      {quote && !docked && (
        <div className="compose-quote">
          <div>
            <b>{t('Von:')}</b> {quote.from ? addressLabel(quote.from) : t('(Unbekannt)')} · {fmt(quote.received, 'mailQuoteDate')}
          </div>
          <div>
            <b>{t('Betreff:')}</b> {quote.subject}
          </div>
          <div className="quote-preview">{quote.preview}</div>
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
