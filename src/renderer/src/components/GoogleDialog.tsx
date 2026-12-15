import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Spinner } from '@fluentui/react-components'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { t } from '@shared/i18n'
import { api } from '../api'
import { ipcErrorText } from '../lib/calendar'

// Offen mit null (neues Konto) oder der Adresse eines Kontos, dessen Anmeldung nicht mehr gilt
const useGoogleDialog = create<{ email?: string | null }>(() => ({}))

export function openGoogleDialog(email: string | null = null): void {
  useGoogleDialog.setState({ email })
}

// Google-Konto hinzufügen oder neu anmelden. Die Anmeldung läuft im Browser, der Dialog wartet auf die Rückkehr.
export function GoogleDialog(): JSX.Element | null {
  const email = useGoogleDialog((s) => s.email)
  if (email === undefined) return null
  return <GoogleForm key={email ?? ''} renew={email} onClose={() => useGoogleDialog.setState({ email: undefined })} />
}

function GoogleForm({ renew, onClose }: { renew: string | null; onClose: () => void }): JSX.Element {
  // undefined: noch unbekannt, ob der Build die OAuth-Anwendung der App mitbringt
  const [builtIn, setBuiltIn] = useState<boolean>()
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    void api.googleSignInInfo().then((i) => setBuiltIn(i.builtInClient))
  }, [])

  const start = async () => {
    setBusy(true)
    setError(undefined)
    try {
      // Die Adresse wählt bei Google gleich das richtige Konto aus
      await api.addGoogleAccount({ email: renew ?? (address.trim() || undefined) })
      onClose()
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }

  const cancel = () => {
    if (busy) void api.cancelGoogleSignIn()
    onClose()
  }

  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && cancel()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void start()
          }}
        >
          <DialogBody>
            <DialogTitle>{renew ? t('Bei Google neu anmelden') : t('Google-Konto hinzufügen')}</DialogTitle>
            <DialogContent className="icloud-form">
              <p>
                {renew
                  ? t('Google nimmt die gespeicherte Anmeldung für {account} nicht mehr an. Melde dich im Browser neu an.', { account: renew })
                  : t('Plenum zeigt dann deine Gmail-Mails und deinen Google Kalender neben den anderen Konten. Senden geht mit Google noch nicht.')}
              </p>
              {builtIn === false ? (
                <div className="google-error">{t('Dieser Build von Plenum kann sich nicht mit Google verbinden.')}</div>
              ) : (
                <>
                  {!renew && (
                    <Field label={t('Gmail-Adresse')}>
                      <Input type="email" value={address} disabled={busy} placeholder="name@gmail.com" autoFocus onChange={(_e, d) => setAddress(d.value)} />
                    </Field>
                  )}
                  <p>
                    {t('Die Anmeldung läuft im Browser direkt bei Google. Lass dort die Haken für Gmail und Kalender gesetzt.')}{' '}
                    {t('Zeigt Google den Hinweis, dass die App nicht überprüft ist, geht es unter „Erweitert“ weiter.')}
                  </p>
                </>
              )}
              {busy && (
                <div className="row" style={{ gap: 8 }}>
                  <Spinner size="tiny" />
                  <span>{t('Warte auf die Anmeldung im Browser …')}</span>
                </div>
              )}
              {error && <div className="google-error">{error}</div>}
            </DialogContent>
            <DialogActions>
              <Button onClick={cancel}>{t('Abbrechen')}</Button>
              <Button type="submit" appearance="primary" style={{ whiteSpace: 'nowrap' }} disabled={busy || !builtIn}>
                {t('Im Browser anmelden')}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  )
}
