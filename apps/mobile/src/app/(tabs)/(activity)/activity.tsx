// Aktivität aus Teams (Erwähnungen, Antworten, Reaktionen, Einladungen) und die Anrufliste, umgeschaltet mit
// dem Segment oben. Ein Tipp öffnet den Chat dazu. Anrufen selbst kann die App nicht.
import { Host, Picker, Text as SwiftText } from '@expo/ui/swift-ui'
import { pickerStyle, tag } from '@expo/ui/swift-ui/modifiers'
import { router, Stack, useLocalSearchParams, type Href } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'
import { t } from '@shared/i18n'
import type { ActivityItem, ActivityType, CallLogEntry } from '@shared/types'
import { callDuration, eventTimeRange, listTime } from '../../../logic/format'
import { mergeActivity, mergeCalls, type AccountItem } from '../../../logic/merge'
import { chatPath } from '../../../logic/routes'
import { useAccounts } from '../../../lib/accounts'
import { usePhoneList } from '../../../lib/use-phone'
import { Avatar } from '../../../ui/avatar'
import { Empty, Icon } from '../../../ui/list'
import { StatusBanner } from '../../../ui/status'
import { SettingsButton } from '../../../ui/tab'
import { C, GUTTER } from '../../../ui/theme'

type View_ = 'activity' | 'calls'

const TYPE_ICON: Record<ActivityType, { name: SFSymbol; color: string }> = {
  mention: { name: 'at', color: '#ff3b30' },
  reply: { name: 'arrowshape.turn.up.left.fill', color: '#5e5ce6' },
  reaction: { name: 'face.smiling.inverse', color: '#ff9500' },
  like: { name: 'hand.thumbsup.fill', color: '#ff9500' },
  call: { name: 'phone.fill', color: '#34c759' },
  meeting: { name: 'calendar', color: '#007aff' },
  membership: { name: 'person.badge.plus', color: '#8e8e93' },
  other: { name: 'bell.fill', color: '#8e8e93' }
}

export default function ActivityScreen() {
  const params = useLocalSearchParams<{ view?: string }>()
  const [view, setView] = useState<View_>(params.view === 'calls' ? 'calls' : 'activity')
  useEffect(() => {
    if (params.view === 'calls' || params.view === 'activity') setView(params.view)
  }, [params.view])
  const { accounts, reachable } = useAccounts()
  const teams = useMemo(() => accounts.filter((a) => a.chats), [accounts])
  const keys = teams.map((a) => a.key).join()
  const list = useMemo(() => teams.map((a) => ({ account: a.key, args: { account: a.key } })), [keys])
  const live = (key: string) => !!accounts.find((a) => a.key === key)?.reachable
  const activity = usePhoneList('activity', view === 'activity' ? list : [], { live, poll: 60_000 })
  const calls = usePhoneList('callHistory', view === 'calls' ? list : [], { live })
  const [refreshing, setRefreshing] = useState(false)
  const current = view === 'activity' ? activity : calls

  const activityRows = useMemo(() => mergeActivity(activity.items.map((i) => ({ account: i.account, items: i.data ?? undefined }))), [activity.items])
  const callRows = useMemo(() => mergeCalls(calls.items.map((i) => ({ account: i.account, items: i.data ?? undefined }))), [calls.items])
  const known = current.items.map((i) => i.at).filter((x): x is number => !!x)

  const refresh = async () => {
    setRefreshing(true)
    await current.refresh()
    setRefreshing(false)
  }

  const header = (
    <View>
      <Host matchContents={{ vertical: true }} style={styles.segment}>
        <Picker modifiers={[pickerStyle('segmented')]} onSelectionChange={(v: string) => setView(v === 'calls' ? 'calls' : 'activity')} selection={view}>
          <SwiftText modifiers={[tag('activity')]}>{t('Aktivität')}</SwiftText>
          <SwiftText modifiers={[tag('calls')]}>{t('Anrufe')}</SwiftText>
        </Picker>
      </Host>
      <StatusBanner
        accounts={teams}
        at={known.length ? Math.min(...known) : undefined}
        errors={current.items.filter((i) => i.error).map((i) => ({ account: i.account, error: i.error }))}
        reachable={reachable.length > 0 || !teams.length}
      />
    </View>
  )
  const empty = !teams.length ? (
    <Empty symbol="bell" text={t('Sobald Plenum auf einem Gerät mit einem Teams-Konto angemeldet ist, erscheint hier die Aktivität.')} title={t('Keine Aktivität')} />
  ) : current.loading && !known.length ? (
    <ActivityIndicator style={styles.loading} />
  ) : view === 'activity' ? (
    <Empty symbol="bell" title={t('Keine Aktivität')} />
  ) : (
    <Empty symbol="phone" title={t('Keine Anrufe')} />
  )

  const common = {
    contentInsetAdjustmentBehavior: 'automatic' as const,
    ItemSeparatorComponent: () => <View style={styles.separator} />,
    ListEmptyComponent: empty,
    ListHeaderComponent: header,
    refreshControl: <RefreshControl onRefresh={refresh} refreshing={refreshing} />,
    style: styles.list
  }

  return (
    <>
      <Stack.Screen options={{ title: t('Aktivität') }} />
      <SettingsButton />
      {view === 'activity' ? (
        <FlatList {...common} data={activityRows} keyExtractor={(r) => `${r.account}|${r.item.id}`} renderItem={({ item }) => <ActivityRow row={item} />} />
      ) : (
        <FlatList {...common} data={callRows} keyExtractor={(r) => `${r.account}|${r.item.id}`} renderItem={({ item }) => <CallRow row={item} />} />
      )}
    </>
  )
}

