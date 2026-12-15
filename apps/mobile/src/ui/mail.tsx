// Eine Mail als Zeile wie in Mail auf dem iPhone: Absender, Zeit, Betreff, zwei Zeilen Vorschau. Wischen nach
// rechts markiert gelesen, nach links archiviert oder markiert. Gedrückt halten zeigt Vorschau und Menü.
import { Link, router, type Href } from 'expo-router'
import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
import type { MailSummary } from '@shared/types'
import { listTime } from '../logic/format'
import { mailPath } from '../logic/routes'
import { archiveMail, deleteMail, setMailFlag, setMailRead } from '../lib/actions'
import { Icon } from './list'
import { SwipeRow } from './swipe'
import { useTab } from './tab'
import { C, GUTTER } from './theme'

export function composePath(kind: 'new' | 'reply' | 'replyAll' | 'forward', account?: string, source?: string): Href {
  const q = new URLSearchParams({ kind, ...(account ? { account } : {}), ...(source ? { source } : {}) })
  return `/compose?${q.toString()}` as Href
}

export const MailRow = memo(function MailRow({ account, mail, accountColor, swipe = true }: { account: string; mail: MailSummary; accountColor?: string; swipe?: boolean }) {
  const tab = useTab()
  const sender = mail.isDraft ? t('Entwurf') : mail.from?.name || mail.from?.address || t('(Unbekannt)')
  const link = (
    <Link asChild href={mailPath(account, mail.id, tab) as Href}>
      <Link.Trigger>
        {/* Link.Trigger reicht nur feste Stile weiter, keine Funktion: Hervorheben übernimmt iOS mit der Vorschau */}
        <Pressable style={styles.row}>
          <View style={styles.marks}>
            <View style={[styles.unread, !mail.isRead && { backgroundColor: C.accent }]} />
            {accountColor ? <View style={[styles.account, { backgroundColor: accountColor }]} /> : null}
          </View>
          <View style={styles.body}>
            <View style={styles.top}>
              <Text numberOfLines={1} style={[styles.sender, mail.isDraft && { color: C.red }]}>
                {sender}
              </Text>
              {mail.hasAttachments ? <Icon color={C.secondary} name="paperclip" size={13} /> : null}
              {mail.flagged ? <Icon color={C.orange} name="flag.fill" size={13} /> : null}
              <Text style={styles.time}>{listTime(mail.received)}</Text>
              <Icon color={C.tertiary} name="chevron.right" size={12} weight="semibold" />
            </View>
            <Text numberOfLines={1} style={styles.subject}>
              {mail.importance === 'high' ? '❗ ' : ''}
              {mail.subject || t('(Kein Betreff)')}
            </Text>
            <Text numberOfLines={2} style={styles.preview}>
              {mail.preview.replace(/\s+/g, ' ').trim()}
            </Text>
          </View>
        </Pressable>
      </Link.Trigger>
      <Link.Preview />
      <Link.Menu>
        <Link.MenuAction icon="arrowshape.turn.up.left" onPress={() => router.push(composePath('reply', account, mail.id))} title={t('Antworten')} />
        <Link.MenuAction icon="arrowshape.turn.up.left.2" onPress={() => router.push(composePath('replyAll', account, mail.id))} title={t('Allen antworten')} />
        <Link.MenuAction icon="arrowshape.turn.up.right" onPress={() => router.push(composePath('forward', account, mail.id))} title={t('Weiterleiten')} />
        <Link.MenuAction icon={mail.isRead ? 'envelope.badge' : 'envelope.open'} onPress={() => void setMailRead(account, mail, !mail.isRead)} title={mail.isRead ? t('Als ungelesen markieren') : t('Als gelesen markieren')} />
        <Link.MenuAction icon={mail.flagged ? 'flag.slash' : 'flag'} onPress={() => void setMailFlag(account, mail, !mail.flagged)} title={mail.flagged ? t('Markierung entfernen') : t('Markieren')} />
        <Link.MenuAction icon="archivebox" onPress={() => void archiveMail(account, mail.id)} title={t('Archivieren')} />
        <Link.MenuAction destructive icon="trash" onPress={() => void deleteMail(account, mail.id)} title={t('Löschen')} />
      </Link.Menu>
    </Link>
  )
  if (!swipe) return link
  return (
    <SwipeRow
      leading={[{ label: mail.isRead ? t('Ungelesen') : t('Gelesen'), icon: mail.isRead ? 'envelope.badge.fill' : 'envelope.open.fill', color: C.blue, onPress: () => void setMailRead(account, mail, !mail.isRead) }]}
      trailing={[
        { label: t('Archiv'), icon: 'archivebox.fill', color: '#af52de', onPress: () => void archiveMail(account, mail.id) },
        { label: mail.flagged ? t('Entfernen') : t('Markieren'), icon: 'flag.fill', color: C.orange, onPress: () => void setMailFlag(account, mail, !mail.flagged) }
      ]}
    >
      {link}
    </SwipeRow>
  )
})

const styles = StyleSheet.create({
  row: { backgroundColor: C.plain, flexDirection: 'row', gap: 8, paddingLeft: 8, paddingRight: GUTTER, paddingVertical: 10 },
  marks: { alignItems: 'center', gap: 6, paddingTop: 5, width: 12 },
  unread: { borderRadius: 5, height: 10, width: 10 },
  account: { borderRadius: 3, height: 6, width: 6 },
  body: { flex: 1, gap: 1 },
  top: { alignItems: 'center', flexDirection: 'row', gap: 5 },
  sender: { color: C.label, flex: 1, fontSize: 17, fontWeight: '600' },
  time: { color: C.secondary, fontSize: 15, fontVariant: ['tabular-nums'] },
  subject: { color: C.label, fontSize: 15 },
  preview: { color: C.secondary, fontSize: 15, lineHeight: 20 }
})

export const mailSeparator = StyleSheet.create({
  line: { backgroundColor: C.separator, height: StyleSheet.hairlineWidth, marginLeft: 28 }
})
