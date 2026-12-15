import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Badge,
  Checkbox,
  Field,
  FieldContextProvider,
  Input,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Radio,
  useFieldControlProps_unstable,
  RadioGroup,
  Switch,
  Textarea
} from '@fluentui/react-components'
import { ChevronDownRegular } from '@fluentui/react-icons'
import { useId, useState, type CSSProperties } from 'react'
import type { AccountInfo, CalendarInfo } from '@shared/types'
import { t, tn } from '@shared/i18n'
import { api } from '../api'
import { accountTitle } from '@shared/accounts'
import { AttendeesInput, attendeeAddresses, type Attendee } from './AttendeesInput'
import { defaultCalendar, ipcErrorText, localTime as toMs, parseAttendees, planEvents, writableCalendars, type OtherAccountsMode } from '../lib/calendar'

export interface EventDraft {
  accountId: string
  start: number
  end: number
}

const pad = (n: number) => String(n).padStart(2, '0')
const dateValue = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const timeValue = (ms: number) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const name = (a?: AccountInfo) => (a ? accountTitle(a).name : t('Konto'))
const names = (list: (AccountInfo | undefined)[]) => list.map(name).join(', ')

// Wo der Termin in einem Konto landet
export interface EventTarget {
  accountId: string
  calendarId?: string
}

