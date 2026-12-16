// Ein Chat wie in Nachrichten: neueste Blasen unten, eigene rechts in Gelb, Eingabe unten über der
// Tastatur. Gedrückt halten öffnet das Menü mit Reaktionen, Antworten und Kopieren. Die Seite fragt alle vier
// Sekunden nach neuen Nachrichten, solange sie offen ist.
import { MenuView, type MenuAction } from '@react-native-menu/menu'
import * as Clipboard from 'expo-clipboard'
import { Stack, useIsFocused, useLocalSearchParams } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { KeyboardChatScrollView, KeyboardStickyView } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { t } from '@shared/i18n'
import type { Message } from '@shared/types'
import { chatItems, lastReadable, mergeMessages, type ChatItem } from '../../../../../logic/chat-view'
import { clock, dayTitle } from '../../../../../logic/format'
import { chatTitle } from '../../../../../logic/merge'
import { isConversationMuted, muteConversation, unmuteConversation } from '../../../../../logic/prefs'
import { REACTIONS, reactionPills } from '../../../../../logic/reactions'
import { blocksText, emojiOnly, parseRichText } from '../../../../../logic/rich-text'
import { discardFailed, markConversationRead, react, sendChatMessage, useOutbox } from '../../../../../lib/chat-send'
import { phone } from '../../../../../lib/phone'
import { usePrefs } from '../../../../../lib/push'
import { useFindCached, usePhone } from '../../../../../lib/use-phone'
import { Avatar } from '../../../../../ui/avatar'
import { Empty, Icon } from '../../../../../ui/list'
import { RichText } from '../../../../../ui/rich-text'
import { errorText } from '../../../../../ui/status'
import { C } from '../../../../../ui/theme'

const PAGE_POLL = 4_000

