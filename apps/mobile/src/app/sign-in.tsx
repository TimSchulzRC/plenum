// Anmeldung am Plenum-Konto wie in der App auf dem Mac: Mailadresse, dann der sechsstellige Code aus der
// Mail (iOS schlägt ihn über der Tastatur vor). Ein eigener Plenum-Server lässt sich unter „Anderer Server“
// eintragen.
import * as Haptics from 'expo-haptics'
import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { ActivityIndicator, Image, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { t } from '@shared/i18n'
import { AuthError, EMAIL, normalizeServerUrl, siteUrlFor, type ServerEndpoints } from '../logic/auth-client'
import { registerPush } from '../lib/push'
import { builtInServer, chooseServer, requestCode, useSession, verifyCode, VersionMismatch } from '../lib/session'
import { C, GUTTER } from '../ui/theme'

function message(e: unknown): string {
  if (e instanceof VersionMismatch) return e.appTooOld ? t('Diese App ist älter als der Plenum-Server. Bitte aktualisiere sie.') : t('Dieser Plenum-Server unterstützt die iPhone-App noch nicht. Versuche es später noch einmal.')
  if (e instanceof AuthError) {
    switch (e.kind) {
      case 'invalid-code':
        return t('Der Code stimmt nicht.')
      case 'expired':
        return t('Der Code ist abgelaufen. Fordere einen neuen an.')
      case 'too-many':
        return t('Zu viele Versuche. Warte kurz und versuche es dann erneut.')
      case 'mail':
        return t('Der Plenum-Server kann gerade keine Mails senden.')
      case 'network':
        return t('Keine Verbindung zum Plenum-Server.')
      default:
        return t('Das hat nicht geklappt.')
    }
  }
  return t('Das hat nicht geklappt.')
}

export default function SignInScreen() {
  const session = useSession()
  const server = session.status === 'signed-out' ? session.server : undefined
  const expired = session.status === 'signed-out' && session.expired
  const [step, setStep] = useState<'email' | 'code' | 'server'>(server ? 'email' : 'server')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(expired ? t('Die Anmeldung ist abgelaufen. Bitte melde dich neu an.') : undefined)
  const [serverUrl, setServerUrl] = useState(server?.url ?? '')
  const [siteUrl, setSiteUrl] = useState(server && server.siteUrl !== siteUrlFor(server.url) ? server.siteUrl : '')
  const codeInput = useRef<ComponentRef<typeof TextInput>>(null)

  const fail = (e: unknown) => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    setError(message(e))
  }

  const sendCode = async () => {
    if (!server || !EMAIL.test(email.trim())) return
    setBusy(true)
    setError(undefined)
    try {
      await requestCode(server, email.trim())
      setStep('code')
      setCode('')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const submitCode = async (value: string) => {
    if (!server || value.length !== 6) return
    setBusy(true)
    setError(undefined)
    try {
      await verifyCode(server, email.trim(), value)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      // Einmal nach der Anmeldung: Erlaubnis für Mitteilungen
      setTimeout(() => void registerPush(true), 800)
    } catch (e) {
      setCode('')
      setBusy(false)
      fail(e)
    }
  }

  useEffect(() => {
    if (step === 'code') setTimeout(() => codeInput.current?.focus(), 300)
  }, [step])

  const saveServer = async () => {
    const url = normalizeServerUrl(serverUrl)
    const site = siteUrl.trim() ? normalizeServerUrl(siteUrl) : url && siteUrlFor(url)
    if (!url || !site) {
      setError(t('Die Adresse sieht nicht nach einem Plenum-Server aus.'))
      return
    }
    const next: ServerEndpoints = { url, siteUrl: site }
    setError(undefined)
    await chooseServer(next)
    setStep('email')
  }

  const built = builtInServer()
  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Image source={require('../../assets/icon.png')} style={styles.icon} />
        <Text style={styles.title}>{step === 'code' ? t('Code eingeben') : step === 'server' ? t('Plenum-Server') : t('Bei Plenum anmelden')}</Text>
        <Text style={styles.lead}>
          {step === 'code'
            ? t('Wir haben einen Code an {email} geschickt.', { email: email.trim() })
            : step === 'server'
              ? t('Adresse deines Plenum-Servers, etwa https://name.convex.cloud. Selbst gehostet braucht es auch die Site-Adresse.')
              : t('Mit dem Plenum-Konto, mit dem du auch auf dem Mac oder PC angemeldet bist.')}
        </Text>

        {step === 'email' ? (
          <TextInput
            autoCapitalize="none"
            autoComplete="email"
            autoCorrect={false}
            autoFocus
            editable={!busy}
            inputMode="email"
            onChangeText={setEmail}
            onSubmitEditing={() => void sendCode()}
            placeholder={t('E-Mail-Adresse')}
            placeholderTextColor={C.placeholder}
            returnKeyType="next"
            style={styles.field}
            textContentType="emailAddress"
            value={email}
          />
        ) : step === 'code' ? (
          <TextInput
            autoComplete="one-time-code"
            editable={!busy}
            inputMode="numeric"
            maxLength={6}
            onChangeText={(v) => {
              const digits = v.replace(/\D/g, '').slice(0, 6)
              setCode(digits)
              if (digits.length === 6) void submitCode(digits)
            }}
            placeholder="000000"
            placeholderTextColor={C.placeholder}
            ref={codeInput}
            style={[styles.field, styles.code]}
            textContentType="oneTimeCode"
            value={code}
          />
        ) : (
          <View style={styles.serverFields}>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              inputMode="url"
              onChangeText={setServerUrl}
              placeholder="https://…convex.cloud"
              placeholderTextColor={C.placeholder}
              style={styles.field}
              textContentType="URL"
              value={serverUrl}
            />
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              inputMode="url"
              onChangeText={setSiteUrl}
              placeholder={t('Site-Adresse (nur selbst gehostet)')}
              placeholderTextColor={C.placeholder}
              style={styles.field}
              textContentType="URL"
              value={siteUrl}
            />
          </View>
        )}

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Pressable
          accessibilityRole="button"
          disabled={busy || (step === 'email' && !EMAIL.test(email.trim())) || (step === 'code' && code.length !== 6) || (step === 'server' && !serverUrl.trim())}
          onPress={() => void (step === 'email' ? sendCode() : step === 'code' ? submitCode(code) : saveServer())}
          style={({ pressed }) => [styles.button, pressed && { opacity: 0.8 }, (busy || (step === 'email' && !EMAIL.test(email.trim()))) && styles.buttonDisabled]}
        >
          {busy ? <ActivityIndicator color={C.onAccent} /> : <Text style={styles.buttonText}>{step === 'email' ? t('Code senden') : step === 'code' ? t('Anmelden') : t('Übernehmen')}</Text>}
        </Pressable>

        {step === 'code' ? (
          <View style={styles.links}>
            <Pressable onPress={() => void sendCode()}>
              <Text style={styles.link}>{t('Neuen Code senden')}</Text>
            </Pressable>
            <Pressable onPress={() => setStep('email')}>
              <Text style={styles.link}>{t('Andere Adresse')}</Text>
            </Pressable>
          </View>
        ) : step === 'email' ? (
          <View style={styles.links}>
            <Pressable onPress={() => setStep('server')}>
              <Text style={styles.link}>{t('Anderer Server')}</Text>
            </Pressable>
          </View>
        ) : server || built ? (
          <View style={styles.links}>
            {built ? (
              <Pressable
                onPress={() => {
                  void chooseServer(null)
                  setStep('email')
                }}
              >
                <Text style={styles.link}>{t('Standard-Server verwenden')}</Text>
              </Pressable>
            ) : null}
            {server ? (
              <Pressable onPress={() => setStep('email')}>
                <Text style={styles.link}>{t('Abbrechen')}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {/* Nur ein selbst eingetragener Server steht da, der aus dem Build ist der Normalfall */}
        {server && step !== 'server' && server.url !== built?.url ? <Text style={styles.server}>{new URL(server.url).host}</Text> : null}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.plain },
  content: { flexGrow: 1, gap: 14, justifyContent: 'center', padding: GUTTER * 2, paddingBottom: 80 },
  icon: { alignSelf: 'center', borderCurve: 'continuous', borderRadius: 22, height: 96, marginBottom: 8, width: 96 },
  title: { color: C.label, fontSize: 30, fontWeight: '700', textAlign: 'center' },
  lead: { color: C.secondary, fontSize: 16, lineHeight: 22, marginBottom: 8, textAlign: 'center' },
  serverFields: { gap: 10 },
  field: { backgroundColor: C.plainSecondary, borderCurve: 'continuous', borderRadius: 14, color: C.label, fontSize: 17, paddingHorizontal: 16, paddingVertical: 14 },
  code: { fontSize: 28, fontVariant: ['tabular-nums'], letterSpacing: 10, textAlign: 'center' },
  error: { color: C.red, fontSize: 14, textAlign: 'center' },
  button: { alignItems: 'center', backgroundColor: C.accentFill, borderCurve: 'continuous', borderRadius: 26, justifyContent: 'center', minHeight: 52 },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: C.onAccent, fontSize: 17, fontWeight: '600' },
  links: { alignItems: 'center', flexDirection: 'row', gap: 24, justifyContent: 'center', marginTop: 4 },
  link: { color: C.accent, fontSize: 15 },
  server: { color: C.tertiary, fontSize: 12, marginTop: 12, textAlign: 'center' }
})