// Neuer Termin. Mit mehreren Konten wählt man oben, in welchen Kalendern er landet. Ein Konto ist der
// Organisator: Es legt den Termin an und verschickt Einladungen, die weiteren bekommen einen Blocker oder
// eine Einladung. Organisator ist zuerst das zuerst gewählte Konto, in der Liste lässt er sich wechseln.
export function NewEventDialog({
  draft,
  accounts,
  calendars,
  color,
  onClose,
  onCreated
}: {
  draft: EventDraft
  accounts: AccountInfo[]
  // Kalenderliste je Konto, fehlt, solange sie nicht geladen ist
  calendars: Record<string, CalendarInfo[] | undefined>
  // Farbe eines Kalenders, ohne eigene die des Kontos
  color: (accountId: string, calendar?: CalendarInfo) => string
  onClose: () => void
  onCreated: (targets: EventTarget[]) => void
}): JSX.Element {
  // Das erste ist der Organisator, die weiteren in der Reihenfolge der Auswahl
  const [accountIds, setAccountIds] = useState(draft.accountId ? [draft.accountId] : [])
  // Gewählter Kalender je Konto, ohne Wahl der Standardkalender
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [othersChoice, setOthers] = useState<OtherAccountsMode>('block')
  // Schon angelegt: Scheitert ein Konto, legt der nächste Versuch nur die übrigen an
  const [done, setDone] = useState<string[]>([])
  const [subject, setSubject] = useState('')
  const [allDay, setAllDay] = useState(false)
  const [date, setDate] = useState(dateValue(draft.start))
  const [endDate, setEndDate] = useState(dateValue(draft.start))
  const [startTime, setStartTime] = useState(timeValue(draft.start))
  const [endTime, setEndTime] = useState(timeValue(draft.end))
  const [teams, setTeams] = useState(true)
  const [attendees, setAttendees] = useState<Attendee[]>([])
  // Noch nicht übernommener Text im Teilnehmerfeld
  const [attendeeText, setAttendeeText] = useState('')
  const [location, setLocation] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const chosen = accountIds.map((id) => accounts.find((a) => a.id === id))
  const account = chosen[0]
  const extra = chosen.slice(1)
  // iCloud und Google legen nur Termine an: keine Einladungen, keine Teams-Besprechung
  const plain = !!account?.kind
  const service = account?.kind === 'google' ? 'Google' : 'iCloud'
  const others: OtherAccountsMode = plain ? 'block' : othersChoice
  const writable = (id: string) => writableCalendars(accounts.find((a) => a.id === id), calendars[id])
  const calendarFor = (id: string) => writable(id).find((c) => c.id === picked[id]) ?? defaultCalendar(writable(id))
  // Eingeladene Konten bekommen die Einladung dorthin, wo ihr Dienst sie hinlegt
  const targetOf = (id: string): EventTarget => ({ accountId: id, calendarId: others === 'invite' && id !== accountIds[0] ? undefined : calendarFor(id)?.id })
  const noCalendar = chosen.filter((a) => a && !(others === 'invite' && a !== account) && !calendarFor(a.id))
  const notReady = chosen.filter((a) => a && a.status !== 'ready' && !done.includes(a.id))
  const noAddress = others === 'invite' ? extra.filter((a) => !a?.upn) : []
  const parsed = parseAttendees(attendeeText)
  const addresses = attendeeAddresses(attendees, attendeeText)
  const invites = addresses.length + (others === 'invite' ? extra.length : 0)
  const teamsMeeting = teams && !plain
  const start = allDay ? toMs(date) : toMs(date, startTime)
  // Ganztägig: Ende ist Mitternacht nach dem letzten Tag
  // Ende 00:00 heißt Mitternacht am Ende des Tages, etwa nach Ziehen bis zum unteren Rand
  const endAt = (time: string) => toMs(date, time, time === '00:00' ? 1 : 0)
  const end = allDay ? toMs(endDate, '00:00', 1) : endAt(endTime)
  const problem = !subject.trim()
    ? t('Titel fehlt')
    : !(end > start)
      ? t('Das Ende muss nach dem Beginn liegen')
      : parsed.invalid.length
        ? t('Keine E-Mail-Adresse: {list}', { list: parsed.invalid.join(', ') })
        : !account
          ? t('Kein Kalender gewählt')
          : notReady.length
            ? tn(notReady.length, '{name} ist nicht verbunden', '{name} sind nicht verbunden', { name: names(notReady) })
            : noCalendar.length
              ? t('Die Kalender von {names} sind noch nicht geladen', { names: names(noCalendar) })
              : plain && addresses.length
                ? t('Aus {service} verschickt die App keine Einladungen. Wähle ein Microsoft-Konto als Organisator oder entferne die Teilnehmer.', { service })
                : noAddress.length
                  ? t('Für {names} ist keine Adresse bekannt, nur ein Blocker ist möglich', { names: names(noAddress) })
                  : undefined

  const onStartTime = (v: string) => {
    // Dauer beibehalten, wie in Teams
    const dur = endAt(endTime) - toMs(date, startTime)
    setStartTime(v)
    if (dur > 0) setEndTime(timeValue(toMs(date, v) + dur))
  }

  const save = async () => {
    if (problem || busy) return
    setBusy(true)
    setError(undefined)
    const created = [...done]
    try {
      const plan = planEvents(
        {
          subject: subject.trim(),
          start,
          end,
          isAllDay: allDay,
          location: location.trim() || undefined,
          attendees: addresses,
          teamsMeeting,
          body: body.trim() || undefined
        },
        accountIds,
        others,
        (id) => accounts.find((a) => a.id === id)?.upn
      )
      // Nacheinander: Der Organisator zuerst, damit ein Blocker nie ohne den eigentlichen Termin entsteht
      for (const p of plan) {
        if (created.includes(p.accountId)) continue
        const calendarId = targetOf(p.accountId).calendarId
        await api.createEvent(p.accountId, calendarId ? { ...p.event, calendarId } : p.event)
        created.push(p.accountId)
      }
      onCreated(accountIds.map(targetOf))
    } catch (e) {
      setDone(created)
      const ok = created.map((id) => accounts.find((a) => a.id === id))
      setError(ok.length ? t('In {names} angelegt. {error}', { names: names(ok), error: ipcErrorText(e) }) : ipcErrorText(e))
      setBusy(false)
    }
  }

  // Nach einem Teilerfolg sind die Felder fest, sonst stimmten die Kalender nicht mehr überein
  const locked = busy || done.length > 0
  // Schließen nach einem Teilerfolg lädt den Kalender trotzdem neu
  const close = () => (done.length ? onCreated(done.map(targetOf)) : onClose())
  // Die Auswahl braucht es bei mehreren Konten oder mehreren Kalendern in einem
  const choose = accounts.length > 1 || writable(accounts[0]?.id ?? '').length > 1

  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && !busy && close()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <DialogBody>
            <DialogTitle>{t('Neuer Termin')}</DialogTitle>
            <DialogContent className="new-event">
              {choose && (
                <Field label={t('Kalender')} hint={extra.length || accounts.length < 2 ? undefined : t('Mehrere Konten möglich.')}>
                  <CalendarPicker
                    accounts={accounts}
                    accountIds={accountIds}
                    others={others}
                    writable={writable}
                    calendarFor={calendarFor}
                    color={color}
                    disabled={locked}
                    onChange={setAccountIds}
                    onCalendar={(id, calendarId) => setPicked((p) => ({ ...p, [id]: calendarId }))}
                  />
                </Field>
              )}
              {extra.length > 0 && (
                <Field
                  label={extra.length === 1 ? t('Im Kalender von {name}', { name: name(extra[0]) }) : t('In den weiteren Kalendern')}
                  hint={plain ? t('Aus {service} geht nur ein Blocker.', { service }) : undefined}
                >
                  <RadioGroup layout="horizontal" value={others} disabled={locked} onChange={(_e, d) => setOthers(d.value as OtherAccountsMode)}>
                    <Radio value="block" label={t('Nur blocken')} />
                    <Radio value="invite" label={t('Einladen')} disabled={plain} />
                  </RadioGroup>
                </Field>
              )}
              <Field label={t('Titel')} required>
                <Input disabled={locked} autoFocus value={subject} onChange={(_e, d) => setSubject(d.value)} placeholder={t('Titel hinzufügen')} />
              </Field>
              <div className="new-event-row">
                <Field label={allDay ? t('Von') : t('Datum')}>
                  <Input disabled={locked} type="date" value={date} onChange={(_e, d) => {
                    setDate(d.value)
                    if (d.value > endDate) setEndDate(d.value)
                  }} />
                </Field>
                {allDay ? (
                  <Field label={t('Bis')}>
                    <Input disabled={locked} type="date" value={endDate} min={date} onChange={(_e, d) => setEndDate(d.value)} />
                  </Field>
                ) : (
                  <>
                    <Field label={t('Beginn')}>
                      <Input disabled={locked} type="time" step={300} value={startTime} onChange={(_e, d) => onStartTime(d.value)} />
                    </Field>
                    <Field label={t('Ende')}>
                      <Input disabled={locked} type="time" step={300} value={endTime} onChange={(_e, d) => setEndTime(d.value)} />
                    </Field>
                  </>
                )}
              </div>
              <div className="new-event-row">
                <Switch
                  disabled={locked}
                  label={t('Ganztägig')}
                  checked={allDay}
                  onChange={(_e, d) => {
                    setAllDay(d.checked)
                    // Ganztägig ist meist Urlaub oder ein Hinweis, keine Besprechung
                    if (d.checked) setTeams(false)
                  }}
                />
                <Switch disabled={locked || plain} label={t('Teams-Besprechung')} checked={teamsMeeting} onChange={(_e, d) => setTeams(d.checked)} />
              </div>
              <Field
                label={t('Teilnehmer##Termin')}
                hint={
                  plain
                    ? t('{service}-Termine verschickt die App ohne Einladungen.', { service })
                    : addresses.length
                    ? tn(addresses.length, '{account} verschickt Einladungen an {n} Person.', '{account} verschickt Einladungen an {n} Personen.', {
                        account: account ? accountTitle(account).name : t('Das Konto')
                      })
                    : t('Namen eingeben und Person wählen oder E-Mail-Adresse eingeben. Leer lassen für einen Termin nur für dich.')
                }
              >
                <AttendeesInput
                  accountId={account?.status === 'ready' && !plain ? account.id : undefined}
                  ownAddress={account?.upn}
                  disabled={locked || (plain && !attendees.length && !attendeeText)}
                  value={attendees}
                  onChange={setAttendees}
                  text={attendeeText}
                  onTextChange={setAttendeeText}
                  placeholder={t('Name oder E-Mail-Adresse')}
                />
              </Field>
              <Field label={t('Ort')}>
                <Input disabled={locked} value={location} onChange={(_e, d) => setLocation(d.value)} placeholder={t('Ort hinzufügen')} />
              </Field>
              <Field label={t('Beschreibung')}>
                <Textarea disabled={locked} value={body} onChange={(_e, d) => setBody(d.value)} resize="vertical" />
              </Field>
              {error && <div className="new-event-error">{error}</div>}
            </DialogContent>
            <DialogActions>
              <Button disabled={busy} onClick={close}>
                {t('Abbrechen')}
              </Button>
              <Button type="submit" appearance="primary" disabled={!!problem || busy} title={problem} style={{ whiteSpace: 'nowrap' }}>
                {busy ? t('Wird gespeichert …') : done.length ? t('Erneut versuchen') : invites ? t('Senden') : t('Speichern')}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  )
}

