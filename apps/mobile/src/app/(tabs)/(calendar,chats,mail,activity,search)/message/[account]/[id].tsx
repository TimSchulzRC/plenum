// Eine Mail wie in Mail auf dem iPhone: Absender und Betreff oben, der Text in einer WebView, die so hoch wird
// wie die Mail (die Seite scrollt als Ganzes). Skripte der Mail laufen nie, Links öffnen in Safari im Blatt.
// Unten Archivieren, Löschen, Antworten und Neue E-Mail.
import { router, Stack, useLocalSearchParams } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, useColorScheme, View } from 'react-native'
import WebView from 'react-native-webview'
import { t } from '@shared/i18n'
import type { MailAddress } from '@shared/types'
import { longDate, clock } from '../../../../../logic/format'
import { hasRemoteContent, mailDocument, MEASURE_SCRIPT } from '../../../../../logic/mail-html'
import { archiveMail, deleteMail, setMailFlag, setMailRead } from '../../../../../lib/actions'
import { usePrefs } from '../../../../../lib/push'
import { isPersonMuted, mutePerson, unmutePerson } from '../../../../../logic/prefs'
import { useFindCached, usePhone } from '../../../../../lib/use-phone'
import { Avatar } from '../../../../../ui/avatar'
import { Empty, Icon, Screen } from '../../../../../ui/list'
import { composePath } from '../../../../../ui/mail'
import { errorText } from '../../../../../ui/status'
import { C, GUTTER } from '../../../../../ui/theme'

function names(list: MailAddress[]): string {
  return list.map((a) => a.name || a.address).join(', ')
}