export default function ChatScreen() {
  const params = useLocalSearchParams<{ account: string; id: string }>()
  const account = String(params.account)
  const id = String(params.id)
  const insets = useSafeAreaInsets()
  const focused = useIsFocused()
  const { prefs, save } = usePrefs()

  const info = useFindCached(
    'chats',
    (d, args) => {
      if (args.account !== account) return undefined
      const chat = d.chats.find((c) => c.id === id)
      return { chat, me: d.me, title: chat ? chatTitle(chat, d.names, d.me) : undefined }
    },
    [account, id]
  )
  const chat = info?.chat
  const me = info?.me
  const group = chat ? chat.kind === 'group' || chat.kind === 'meeting' : false

  const args = useMemo(() => ({ account, conversationId: id }), [account, id])
  const page = usePhone('messages', args, { poll: PAGE_POLL })
  const outbox = useOutbox(account, id)
  const [older, setOlder] = useState<Message[]>([])
  const [olderState, setOlderState] = useState<'idle' | 'loading' | 'done'>('idle')
  const messages = useMemo(() => mergeMessages(older, page.data ?? [], outbox), [older, page.data, outbox])
  const items = useMemo(() => chatItems(messages, group), [messages, group])

  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [composerHeight, setComposerHeight] = useState(56)
  const list = useRef<FlatList<ChatItem>>(null)
  // Unten bleibt unten: beim Öffnen, während Bilder nachladen, und bei neuen Nachrichten, solange man nicht
  // selbst nach oben gescrollt hat. Bis zum ersten Ziehen zählt die Lage nicht, die Höhen schätzt die Liste
  // anfangs nur. Ältere Seiten lädt erst das Scrollen nach oben.
  const atEnd = useRef(true)
  const dragged = useRef(false)
  // Kurze Verläufe füllen die Liste ganz aus (flexGrow), ihre Höhe ändert sich mit einer neuen Nachricht nicht.
  // Darum auch bei neuen Einträgen nach unten, nicht nur bei neuer Inhaltshöhe.
  const lastKey = items.at(-1)?.key
  useEffect(() => {
    if (!atEnd.current || !lastKey) return
    requestAnimationFrame(() => list.current?.getNativeScrollRef()?.scrollToEnd({ animated: dragged.current }))
  }, [lastKey])

  // Gelesen bis zur neuesten fremden Nachricht, sobald sie auf dem Bildschirm ist
  const marked = useRef<string | undefined>(undefined)
  const readable = lastReadable(messages)
  useEffect(() => {
    if (!focused || !readable || marked.current === readable.id) return
    if (marked.current === undefined && chat && !chat.unread) {
      marked.current = readable.id
      return
    }
    marked.current = readable.id
    void markConversationRead(account, id, readable.id)
  }, [focused, readable?.id, chat?.unread])

  const loadOlder = useCallback(async () => {
    if (olderState !== 'idle' || !messages.length) return
    setOlderState('loading')
    try {
      const before = messages.find((m) => !m.pending && !m.failed)?.time
      if (!before) return setOlderState('done')
      const more = await phone('messages', { account, conversationId: id, before })
      setOlder((prev) => [...more, ...prev])
      setOlderState(more.length ? 'idle' : 'done')
    } catch {
      setOlderState('idle')
    }
  }, [olderState, messages, account, id])

  const muted = isConversationMuted(prefs, account, id)
  const title = info?.title ?? ''
  const meIdentity = { mri: me?.mri ?? '', name: me?.displayName ?? '' }

  const renderItem = useCallback(
    ({ item }: { item: ChatItem }) => {
      if (item.kind === 'day') return <Text style={styles.day}>{`${dayTitle(item.time)} ${clock(item.time)}`}</Text>
      if (item.kind === 'event') return <EventLine message={item.message} />
      return (
        <Bubble
          account={account}
          first={item.first}
          group={group}
          last={item.last}
          me={me?.mri}
          message={item.message}
          onReply={setReplyTo}
          onRetry={(m) => void sendChatMessage(account, id, m.text, meIdentity, m.parentId, m)}
          showName={item.showName}
        />
      )
    },
    [account, id, group, me?.mri, meIdentity.name]
  )

  const empty = !page.data && page.error ? (
    <View>
      <Empty symbol="exclamationmark.bubble" text={errorText(page.error)} title={t('Chat lässt sich nicht laden')} action={{ label: t('Erneut versuchen'), onPress: () => void page.refresh() }} />
    </View>
  ) : !page.data ? (
    <View style={styles.loading}>
      <ActivityIndicator />
    </View>
  ) : undefined

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title, headerLargeTitle: false }} />
      <Stack.Toolbar placement="right">
        {chat?.meeting?.joinUrl ? (
          <Stack.Toolbar.Button accessibilityLabel={t('Teilnehmen')} icon="video.fill" onPress={() => void WebBrowser.openBrowserAsync(chat.meeting?.joinUrl ?? '').catch(() => undefined)} />
        ) : null}
        <Stack.Toolbar.Menu accessibilityLabel={t('Mehr')} icon="ellipsis">
          <Stack.Toolbar.MenuAction icon={muted ? 'bell' : 'bell.slash'} onPress={() => save(muted ? unmuteConversation(prefs, account, id) : muteConversation(prefs, account, id, title))}>
            {muted ? t('Mitteilungen wieder an') : t('Chat stummschalten')}
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      {/* Nicht umgedreht: Unter iOS 26 legt sich der Kanteneffekt der Leisten bei einer gespiegelten Liste als
          Unschärfe über den ganzen Verlauf. Darum von alt nach neu, unten festgehalten. */}
      <FlatList
        // Kurze Verläufe stehen wie in Nachrichten unten über dem Eingabefeld, nicht oben unter der Leiste
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingBottom: composerHeight - insets.bottom + 6, paddingTop: 8 }}
        contentInsetAdjustmentBehavior="automatic"
        data={items}
        initialNumToRender={40}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.key}
        ListEmptyComponent={empty}
        ListHeaderComponent={olderState === 'loading' ? <ActivityIndicator style={styles.older} /> : undefined}
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        onContentSizeChange={() => {
          if (!atEnd.current || !items.length) return
          // Die Scrollansicht selbst kennt die echte Höhe, die Liste schätzt noch nicht gezeigte Zeilen nur
          list.current?.getNativeScrollRef()?.scrollToEnd({ animated: dragged.current })
        }}
        onScroll={(e) => {
          if (!dragged.current) return
          const { contentInset, contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
          atEnd.current = contentSize.height + contentInset.bottom - contentOffset.y - layoutMeasurement.height < 120
        }}
        onScrollBeginDrag={() => {
          dragged.current = true
        }}
        onStartReached={() => {
          if (dragged.current) void loadOlder()
        }}
        onStartReachedThreshold={0.5}
        ref={list}
        renderItem={renderItem}
        renderScrollComponent={(props) => <KeyboardChatScrollView {...props} offset={insets.bottom} />}
        scrollEventThrottle={64}
        // Endet über dem Home-Balken: so rechnet iOS keinen Rand unten dazu, und scrollToEnd landet genau unten
        style={[styles.list, { marginBottom: insets.bottom }]}
      />
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }} style={styles.sticky}>
        <Composer
          bottom={insets.bottom}
          disabled={!me}
          onCancelReply={() => setReplyTo(null)}
          onLayout={setComposerHeight}
          onSend={(text) => {
            void sendChatMessage(account, id, text, meIdentity, replyTo?.id)
            setReplyTo(null)
          }}
          replyTo={replyTo}
        />
      </KeyboardStickyView>
    </View>
  )
}