function AccountLabel({ a, dot, stacked }: { a?: AccountInfo; dot?: string; stacked?: boolean }): JSX.Element {
  if (!a) return <span>{t('Konto wählen')}</span>
  // In der Liste steht die Adresse unter dem Namen, damit Name, Adresse und Knopf nebeneinander Platz haben
  if (stacked)
    return (
      <span className="cal-picker-item cal-picker-stacked">
        {dot && <span className="acct-dot" style={{ background: dot } as CSSProperties} />}
        <span className="cal-picker-acct">
          <span className="cal-picker-name">{accountTitle(a).name}</span>
          {a.upn && <span className="cal-picker-sub">{a.upn}</span>}
        </span>
      </span>
    )
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
      {dot && <span className="acct-dot" style={{ background: dot } as CSSProperties} />}
      <span>{accountTitle(a).name}</span>
      {a.upn && <span style={{ color: 'var(--fg-3)', fontSize: 12 }}>{a.upn}</span>}
    </span>
  )
}

// Kalender mit seinem Konto, zugeklappt in der Auswahl
function TargetLabel({ a, cal, dot, compact }: { a: AccountInfo; cal?: CalendarInfo; dot: string; compact?: boolean }): JSX.Element {
  return (
    <span className="cal-picker-item">
      <span className="acct-dot" style={{ background: dot } as CSSProperties} />
      <span className="cal-picker-name">{cal?.name || accountTitle(a).name}</span>
      {cal?.name && <span className="cal-picker-sub">{compact ? accountTitle(a).name : `${accountTitle(a).name}${a.upn ? ` · ${a.upn}` : ''}`}</span>}
    </span>
  )
}

