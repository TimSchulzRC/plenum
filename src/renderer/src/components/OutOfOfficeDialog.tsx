// Abwesenheit planen wie in Teams: automatische Antworten im Postfach, auf Wunsch nur in einem Zeitraum.
// Exchange schaltet sie selbst ein und aus, Teams zeigt in der Zeit den lila Status „Nicht im Büro“.
// Plenum muss dafür nicht laufen. Gilt je Hauptkonto, Gastmandanten teilen sich das Postfach des Hauptkontos.
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Option,
  Radio,
  RadioGroup,
  Spinner,
  Switch,
  Textarea
} from '@fluentui/react-components'
import { useEffect, useState } from 'react'
import { accountTitle } from '@shared/accounts'
import { t } from '@shared/i18n'
import { defaultRange, keepOrReplace, outOfOfficeState, replyText } from '@shared/out-of-office'
import type { AccountInfo, OutOfOffice } from '@shared/types'
import { api } from '../api'
import { ipcErrorText, localTime } from '../lib/calendar'

const pad = (n: number) => String(n).padStart(2, '0')
const dateValue = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const timeValue = (ms: number) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

interface Form {
  on: boolean
  scheduled: boolean
  startDate: string
  startTime: string
  endDate: string
  endTime: string
  message: string
  external: boolean
  audience: 'contactsOnly' | 'all'
  externalMessage: string
}

// Ein abgelaufener Zeitraum zählt als aus: Der Dialog schlägt dann einen neuen vor
export function formFrom(o: OutOfOffice, now: number): Form {
  const state = outOfOfficeState(o, now)
  const active = state === 'on' || state === 'planned'
  const fallback = defaultRange(now)
  const start = active && o.status === 'scheduled' && o.start != null ? o.start : fallback.start
  const end = active && o.status === 'scheduled' && o.end != null ? o.end : fallback.end
  return {
    on: active,
    scheduled: !active || o.status === 'scheduled',
    startDate: dateValue(start),
    startTime: timeValue(start),
    endDate: dateValue(end),
    endTime: timeValue(end),
    message: replyText(o.internalMessage),
    external: o.externalAudience !== 'none',
    audience: o.externalAudience === 'contactsOnly' ? 'contactsOnly' : 'all',
    externalMessage: replyText(o.externalMessage)
  }
}

