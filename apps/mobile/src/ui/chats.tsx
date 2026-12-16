// Ein Chat als Zeile wie in Nachrichten: Bild, Name, Zeit, zwei Zeilen Vorschau, Punkt für ungelesen.
// Gedrückt halten zeigt die Vorschau und das Menü, Wischen markiert gelesen oder schaltet stumm.
import { Link, type Href } from 'expo-router'
import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
import type { NotificationPrefs } from '@shared/phone/push'
import { listTime } from '../logic/format'
import { chatPreview, type ChatRow } from '../logic/merge'
import { isConversationMuted, isPersonMuted, muteConversation, mutePerson, unmuteConversation, unmutePerson } from '../logic/prefs'
import { chatPath } from '../logic/routes'
import { markChatRead } from '../lib/actions'
import { Avatar } from './avatar'
import { Icon } from './list'
import { SwipeRow } from './swipe'
import { useTab } from './tab'
import { C, GUTTER } from './theme'

export interface ChatRowProps {
  row: ChatRow
  prefs: NotificationPrefs
  savePrefs: (next: NotificationPrefs) => void
  // Farbe des Kontos, nur wenn mehrere Konten Chats haben
  accountColor?: string
  swipe?: boolean
}

export const ChatListRow = memo(function ChatListRow({ row, prefs, savePrefs, accountColor, swipe = true }: ChatRowProps) {
  const tab = useTab()
  const { account, chat, title, peer } = row
  const muted = isConversationMuted(prefs, account, chat.id) || !!chat.muted
  const plenumMuted = isConversationMuted(prefs, account, chat.id)
  const personMuted = peer ? isPersonMuted(prefs, peer.mri) : false
  const toggleMute = () => savePrefs(plenumMuted ? unmuteConversation(prefs, account, chat.id) : muteConversation(prefs, account, chat.id, title))
  const isGroup = chat.kind === 'group' || chat.kind === 'meeting'

  const link = (
    <Link asChild href={chatPath(account, chat.id, tab) as Href}>
      <Link.Trigger>
        {/* Link.Trigger reicht nur feste Stile weiter, keine Funktion: Hervorheben übernimmt iOS mit der Vorschau */}
        <Pressable style={styles.row}>
          <View style={[styles.unread, chat.unread && { backgroundColor: C.accent }]} />
          <Avatar account={account} group={isGroup && !peer} mri={peer?.mri} name={title} size={50} />
          <View style={styles.body}>
            <View style={styles.top}>
              <Text numberOfLines={1} style={[styles.title, chat.unread && styles.bold]}>
                {title}
              </Text>
              {muted ? <Icon color={C.tertiary} name="bell.slash.fill" size={13} /> : null}
              {accountColor ? <View style={[styles.account, { backgroundColor: accountColor }]} /> : null}
              <Text style={styles.time}>{chat.lastActivity ? listTime(chat.lastActivity) : ''}</Text>
            </View>
            <Text numberOfLines={2} style={styles.preview}>
              {chatPreview(chat)}
            </Text>
          </View>
        </Pressable>
      </Link.Trigger>
      <Link.Preview />
      <Link.Menu>
        {chat.unread ? <Link.MenuAction icon="checkmark.message" onPress={() => void markChatRead(account, chat)} title={t('Als gelesen markieren')} /> : null}
        <Link.MenuAction icon={plenumMuted ? 'bell' : 'bell.slash'} onPress={toggleMute} title={plenumMuted ? t('Mitteilungen wieder an') : t('Chat stummschalten')} />
        {peer ? (
          <Link.MenuAction
            icon={personMuted ? 'person.crop.circle.badge.checkmark' : 'person.crop.circle.badge.minus'}
            onPress={() => savePrefs(personMuted ? unmutePerson(prefs, peer.mri) : mutePerson(prefs, peer.mri, peer.name || title))}
            title={personMuted ? t('{name} wieder benachrichtigen', { name: peer.name || title }) : t('{name} stummschalten', { name: peer.name || title })}
          />
        ) : null}
      </Link.Menu>
    </Link>
  )
  if (!swipe) return link
  return (
    <SwipeRow
      leading={chat.unread ? [{ label: t('Gelesen'), icon: 'checkmark.message.fill', color: C.blue, onPress: () => void markChatRead(account, chat) }] : []}
      trailing={[{ label: plenumMuted ? t('Laut') : t('Stumm'), icon: plenumMuted ? 'bell.fill' : 'bell.slash.fill', color: '#5e5ce6', onPress: toggleMute }]}
    >
      {link}
    </SwipeRow>
  )
})

const styles = StyleSheet.create({
  row: { alignItems: 'center', backgroundColor: C.plain, flexDirection: 'row', gap: 10, paddingLeft: 6, paddingRight: GUTTER, paddingVertical: 9 },
  unread: { borderRadius: 5, height: 10, width: 10 },
  body: { flex: 1, gap: 2, minHeight: 50, justifyContent: 'center' },
  top: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  title: { color: C.label, flex: 1, fontSize: 17, fontWeight: '500' },
  bold: { fontWeight: '700' },
  account: { borderRadius: 4, height: 8, width: 8 },
  time: { color: C.secondary, fontSize: 15, fontVariant: ['tabular-nums'] },
  preview: { color: C.secondary, fontSize: 15, lineHeight: 20 }
})

export const separatorStyle = StyleSheet.create({
  line: { backgroundColor: C.separator, height: StyleSheet.hairlineWidth, marginLeft: 76 }
})