// Kalender des Termins: zugeklappt die gewählten Kalender, ab zweien mit der Rolle ihres Kontos,
// aufgeklappt alle Konten zum Anhaken. Ein Konto mit mehreren Kalendern zeigt sie einzeln, gewählt ist
// darin genau einer. Der Organisator trägt das Abzeichen, jedes weitere gewählte Konto einen Knopf, der es
// zum Organisator macht. Ein Kalender bleibt immer gewählt.
function CalendarPicker({
  accounts,
  accountIds,
  others,
  writable,
  calendarFor,
  color,
  disabled,
  onChange,
  onCalendar
}: {
  accounts: AccountInfo[]
  accountIds: string[]
  others: OtherAccountsMode
  writable: (accountId: string) => CalendarInfo[]
  calendarFor: (accountId: string) => CalendarInfo | undefined
  color: (accountId: string, calendar?: CalendarInfo) => string
  disabled?: boolean
  onChange: (ids: string[]) => void
  onCalendar: (accountId: string, calendarId: string) => void
}): JSX.Element {
  const rowId = useId()
  // Beschriftung und Hinweis des umgebenden Field an den Knopf binden. aria-labelledby statt nur
  // label for, damit Konten und Rollen unten mit in den Namen kommen.
  const field = useFieldControlProps_unstable<{ id?: string; 'aria-labelledby'?: string }>({})
  const role = (id: string) => (id === accountIds[0] ? 'organizer' : others === 'invite' ? 'invited' : 'blocker')
  const toggle = (id: string, on: boolean) => {
    const next = on ? (accountIds.includes(id) ? accountIds : [...accountIds, id]) : accountIds.filter((x) => x !== id)
    if (next.length) onChange(next)
  }
  // Einzeln wählbare Kalender nur, wo der Termin selbst hineinkommt (nicht bei einer Einladung)
  const several = (id: string) => writable(id).length > 1 && !(accountIds.includes(id) && role(id) === 'invited')
  const chosen = accountIds.map((id) => accounts.find((a) => a.id === id)).filter((a): a is AccountInfo => !!a)
  const shownCal = (a: AccountInfo) => (several(a.id) ? calendarFor(a.id) : undefined)
  const organizerButton = (a: AccountInfo, focusId: string) => (
    <Button
      size="small"
      appearance="subtle"
      className="cal-role"
      onClick={() => {
        onChange([a.id, ...accountIds.filter((x) => x !== a.id)])
        // Der Knopf verschwindet, der Fokus bleibt in der Zeile, damit Escape die Liste schließt
        requestAnimationFrame(() => document.getElementById(focusId)?.focus())
      }}
    >
      {t('Als Organisator')}
    </Button>
  )
  return (
    <Popover positioning={{ position: 'below', align: 'start', matchTargetSize: 'width' }} trapFocus>
      <PopoverTrigger disableButtonEnhancement>
        <button
          type="button"
          className="cal-picker"
          disabled={disabled}
          aria-haspopup="dialog"
          {...field}
          aria-labelledby={[field['aria-labelledby'], `${rowId}-value`].filter(Boolean).join(' ')}
        >
          <span className="cal-picker-list" id={`${rowId}-value`}>
            {chosen.length === 1 ? (
              shownCal(chosen[0]) ? (
                <TargetLabel a={chosen[0]} cal={shownCal(chosen[0])} dot={color(chosen[0].id, calendarFor(chosen[0].id))} />
              ) : (
                <AccountLabel a={chosen[0]} dot={color(chosen[0].id, calendarFor(chosen[0].id))} />
              )
            ) : chosen.length ? (
              chosen.map((a) => (
                <span key={a.id} className="cal-picker-item">
                  <TargetLabel a={a} cal={shownCal(a)} dot={color(a.id, shownCal(a) ?? calendarFor(a.id))} compact />
                  <RoleLabel role={role(a.id)} />
                </span>
              ))
            ) : (
              <span>{t('Konto wählen')}</span>
            )}
          </span>
          <ChevronDownRegular className="cal-picker-chevron" />
        </button>
      </PopoverTrigger>
      <PopoverSurface className="cal-picker-pop" aria-label={t('Kalender')}>
        {/* Die Kästchen hier gehören nicht zum Feld „Kalender“: Sonst bekämen sie ohne eigene id dessen id, und
            ein Klick auf ihre Beschriftung ginge an den Knopf oben und schlösse die Liste */}
        <FieldContextProvider value={undefined}>
          {accounts.map((a) => {
            const on = accountIds.includes(a.id)
            const blocked = a.status !== 'ready' && !on
            const cals = writable(a.id)
            const current = calendarFor(a.id)
            const badge = on && a.id === accountIds[0] ? <RoleLabel role="organizer" /> : null
            if (!several(a.id)) {
              return (
                <div key={a.id} className="cal-picker-row">
                  <Checkbox
                    id={`${rowId}-${a.id}`}
                    checked={on}
                    // Ein gewähltes Konto bleibt abwählbar, auch ohne beschreibbaren Kalender
                    disabled={!on && (blocked || !cals.length)}
                    onChange={(_e, d) => toggle(a.id, !!d.checked)}
                    label={<AccountLabel a={a} dot={color(a.id, cals.length === 1 ? cals[0] : undefined)} stacked />}
                  />
                  {badge ?? (on ? organizerButton(a, `${rowId}-${a.id}`) : null)}
                </div>
              )
            }
            return (
              <div key={a.id} role="group" aria-labelledby={`${rowId}-${a.id}-head`}>
                <div className="cal-picker-row cal-picker-head">
                  <span id={`${rowId}-${a.id}-head`}>
                    <AccountLabel a={a} stacked />
                  </span>
                  {badge ?? (on ? organizerButton(a, `${rowId}-${a.id}`) : null)}
                </div>
                {cals.map((c) => {
                  const checked = on && current?.id === c.id
                  return (
                    <div key={c.id} className="cal-picker-row cal-picker-cal">
                      <Checkbox
                        // Jedes Kästchen braucht eine id: Mit id={undefined} bliebe das Eingabefeld ohne id, und ein Klick
                        // auf die Beschriftung liefe ins Leere. Der gewählte Kalender trägt die id der Zeile (Fokus nach dem Knopf).
                        id={checked ? `${rowId}-${a.id}` : `${rowId}-${a.id}-${c.id}`}
                        checked={checked}
                        disabled={blocked}
                        onChange={(_e, d) => {
                          if (d.checked) {
                            onCalendar(a.id, c.id)
                            toggle(a.id, true)
                          } else toggle(a.id, false)
                        }}
                        label={
                          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
                            <span className="acct-dot" style={{ background: color(a.id, c) } as CSSProperties} />
                            <span>{c.name}</span>
                          </span>
                        }
                      />
                    </div>
                  )
                })}
              </div>
            )
          })}
        </FieldContextProvider>
      </PopoverSurface>
    </Popover>
  )
}

function RoleLabel({ role }: { role: 'organizer' | 'invited' | 'blocker' }): JSX.Element {
  if (role === 'organizer')
    return (
      <Badge appearance="tint" color="brand" size="small" className="cal-role">
        {t('Organisator')}
      </Badge>
    )
  return <span className="cal-role cal-role-other">{role === 'invited' ? t('Eingeladen') : t('Blocker')}</span>
}