export function OutOfOfficeDialog({ accounts, accountId: initial, onClose }: { accounts: AccountInfo[]; accountId: string; onClose: () => void }): JSX.Element {
  const [accountId, setAccountId] = useState(initial)
  const [loaded, setLoaded] = useState<OutOfOffice>()
  const [form, setForm] = useState<Form>()
  const [loadError, setLoadError] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    setLoaded(undefined)
    setForm(undefined)
    setLoadError(undefined)
    setError(undefined)
    api
      .getOutOfOffice(accountId)
      .then((o) => {
        if (!live) return
        setLoaded(o)
        setForm(formFrom(o, Date.now()))
      })
      .catch((e) => live && setLoadError(ipcErrorText(e)))
    return () => {
      live = false
    }
  }, [accountId])

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f))
  const start = form ? localTime(form.startDate, form.startTime) : 0
  const end = form ? localTime(form.endDate, form.endTime) : 0
  const timeProblem =
    !form?.on || !form.scheduled
      ? undefined
      : !form.startDate || !form.startTime || !form.endDate || !form.endTime
        ? t('Beginn und Ende angeben')
        : end <= start
          ? t('Das Ende muss nach dem Beginn liegen')
          : end <= Date.now()
            ? t('Das Ende liegt in der Vergangenheit.')
            : undefined
  const messageProblem = form?.on && !form.message.trim() ? t('Ohne Antwort an deine Organisation zeigt Teams „Nicht im Büro“ nicht.') : undefined
  const problem = timeProblem ?? messageProblem

  const save = async () => {
    if (!form || !loaded || problem) return
    const next: OutOfOffice = {
      status: !form.on ? 'disabled' : form.scheduled ? 'scheduled' : 'alwaysEnabled',
      start: form.on && form.scheduled ? start : undefined,
      end: form.on && form.scheduled ? end : undefined,
      internalMessage: keepOrReplace(loaded.internalMessage, form.message),
      externalMessage: keepOrReplace(loaded.externalMessage, form.externalMessage),
      externalAudience: form.external ? form.audience : 'none'
    }
    setBusy(true)
    setError(undefined)
    try {
      await api.setOutOfOffice(accountId, next)
      onClose()
    } catch (e) {
      setError(ipcErrorText(e))
    } finally {
      setBusy(false)
    }
  }

  const locked = busy || !form
  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <DialogBody>
            <DialogTitle>{t('Abwesenheit planen')}</DialogTitle>
            <DialogContent className="new-event ooo">
              {accounts.length > 1 && (
                <Field label={t('Konto')}>
                  <Dropdown
                    disabled={busy}
                    value={accountTitle(accounts.find((a) => a.id === accountId) ?? accounts[0]).name}
                    selectedOptions={[accountId]}
                    onOptionSelect={(_e, d) => d.optionValue && setAccountId(d.optionValue)}
                  >
                    {accounts.map((a) => (
                      <Option key={a.id} value={a.id} text={accountTitle(a).name}>
                        {accountTitle(a).name}
                      </Option>
                    ))}
                  </Dropdown>
                </Field>
              )}
              {loadError ? (
                <div className="new-event-error">{t('Abwesenheit nicht abrufbar: {error}', { error: loadError })}</div>
              ) : !form ? (
                <Spinner size="small" label={t('Wird geladen …')} />
              ) : (
                <>
                  <Field hint={t('Teams zeigt dich in dieser Zeit als „Nicht im Büro“. Exchange schaltet das selbst ein und aus, Plenum muss dafür nicht laufen.')}>
                    <Switch disabled={locked} label={t('Automatische Antworten aktivieren')} checked={form.on} onChange={(_e, d) => set({ on: d.checked })} />
                  </Field>
                  <Checkbox
                    disabled={locked || !form.on}
                    label={t('Nur in diesem Zeitraum')}
                    checked={form.scheduled}
                    onChange={(_e, d) => set({ scheduled: !!d.checked })}
                  />
                  {form.scheduled && (
                    <>
                      <div className="new-event-row">
                        <Field label={t('Beginn')}>
                          <Input disabled={locked || !form.on} type="date" value={form.startDate} onChange={(_e, d) => set({ startDate: d.value, ...(d.value > form.endDate ? { endDate: d.value } : {}) })} />
                        </Field>
                        <Field label={t('Uhrzeit')}>
                          <Input disabled={locked || !form.on} type="time" step={300} value={form.startTime} onChange={(_e, d) => set({ startTime: d.value })} />
                        </Field>
                      </div>
                      <div className="new-event-row">
                        <Field label={t('Ende')} validationMessage={timeProblem}>
                          <Input disabled={locked || !form.on} type="date" min={form.startDate} value={form.endDate} onChange={(_e, d) => set({ endDate: d.value })} />
                        </Field>
                        <Field label={t('Uhrzeit')}>
                          <Input disabled={locked || !form.on} type="time" step={300} value={form.endTime} onChange={(_e, d) => set({ endTime: d.value })} />
                        </Field>
                      </div>
                    </>
                  )}
                  <Field label={t('Antwort an Personen in deiner Organisation')} hint={t('Teams zeigt sie auch als Notiz auf deinem Profil.')} validationMessage={messageProblem}>
                    <Textarea disabled={locked} rows={4} resize="vertical" value={form.message} onChange={(_e, d) => set({ message: d.value })} placeholder={t('Ich bin bis … nicht erreichbar.')} />
                  </Field>
                  <Checkbox
                    disabled={locked}
                    label={t('Auch außerhalb meiner Organisation antworten')}
                    checked={form.external}
                    onChange={(_e, d) => set({ external: !!d.checked })}
                  />
                  {form.external && (
                    <>
                      <RadioGroup layout="horizontal" disabled={locked} value={form.audience} onChange={(_e, d) => set({ audience: d.value as Form['audience'] })}>
                        <Radio value="contactsOnly" label={t('Nur meinen Kontakten')} />
                        <Radio value="all" label={t('Allen externen Absendern')} />
                      </RadioGroup>
                      <Field label={t('Antwort nach außen')}>
                        <Textarea disabled={locked} rows={4} resize="vertical" value={form.externalMessage} onChange={(_e, d) => set({ externalMessage: d.value })} />
                      </Field>
                    </>
                  )}
                </>
              )}
              {error && <div className="new-event-error">{error}</div>}
            </DialogContent>
            <DialogActions>
              <Button disabled={busy} onClick={onClose}>
                {t('Abbrechen')}
              </Button>
              <Button type="submit" appearance="primary" disabled={!form || !!problem || busy} title={problem} style={{ whiteSpace: 'nowrap' }}>
                {busy ? t('Wird gespeichert …') : t('Speichern')}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  )
}
