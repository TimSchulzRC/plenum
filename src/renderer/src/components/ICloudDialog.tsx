import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input } from '@fluentui/react-components'
import { Open16Regular } from '@fluentui/react-icons'
import { useState } from 'react'
import { create } from 'zustand'
import { t } from '@shared/i18n'
import { api } from '../api'
import { ipcErrorText } from '../lib/calendar'

// Wo Apple app-spezifische Passwörter anlegt (Anmelden und Sicherheit)
const APPLE_PASSWORDS = 'https://account.apple.com/account/manage/section/security'

// Offen mit null (neues Konto) oder der Apple-ID eines Kontos, dessen Passwort nicht mehr gilt oder
// (missing) auf diesem Gerät noch fehlt, weil das Konto vom Plenum-Konto kam
const useICloudDialog = create<{ appleId?: string | null; missing?: boolean }>(() => ({}))

export function openICloudDialog(appleId: string | null = null, missing = false): void {
  useICloudDialog.setState({ appleId, missing })
}

// iCloud-Konto hinzufügen oder sein Passwort ersetzen. Die App prüft die Anmeldung, bevor sie es speichert.
export function ICloudDialog(): JSX.Element | null {
  const appleId = useICloudDialog((s) => s.appleId)
  const missing = useICloudDialog((s) => !!s.missing)
  if (appleId === undefined) return null
  return <ICloudForm key={appleId ?? ''} renew={appleId} missing={missing} onClose={() => useICloudDialog.setState({ appleId: undefined, missing: false })} />
}

function ICloudForm({ renew, missing, onClose }: { renew: string | null; missing: boolean; onClose: () => void }): JSX.Element {
  const [appleId, setAppleId] = useState(renew ?? '')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const save = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await api.addICloudAccount(appleId, password)
      onClose()
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <DialogBody>
            <DialogTitle>{renew && missing ? t('Passwort für iCloud') : renew ? t('Neues Passwort für iCloud') : t('iCloud-Konto hinzufügen')}</DialogTitle>
            <DialogContent className="icloud-form">
              <p>
                {renew && missing
                  ? t('Das Konto kommt aus deinem Plenum-Konto. Passwörter gleicht Plenum nicht ab, gib das app-spezifische Passwort deshalb auf diesem Gerät ein. Ein vorhandenes geht, du kannst auch ein neues anlegen.')
                  : renew
                    ? t('iCloud nimmt das gespeicherte Passwort nicht mehr an. Leg ein neues app-spezifisches Passwort an und gib es hier ein.')
                    : t('Plenum zeigt dann deine iCloud-Mails und deinen iCloud-Kalender neben den Microsoft-Konten. Senden geht mit iCloud noch nicht.')}
              </p>
              <p>
                {t('Apple lässt andere Apps nur mit einem app-spezifischen Passwort zu, nicht mit dem Passwort deiner Apple-ID. Du legst es unter account.apple.com › Anmelden und Sicherheit › App-spezifische Passwörter an, zum Beispiel mit dem Namen „Plenum“.')}
              </p>
              <Button size="small" icon={<Open16Regular />} iconPosition="after" onClick={() => void api.openExternal(APPLE_PASSWORDS)}>
                {t('account.apple.com öffnen')}
              </Button>
              <Field label={t('Apple-ID')}>
                <Input
                  type="email"
                  value={appleId}
                  disabled={!!renew || busy}
                  placeholder="name@icloud.com"
                  autoFocus={!renew}
                  onChange={(_e, d) => setAppleId(d.value)}
                />
              </Field>
              <Field label={t('App-spezifisches Passwort')} validationMessage={error} validationState={error ? 'error' : 'none'}>
                <Input type="password" value={password} disabled={busy} placeholder="xxxx-xxxx-xxxx-xxxx" autoFocus={!!renew} onChange={(_e, d) => setPassword(d.value)} />
              </Field>
            </DialogContent>
            <DialogActions>
              <Button disabled={busy} onClick={onClose}>
                {t('Abbrechen')}
              </Button>
              <Button type="submit" appearance="primary" disabled={busy || !appleId.trim() || !password.trim()}>
                {busy ? t('Wird geprüft …') : renew ? t('Speichern') : t('Hinzufügen')}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  )
}
