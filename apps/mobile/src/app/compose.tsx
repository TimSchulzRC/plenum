// Neue Mail, Antwort oder Weiterleitung als Blatt wie in Mail auf dem iPhone. Der Text ist Klartext, Signatur
// und Zitat setzt das Gerät wie der Editor auf dem Mac. Beim Tippen von Empfängern schlägt die Seite Personen
// aus den Chats und dem Adressbuch des Kontos vor.
import { MenuView } from '@react-native-menu/menu'
import * as Haptics from 'expo-haptics'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { t } from '@shared/i18n'
import type { Person } from '@shared/types'
import { accountName } from '../logic/accounts'
import { applySuggestion, currentToken, isAddress, parseAddresses, replyRecipients, type ComposeKind } from '../logic/compose'
import { errorCode } from '../logic/phone-call'
import { fold, matches, searchPeople } from '../logic/search'
import { useChatsData } from '../lib/chats-data'
import { useMailAccounts } from '../lib/mail-data'
import { phone } from '../lib/phone'
import { findCached } from '../lib/use-phone'
import { Avatar } from '../ui/avatar'
import { Icon } from '../ui/list'
import { errorText } from '../ui/status'
import { C, GUTTER } from '../ui/theme'

type Field = 'to' | 'cc'

interface Suggestion {
  name: string
  address: string
  mri?: string
}

export default function ComposeScreen() {
  const params = useLocalSearchParams<{ kind?: string; account?: string; source?: string; to?: string }>()
  const kind = (['new', 'reply', 'replyAll', 'forward'].includes(params.kind ?? '') ? params.kind : 'new') as ComposeKind
  const { accounts } = useMailAccounts()
  const [account, setAccount] = useState(params.account ?? accounts[0]?.key ?? '')
  const acc = accounts.find((a) => a.key === account)
  // Konten kommen beim ersten Öffnen nach der Anmeldung erst mit dem Server
  useEffect(() => {
    if (!account && accounts[0]) setAccount(accounts[0].key)
  }, [account, accounts])
  const source = params.source
    ? (findCached('mail', (m, a) => (a.account === account && a.messageId === params.source ? m : undefined)) ??
      findCached('mailList', (page, a) => (a.account === account ? page.items.find((m) => m.id === params.source) : undefined)))
    : undefined

  const initial = useMemo(() => (source ? replyRecipients(kind, source, acc?.label) : { to: params.to ? [params.to] : [], cc: [] }), [])
  const [to, setTo] = useState(initial.to.length ? `${initial.to.join(', ')}, ` : '')
  const [cc, setCc] = useState(initial.cc.length ? `${initial.cc.join(', ')}, ` : '')
  const [subject, setSubject] = useState('')
  const [text, setText] = useState('')
  const [focus, setFocus] = useState<Field | 'other' | null>(null)
  const [sending, setSending] = useState(false)
  const body = useRef<ComponentRef<typeof TextInput>>(null)

  const toList = parseAddresses(to)
  const ccList = parseAddresses(cc)
  const invalid = [...toList, ...ccList].filter((a) => !isAddress(a))
  const canSend = !!account && toList.length > 0 && !invalid.length && !sending && (kind !== 'new' || !!subject.trim() || !!text.trim())
  const dirty = !!text.trim() || (kind === 'new' && (!!subject.trim() || !!toList.length))

  const token = focus === 'to' ? currentToken(to) : focus === 'cc' ? currentToken(cc) : ''
  const suggestions = useSuggestions(account, token)

  const pick = (s: Suggestion) => {
    if (focus === 'to') setTo((v) => applySuggestion(v, s.address))
    if (focus === 'cc') setCc((v) => applySuggestion(v, s.address))
  }

  const send = async () => {
    if (!canSend) return
    setSending(true)
    try {
      await phone('sendMail', {
        account,
        draft: { kind, ...(params.source && kind !== 'new' ? { source: params.source } : {}), to: toList, cc: ccList, ...(kind === 'new' ? { subject: subject.trim() } : {}), text }
      })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      router.back()
    } catch (e) {
      setSending(false)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      Alert.alert(t('Mail nicht gesendet'), errorText(errorCode(e)))
    }
  }

  const cancel = () => {
    if (!dirty) return router.back()
    Alert.alert(t('Entwurf verwerfen?'), undefined, [
      { text: t('Weiter schreiben'), style: 'cancel' },
      { text: t('Verwerfen'), style: 'destructive', onPress: () => router.back() }
    ])
  }

  const title = kind === 'reply' || kind === 'replyAll' ? t('Antworten') : kind === 'forward' ? t('Weiterleiten') : t('Neue E-Mail')
  return (
    <>
      <Stack.Screen options={{ title }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button accessibilityLabel={t('Abbrechen')} icon="xmark" onPress={cancel} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button accessibilityLabel={t('Senden')} disabled={!canSend} icon="arrow.up" onPress={() => void send()} variant="prominent" />
      </Stack.Toolbar>
      <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" style={styles.screen}>
        <FieldRow label={t('An:')}>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={!initial.to.length}
            inputMode="email"
            onBlur={() => setFocus(null)}
            onChangeText={setTo}
            onFocus={() => setFocus('to')}
            style={styles.input}
            textContentType="emailAddress"
            value={to}
          />
        </FieldRow>
        {focus === 'to' && suggestions.length ? <Suggestions items={suggestions} onPick={pick} /> : null}
        <FieldRow label={t('Cc:')}>
          <TextInput autoCapitalize="none" autoCorrect={false} inputMode="email" onBlur={() => setFocus(null)} onChangeText={setCc} onFocus={() => setFocus('cc')} style={styles.input} value={cc} />
        </FieldRow>
        {focus === 'cc' && suggestions.length ? <Suggestions items={suggestions} onPick={pick} /> : null}
        <FieldRow label={t('Von:')}>
          {accounts.length > 1 && kind === 'new' ? (
            <MenuView
              actions={accounts.map((a) => ({ id: a.key, title: a.label, subtitle: accountName(a), state: a.key === account ? 'on' : 'off' }))}
              onPressAction={({ nativeEvent }) => setAccount(nativeEvent.event)}
              style={styles.fromMenu}
            >
              <View style={styles.from}>
                <Text numberOfLines={1} style={styles.fromText}>
                  {acc?.label ?? ''}
                </Text>
                <Icon color={C.tertiary} name="chevron.up.chevron.down" size={13} />
              </View>
            </MenuView>
          ) : (
            <Text numberOfLines={1} style={[styles.fromText, styles.fromMenu]}>
              {acc?.label ?? account}
            </Text>
          )}
        </FieldRow>
        <FieldRow label={t('Betreff:')}>
          {kind === 'new' ? (
            <TextInput onChangeText={setSubject} onFocus={() => setFocus('other')} onSubmitEditing={() => body.current?.focus()} returnKeyType="next" style={styles.input} value={subject} />
          ) : (
            <Text numberOfLines={1} style={[styles.input, styles.fixedSubject]}>
              {source?.subject ?? ''}
            </Text>
          )}
        </FieldRow>
        {invalid.length ? <Text style={styles.invalid}>{t('Keine gültige Adresse: {list}', { list: invalid.join(', ') })}</Text> : null}
        <TextInput
          autoFocus={initial.to.length > 0}
          multiline
          onChangeText={setText}
          onFocus={() => setFocus('other')}
          placeholder={kind === 'forward' || kind === 'new' ? undefined : t('Die zitierte Mail hängt Plenum unten an.')}
          placeholderTextColor={C.placeholder}
          ref={body}
          scrollEnabled={false}
          style={styles.body}
          value={text}
        />
      </ScrollView>
    </>
  )
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  )
}