function ActivityRow({ row }: { row: AccountItem<ActivityItem> }) {
  const a = row.item
  const icon = TYPE_ICON[a.type] ?? TYPE_ICON.other
  const open = a.conversationId ? () => router.push(chatPath(row.account, a.conversationId ?? '', 'activity') as Href) : undefined
  const preview = a.meeting ? `${a.meeting.cancelled ? `${t('Abgesagt')} · ` : ''}${eventTimeRange(a.meeting.start, a.meeting.end ?? a.meeting.start, false)}` : a.preview
  return (
    <Pressable disabled={!open} onPress={open} style={({ pressed }) => [styles.row, pressed && { backgroundColor: C.pressed }]}>
      <View style={[styles.unread, !a.read && { backgroundColor: C.accent }]} />
      <View>
        <Avatar account={row.account} mri={a.actor} name={a.actorName ?? a.title} size={44} />
        <View style={[styles.typeBadge, { backgroundColor: icon.color }]}>
          <Icon color="#fff" name={icon.name} size={11} />
        </View>
      </View>
      <View style={styles.body}>
        <View style={styles.top}>
          <Text numberOfLines={1} style={[styles.title, !a.read && styles.bold]}>
            {a.actorName ? `${a.actorName}` : a.title}
          </Text>
          <Text style={styles.time}>{listTime(a.time)}</Text>
        </View>
        {a.actorName ? (
          <Text numberOfLines={1} style={styles.sub}>
            {a.meeting?.subject ?? a.title}
          </Text>
        ) : null}
        {preview ? (
          <Text numberOfLines={2} style={styles.preview}>
            {preview}
          </Text>
        ) : null}
        {a.location ? (
          <Text numberOfLines={1} style={styles.location}>
            {a.location}
          </Text>
        ) : null}
      </View>
    </Pressable>
  )
}

function CallRow({ row }: { row: AccountItem<CallLogEntry> }) {
  const c = row.item
  const missed = c.state === 'missed' || (c.direction === 'incoming' && c.state === 'declined')
  const name = c.peerName || (c.participants?.length ? t('Gruppenanruf') : t('(Unbekannt)'))
  const what = missed ? t('Verpasst') : c.direction === 'incoming' ? t('Eingehend') : t('Ausgehend')
  const detail = c.durationSec ? `${what} · ${callDuration(c.durationSec)}` : what
  const open = c.threadId ? () => router.push(chatPath(row.account, c.threadId ?? '', 'activity') as Href) : undefined
  return (
    <Pressable disabled={!open} onPress={open} style={({ pressed }) => [styles.row, pressed && { backgroundColor: C.pressed }]}>
      <View style={styles.callIcon}>
        <Icon color={missed ? C.red : C.secondary} name={c.isVideo ? 'video.fill' : c.direction === 'incoming' ? 'phone.arrow.down.left' : 'phone.arrow.up.right'} size={16} />
      </View>
      <Avatar account={row.account} group={!c.peerMri && !!c.participants?.length} mri={c.peerMri} name={name} size={40} />
      <View style={styles.body}>
        <Text numberOfLines={1} style={[styles.title, missed && { color: C.red }]}>
          {name}
        </Text>
        <Text style={styles.preview}>{detail}</Text>
      </View>
      <Text style={styles.time}>{listTime(c.time)}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: C.plain },
  segment: { marginBottom: 6, marginHorizontal: GUTTER, marginTop: 4 },
  loading: { paddingVertical: 80 },
  separator: { backgroundColor: C.separator, height: StyleSheet.hairlineWidth, marginLeft: 76 },
  row: { alignItems: 'center', backgroundColor: C.plain, flexDirection: 'row', gap: 10, paddingLeft: 6, paddingRight: GUTTER, paddingVertical: 10 },
  unread: { borderRadius: 5, height: 10, width: 10 },
  typeBadge: { alignItems: 'center', borderColor: C.plain, borderRadius: 11, borderWidth: 2, bottom: -3, height: 22, justifyContent: 'center', position: 'absolute', right: -5, width: 22 },
  body: { flex: 1, gap: 1 },
  top: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  title: { color: C.label, flex: 1, fontSize: 16, fontWeight: '500' },
  bold: { fontWeight: '700' },
  sub: { color: C.label, fontSize: 15 },
  preview: { color: C.secondary, fontSize: 15, lineHeight: 20 },
  location: { color: C.tertiary, fontSize: 13 },
  time: { color: C.secondary, fontSize: 14 },
  callIcon: { alignItems: 'center', width: 20 }
})