export default function MessageScreen() {
  const params = useLocalSearchParams<{ account: string; id: string }>()
  const account = String(params.account)
  const id = String(params.id)
  const dark = useColorScheme() === 'dark'
  const args = useMemo(() => ({ account, messageId: id }), [account, id])
  const full = usePhone('mail', args)
  // Bis die ganze Mail da ist: Kopf aus der Liste
  const summary = useFindCached('mailList', (page, a) => (a.account === account ? page.items.find((m) => m.id === id) : undefined), [account, id])
  const mail = full.data ?? undefined
  const head = mail ?? summary
  const [height, setHeight] = useState(0)
  // Absender stummschalten: Mails tragen die Adresse, nicht die Teams-Kennung, darum gilt das nur für Mails
  const { prefs, save } = usePrefs()
  const sender = head?.from?.address
  const senderName = head?.from?.name || sender || ''
  const senderMuted = !!sender && isPersonMuted(prefs, sender)
  const [showAll, setShowAll] = useState(false)

  // Beim Öffnen gelesen, einmal
  const marked = useRef(false)
  useEffect(() => {
    if (marked.current || !head || head.isRead) return
    marked.current = true
    void setMailRead(account, head, true)
  }, [head?.id, head?.isRead])

  const [remote, setRemote] = useState(false)
  const blocked = !remote && !!mail && mail.bodyType === 'html' && hasRemoteContent(mail.body)
  const html = useMemo(() => (mail ? mailDocument(mail, { dark, remote }) : ''), [mail?.body, mail?.inlineImages, dark, remote])

  const archive = async () => {
    router.back()
    await archiveMail(account, id)
  }
  const remove = async () => {
    router.back()
    await deleteMail(account, id)
  }

  return (
    <>
      <Stack.Screen options={{ title: '' }} />
      {head ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu accessibilityLabel={t('Mehr')} icon="ellipsis">
            <Stack.Toolbar.MenuAction icon={head.flagged ? 'flag.slash' : 'flag'} onPress={() => void setMailFlag(account, head, !head.flagged)}>
              {head.flagged ? t('Markierung entfernen') : t('Markieren')}
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction icon="envelope.badge" onPress={() => void setMailRead(account, head, false).then(() => router.back())}>
              {t('Als ungelesen markieren')}
            </Stack.Toolbar.MenuAction>
            {sender ? (
              <Stack.Toolbar.MenuAction
                icon={senderMuted ? 'person.crop.circle.badge.checkmark' : 'person.crop.circle.badge.minus'}
                onPress={() => save(senderMuted ? unmutePerson(prefs, sender) : mutePerson(prefs, sender, senderName))}
              >
                {senderMuted ? t('{name} wieder benachrichtigen', { name: senderName }) : t('{name} stummschalten', { name: senderName })}
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      <Stack.Toolbar placement="bottom">
        <Stack.Toolbar.Button accessibilityLabel={t('Archivieren')} disabled={!head} icon="archivebox" onPress={() => void archive()} />
        <Stack.Toolbar.Button accessibilityLabel={t('Löschen')} disabled={!head} icon="trash" onPress={() => void remove()} />
        <Stack.Toolbar.Spacer />
        <Stack.Toolbar.Menu accessibilityLabel={t('Antworten')} disabled={!head} icon="arrowshape.turn.up.left">
          <Stack.Toolbar.MenuAction icon="arrowshape.turn.up.left" onPress={() => router.push(composePath('reply', account, id))}>
            {t('Antworten')}
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="arrowshape.turn.up.left.2" onPress={() => router.push(composePath('replyAll', account, id))}>
            {t('Allen antworten')}
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="arrowshape.turn.up.right" onPress={() => router.push(composePath('forward', account, id))}>
            {t('Weiterleiten')}
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button accessibilityLabel={t('Neue E-Mail')} icon="square.and.pencil" onPress={() => router.push(composePath('new', account))} />
      </Stack.Toolbar>
      <Screen style={styles.screen}>
        {head ? (
          <View style={styles.head}>
            <View style={styles.from}>
              <Avatar name={head.from?.name || head.from?.address || '?'} size={40} />
              <View style={styles.fromTexts}>
                <View style={styles.fromTop}>
                  <Text numberOfLines={1} selectable style={styles.sender}>
                    {head.from?.name || head.from?.address || t('(Unbekannt)')}
                  </Text>
                  <Text style={styles.date}>{clock(head.received)}</Text>
                </View>
                <Text numberOfLines={showAll ? undefined : 1} onPress={() => setShowAll((v) => !v)} style={styles.to}>
                  {t('An: {names}', { names: names(head.to) || '–' })}
                  {mail?.cc.length ? `\n${t('Cc: {names}', { names: names(mail.cc) })}` : ''}
                  {showAll && head.from?.address ? `\n${head.from.address}` : ''}
                </Text>
              </View>
            </View>
            <Text selectable style={styles.subject}>
              {head.subject || t('(Kein Betreff)')}
            </Text>
            <View style={styles.metaRow}>
              <Text style={styles.date}>{longDate(head.received)}</Text>
              {head.flagged ? <Icon color={C.orange} name="flag.fill" size={13} /> : null}
            </View>
            {mail?.attachments.filter((a) => !a.isInline).length ? (
              <View style={styles.files}>
                {mail.attachments
                  .filter((a) => !a.isInline)
                  .map((a) => (
                    <View key={a.id} style={styles.file}>
                      <Icon color={C.secondary} name="doc" size={16} />
                      <Text numberOfLines={1} style={styles.fileName}>
                        {a.name}
                      </Text>
                    </View>
                  ))}
              </View>
            ) : null}
          </View>
        ) : null}
        <View style={styles.separator} />
        {blocked ? (
          <View style={styles.blocked}>
            <Text style={styles.blockedText}>{t('Externe Bilder sind blockiert, damit der Absender nicht sieht, ob und wann du die Mail liest.')}</Text>
            <Text onPress={() => setRemote(true)} style={styles.blockedAction}>
              {t('Bilder anzeigen')}
            </Text>
          </View>
        ) : null}
        {mail ? (
          <WebView
            dataDetectorTypes={DETECT}
            injectedJavaScript={MEASURE_SCRIPT}
            javaScriptEnabled
            onMessage={(e) => {
              try {
                const h = (JSON.parse(e.nativeEvent.data) as { height?: number }).height
                if (h && Math.abs(h - height) > 2) setHeight(h)
              } catch {
                // keine Nachricht von MEASURE_SCRIPT
              }
            }}
            onShouldStartLoadWithRequest={(req) => {
              if (req.url === 'about:blank' || req.url.startsWith('data:')) return true
              if (/^(https?|mailto|tel):/i.test(req.url)) {
                if (req.url.startsWith('mailto:')) router.push(`/compose?kind=new&account=${encodeURIComponent(account)}&to=${encodeURIComponent(req.url.slice(7).split('?')[0] ?? '')}` as never)
                else void WebBrowser.openBrowserAsync(req.url, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() => undefined)
              }
              return false
            }}
            originWhitelist={['*']}
            scrollEnabled={false}
            source={{ html, baseUrl: 'about:blank' }}
            style={[styles.web, { height: Math.max(height, 120) }]}
          />
        ) : full.error ? (
          <Empty action={{ label: t('Erneut versuchen'), onPress: () => void full.refresh() }} symbol="envelope.badge.shield.half.filled" text={errorText(full.error)} title={t('Mail lässt sich nicht laden')} />
        ) : (
          <ActivityIndicator style={styles.loading} />
        )}
      </Screen>
    </>
  )
}

// Fest, die WebView übernimmt den Wert nur beim ersten Zeichnen
const DETECT: ('link' | 'phoneNumber')[] = ['link', 'phoneNumber']

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.plain },
  head: { gap: 8, paddingHorizontal: GUTTER, paddingTop: 8 },
  from: { flexDirection: 'row', gap: 10 },
  fromTexts: { flex: 1, gap: 2 },
  fromTop: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  sender: { color: C.label, flex: 1, fontSize: 17, fontWeight: '600' },
  to: { color: C.secondary, fontSize: 14 },
  subject: { color: C.label, fontSize: 22, fontWeight: '700', marginTop: 6 },
  metaRow: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  date: { color: C.secondary, fontSize: 14 },
  files: { gap: 6, marginTop: 4 },
  file: { alignItems: 'center', backgroundColor: C.plainSecondary, borderCurve: 'continuous', borderRadius: 10, flexDirection: 'row', gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  fileName: { color: C.label, flex: 1, fontSize: 15 },
  separator: { backgroundColor: C.separator, height: StyleSheet.hairlineWidth, marginHorizontal: GUTTER, marginTop: 14 },
  blocked: { gap: 4, marginHorizontal: GUTTER, marginTop: 12 },
  blockedText: { color: C.secondary, fontSize: 13 },
  blockedAction: { color: C.accent, fontSize: 15, fontWeight: '600' },
  web: { backgroundColor: 'transparent', marginHorizontal: 8, marginTop: 6 },
  loading: { paddingVertical: 60 }
})