function Suggestions({ items, onPick }: { items: Suggestion[]; onPick: (s: Suggestion) => void }) {
  return (
    <View style={styles.suggestions}>
      {items.map((s) => (
        <Pressable key={s.address} onPress={() => onPick(s)} style={({ pressed }) => [styles.suggestion, pressed && { backgroundColor: C.pressed }]}>
          <Avatar name={s.name} size={32} />
          <View style={styles.suggestionTexts}>
            <Text numberOfLines={1} style={styles.suggestionName}>
              {s.name}
            </Text>
            <Text numberOfLines={1} style={styles.suggestionAddress}>
              {s.address}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  )
}

// Personen für das angefangene Wort: sofort aus den Chats, nach kurzer Pause auch aus dem Verzeichnis
function useSuggestions(account: string, token: string): Suggestion[] {
  const chats = useChatsData()
  const [remote, setRemote] = useState<{ query: string; people: Person[] }>({ query: '', people: [] })
  useEffect(() => {
    if (token.length < 2 || !account) return
    const timer = setTimeout(() => {
      phone('searchPeople', { account, query: token })
        .then((people) => setRemote({ query: token, people }))
        .catch(() => undefined)
    }, 300)
    return () => clearTimeout(timer)
  }, [account, token])
  return useMemo(() => {
    if (token.length < 2) return []
    const out: Suggestion[] = []
    const add = (s: Suggestion) => {
      if (!isAddress(s.address) || out.some((x) => fold(x.address) === fold(s.address))) return
      out.push(s)
    }
    const known = new Map<string, string>()
    for (const item of chats.items) for (const [mri, name] of Object.entries(item.data?.names ?? {})) known.set(mri, name)
    for (const p of remote.query && token.startsWith(remote.query.slice(0, 2)) ? remote.people : []) {
      const address = p.email || p.upn || (p.mri.startsWith('mailto:') ? p.mri.slice(7) : '')
      if (address && (matches(p.displayName, token) || matches(address, token))) add({ name: p.displayName, address, mri: p.mri })
    }
    // Chats kennen nur Namen, Adressen nur, wenn die MRI eine ist
    for (const hit of searchPeople(chats.items.map((i) => ({ account: i.account, data: i.data })), token, 8)) {
      if (hit.mri.startsWith('mailto:')) add({ name: hit.name, address: hit.mri.slice(7), mri: hit.mri })
    }
    return out.slice(0, 6)
  }, [token, remote, chats.items])
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.plain },
  field: { alignItems: 'center', borderBottomColor: C.separator, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 6, marginLeft: GUTTER, minHeight: 46, paddingRight: GUTTER },
  label: { color: C.secondary, fontSize: 16 },
  input: { color: C.label, flex: 1, fontSize: 16, paddingVertical: 10 },
  fixedSubject: { color: C.secondary },
  fromMenu: { flex: 1 },
  from: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  fromText: { color: C.label, flexShrink: 1, fontSize: 16 },
  invalid: { color: C.red, fontSize: 13, marginHorizontal: GUTTER, marginTop: 8 },
  body: { color: C.label, fontSize: 17, lineHeight: 23, minHeight: 300, paddingHorizontal: GUTTER, paddingTop: 14 },
  suggestions: { backgroundColor: C.plainSecondary },
  suggestion: { alignItems: 'center', flexDirection: 'row', gap: 10, paddingHorizontal: GUTTER, paddingVertical: 8 },
  suggestionTexts: { flex: 1 },
  suggestionName: { color: C.label, fontSize: 16 },
  suggestionAddress: { color: C.secondary, fontSize: 13 }
})