// ---------- Blase ----------

const QUICK = REACTIONS

const Bubble = memo(function Bubble({
  account,
  message,
  first,
  last,
  showName,
  group,
  me,
  onReply,
  onRetry
}: {
  account: string
  message: Message
  first: boolean
  last: boolean
  showName: boolean
  group: boolean
  me: string | undefined
  onReply: (m: Message) => void
  onRetry: (m: Message) => void
}) {
  const mine = message.isMine
  const deleted = message.kind === 'deleted'
  const blocks = useMemo(() => (message.html ? parseRichText(message.html) : [{ kind: 'text' as const, style: 'p' as const, runs: [{ text: message.text }], quote: 0, depth: 0 }]), [message.html, message.text])
  const plain = useMemo(() => blocksText(blocks) || message.text, [blocks, message.text])
  const big = !deleted && !message.attachments.length && emojiOnly(plain)
  const pills = reactionPills(message.reactions, me)

  const actions: MenuAction[] = message.failed
    ? [
        { id: 'retry', title: t('Erneut senden'), image: 'arrow.clockwise' },
        { id: 'discard', title: t('Löschen'), image: 'trash', attributes: { destructive: true } }
      ]
    : [
        ...(me && !message.pending && !deleted
          ? [
              {
                id: 'reactions',
                title: '',
                displayInline: true,
                preferredElementSize: 'small' as const,
                subactions: QUICK.map((r) => ({ id: `react:${r.key}`, title: r.emoji, state: pills.some((p) => p.key === r.key && p.mine) ? ('on' as const) : ('off' as const) }))
              }
            ]
          : []),
        ...(!message.pending && !deleted ? [{ id: 'reply', title: t('Antworten'), image: 'arrowshape.turn.up.left' }] : []),
        ...(plain ? [{ id: 'copy', title: t('Kopieren'), image: 'doc.on.doc' }] : [])
      ]

  const onAction = (action: string) => {
    if (action === 'copy') void Clipboard.setStringAsync(plain)
    else if (action === 'reply') onReply(message)
    else if (action === 'retry') onRetry(message)
    else if (action === 'discard') discardFailed(account, message.conversationId, message.id)
    else if (action.startsWith('react:') && me) {
      const key = action.slice(6)
      const on = !pills.some((p) => p.key === key && p.mine)
      void react(account, message, key, me, on)
    }
  }

  const bubbleColor = mine ? C.accentFill : C.bubble
  const textColor = mine ? C.onAccent : C.label
  const linkColor = mine ? C.onAccent : C.blue
  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowOther, first ? styles.groupStart : null]}>
      {group && !mine ? <View style={styles.avatarSlot}>{last ? <Avatar account={account} mri={message.from} name={message.fromName} size={28} /> : null}</View> : null}
      <View style={[styles.column, mine ? styles.alignEnd : styles.alignStart]}>
        {showName ? <Text style={styles.name}>{message.fromName}</Text> : null}
        {message.forwarded ? <Text style={styles.meta}>{t('Weitergeleitet von {name}', { name: message.forwarded.fromName ?? message.forwarded.from })}</Text> : null}
        <MenuView actions={actions} onPressAction={({ nativeEvent }) => onAction(nativeEvent.event)} shouldOpenOnLongPress>
          <Pressable
            disabled={!message.failed}
            onPress={() =>
              Alert.alert(t('Nicht zugestellt'), undefined, [
                { text: t('Abbrechen'), style: 'cancel' },
                { text: t('Löschen'), style: 'destructive', onPress: () => discardFailed(account, message.conversationId, message.id) },
                { text: t('Erneut senden'), onPress: () => onRetry(message) }
              ])
            }
            style={[
              big ? styles.bigEmoji : styles.bubble,
              !big && { backgroundColor: bubbleColor },
              !big && mine && !last && styles.mineJoined,
              !big && !mine && !last && styles.otherJoined,
              message.pending && styles.pending
            ]}
          >
            {message.subject ? <Text style={[styles.subject, { color: textColor }]}>{message.subject}</Text> : null}
            {deleted ? (
              <Text style={[styles.deleted, { color: mine ? C.onAccent : C.secondary }]}>{t('Diese Nachricht wurde gelöscht.')}</Text>
            ) : big ? (
              <Text style={styles.bigText}>{plain}</Text>
            ) : (
              <RichText account={account} blocks={blocks} color={textColor} linkColor={linkColor} />
            )}
            {message.attachments.filter((a) => a.kind !== 'image' || !message.html.includes(a.url ?? '\u0000')).map((a, i) => (
              <Pressable key={`${a.name}${i}`} onPress={() => a.url && void WebBrowser.openBrowserAsync(a.url).catch(() => undefined)} style={styles.file}>
                <Icon color={textColor} name={a.kind === 'link' ? 'link' : a.kind === 'image' ? 'photo' : 'doc'} size={18} />
                <Text numberOfLines={1} style={[styles.fileName, { color: textColor }]}>
                  {a.name}
                </Text>
              </Pressable>
            ))}
          </Pressable>
        </MenuView>
        {pills.length ? (
          <View style={[styles.pills, mine ? styles.alignEnd : styles.alignStart]}>
            {pills.map((p) => (
              <Pressable key={p.emoji} onPress={() => me && void react(account, message, p.key, me, !p.mine)} style={[styles.pill, p.mine && styles.pillMine]}>
                <Text style={styles.pillText}>{`${p.emoji}${p.count > 1 ? ` ${p.count}` : ''}`}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {message.failed ? (
          <View style={styles.failed}>
            <Icon color={C.red} name="exclamationmark.circle.fill" size={14} />
            <Text style={styles.failedText}>{t('Nicht zugestellt')}</Text>
          </View>
        ) : last ? (
          <Text style={styles.time}>{message.pending ? t('Wird gesendet …') : `${clock(message.time)}${message.editedTime ? ` · ${t('bearbeitet')}` : ''}`}</Text>
        ) : null}
      </View>
    </View>
  )
})

function EventLine({ message }: { message: Message }) {
  const text = message.systemText || message.text || (message.kind === 'call' ? t('Anruf') : '')
  if (!text) return null
  return (
    <View style={styles.event}>
      {message.kind === 'call' ? <Icon color={C.secondary} name="phone.fill" size={12} /> : null}
      <Text numberOfLines={3} style={styles.eventText}>
        {text}
      </Text>
    </View>
  )
}

// ---------- Eingabe ----------

function Composer({ onSend, replyTo, onCancelReply, onLayout, bottom, disabled }: { onSend: (text: string) => void; replyTo: Message | null; onCancelReply: () => void; onLayout: (h: number) => void; bottom: number; disabled: boolean }) {
  const [text, setText] = useState('')
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  useEffect(() => {
    if (replyTo) input.current?.focus()
  }, [replyTo])
  const send = () => {
    const value = text.trim()
    if (!value) return
    onSend(value)
    setText('')
  }
  return (
    <View onLayout={(e) => onLayout(e.nativeEvent.layout.height)} style={[styles.composer, { paddingBottom: Math.max(bottom, 8) }]}>
      {replyTo ? (
        <View style={styles.reply}>
          <View style={styles.replyBar} />
          <View style={styles.replyTexts}>
            <Text numberOfLines={1} style={styles.replyName}>
              {t('Antwort an {name}', { name: replyTo.isMine ? t('dich') : replyTo.fromName })}
            </Text>
            <Text numberOfLines={1} style={styles.replyText}>
              {replyTo.text}
            </Text>
          </View>
          <Pressable accessibilityLabel={t('Abbrechen')} hitSlop={10} onPress={onCancelReply}>
            <Icon color={C.secondary} name="xmark.circle.fill" size={20} />
          </Pressable>
        </View>
      ) : null}
      <View style={styles.field}>
        <TextInput
          editable={!disabled}
          multiline
          onChangeText={setText}
          placeholder={t('Nachricht')}
          placeholderTextColor={C.placeholder}
          ref={input}
          style={styles.input}
          value={text}
        />
        {text.trim() ? (
          <Pressable accessibilityLabel={t('Senden')} hitSlop={6} onPress={send} style={styles.send}>
            <Icon color={C.accentFill} name="arrow.up.circle.fill" size={30} />
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.plain },
  list: { flex: 1 },
  loading: { alignItems: 'center', paddingVertical: 80 },
  older: { paddingVertical: 16 },
  day: { alignSelf: 'center', color: C.secondary, fontSize: 12, fontWeight: '500', marginBottom: 6, marginTop: 14 },
  row: { flexDirection: 'row', gap: 6, marginTop: 2, paddingHorizontal: 10 },
  rowMine: { justifyContent: 'flex-end', paddingLeft: 56 },
  rowOther: { justifyContent: 'flex-start', paddingRight: 56 },
  groupStart: { marginTop: 10 },
  avatarSlot: { alignSelf: 'flex-end', marginBottom: 18, width: 28 },
  column: { flexShrink: 1 },
  alignEnd: { alignItems: 'flex-end' },
  alignStart: { alignItems: 'flex-start' },
  name: { color: C.secondary, fontSize: 12, marginBottom: 2, marginLeft: 12 },
  meta: { color: C.secondary, fontSize: 12, fontStyle: 'italic', marginBottom: 2, marginHorizontal: 12 },
  bubble: { borderCurve: 'continuous', borderRadius: 19, paddingHorizontal: 13, paddingVertical: 8 },
  mineJoined: { borderBottomRightRadius: 6 },
  otherJoined: { borderBottomLeftRadius: 6 },
  pending: { opacity: 0.6 },
  bigEmoji: { paddingHorizontal: 2 },
  bigText: { fontSize: 46, lineHeight: 56 },
  subject: { fontSize: 16, fontWeight: '700', marginBottom: 2 },
  deleted: { fontSize: 15, fontStyle: 'italic' },
  file: { alignItems: 'center', flexDirection: 'row', gap: 6, marginTop: 6, maxWidth: 240 },
  fileName: { flexShrink: 1, fontSize: 15, textDecorationLine: 'underline' },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: -4 },
  pill: { backgroundColor: C.plainSecondary, borderColor: C.plain, borderRadius: 12, borderWidth: 2, paddingHorizontal: 6, paddingVertical: 1 },
  pillMine: { backgroundColor: C.fillSecondary },
  pillText: { fontSize: 14 },
  time: { color: C.tertiary, fontSize: 11, marginHorizontal: 8, marginTop: 3 },
  failed: { alignItems: 'center', flexDirection: 'row', gap: 4, marginTop: 3 },
  failedText: { color: C.red, fontSize: 12 },
  event: { alignItems: 'center', alignSelf: 'center', flexDirection: 'row', gap: 5, marginVertical: 8, maxWidth: '80%' },
  eventText: { color: C.secondary, fontSize: 13, textAlign: 'center' },
  sticky: { bottom: 0, left: 0, position: 'absolute', right: 0 },
  composer: { gap: 6, paddingHorizontal: 12, paddingTop: 6 },
  reply: { alignItems: 'center', backgroundColor: C.plainSecondary, borderCurve: 'continuous', borderRadius: 14, flexDirection: 'row', gap: 8, padding: 8 },
  replyBar: { alignSelf: 'stretch', backgroundColor: C.accent, borderRadius: 2, width: 3 },
  replyTexts: { flex: 1 },
  replyName: { color: C.accent, fontSize: 13, fontWeight: '600' },
  replyText: { color: C.secondary, fontSize: 13 },
  field: {
    alignItems: 'flex-end',
    backgroundColor: C.plain,
    borderColor: C.separator,
    borderCurve: 'continuous',
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    minHeight: 40,
    paddingLeft: 14,
    paddingRight: 4
  },
  input: { color: C.label, flex: 1, fontSize: 17, maxHeight: 140, paddingBottom: 9, paddingTop: 9 },
  send: { marginBottom: 4 }
})
