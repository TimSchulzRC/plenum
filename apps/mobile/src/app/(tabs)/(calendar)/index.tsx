// Kalender: Termine aller Konten als Liste nach Tagen, ab heute (oder dem gewählten Tag). Oben die Woche
// zum Springen, „Heute“ und das Datumsblatt rechts in der Kopfzeile.
import { router, Stack } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
import { agendaDays, nowIndex, weekOf, type AgendaDay, type AgendaEntry } from '../../../logic/calendar'
import { addDays, dayKey, daysBetween, monthTitle, startOfDay } from '../../../logic/format'
import { setAnchor, useAnchor, useCalendarData } from '../../../lib/calendar-data'
import { firstWeekday } from '../../../lib/i18n'
import { DayHeader, EmptyDay, EventRow, NowLine, WeekStrip } from '../../../ui/calendar'
import { Empty } from '../../../ui/list'
import { StatusBanner } from '../../../ui/status'
import { SettingsButton } from '../../../ui/tab'
import { C } from '../../../ui/theme'

type Item = { kind: 'event'; entry: AgendaEntry } | { kind: 'now' } | { kind: 'empty' }

export default function CalendarScreen() {
  const anchor = useAnchor()
  const data = useCalendarData(anchor)
  const [selected, setSelected] = useState(anchor)
  // Frühere Tage erst auf Wunsch, damit die Liste ohne Messen bei heute beginnt
  const [showPast, setShowPast] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const list = useRef<SectionList<Item, AgendaDay>>(null)
  const today = startOfDay(Date.now())

  // Neuer Anker aus dem Datumsblatt oder einer Mitteilung: Liste beginnt an diesem Tag
  useEffect(() => {
    setSelected(anchor)
    setShowPast(false)
  }, [anchor])

  const days = useMemo(() => agendaDays(data.events, showPast ? data.start : anchor, data.end), [data.events, data.start, data.end, anchor, showPast])
  const sections = useMemo(
    () =>
      days.map((d) => {
        const isToday = daysBetween(d.day, today) === 0
        const items: Item[] = d.entries.map((entry) => ({ kind: 'event', entry }))
        if (isToday) items.splice(nowIndex(d.entries), 0, { kind: 'now' })
        if (!d.entries.length) items.push({ kind: 'empty' })
        return { ...d, data: items }
      }),
    [days, today]
  )
  const busy = useMemo(() => new Set(days.filter((d) => d.entries.length).map((d) => d.key)), [days])

  const jumpTo = (day: number) => {
    setSelected(day)
    const key = dayKey(day)
    const index = sections.findIndex((s) => s.key >= key)
    if (index !== -1 && day >= (showPast ? data.start : anchor) && day < data.end) {
      list.current?.scrollToLocation({ sectionIndex: index, itemIndex: 0, viewOffset: 0, animated: true })
    } else {
      setShowPast(false)
      setAnchor(day)
    }
  }

  const goToday = () => {
    setSelected(today)
    setShowPast(false)
    if (anchor !== today) setAnchor(today)
    else list.current?.scrollToLocation({ sectionIndex: 0, itemIndex: 0, viewOffset: 0, animated: true })
  }

  const refresh = async () => {
    setRefreshing(true)
    await data.refresh()
    setRefreshing(false)
  }

  const noAccounts = !data.accounts.length
  const accountOf = (key: string) => data.accounts.find((a) => a.key === key)

  return (
    <>
      <Stack.Screen options={{ title: monthTitle(selected) }} />
      <SettingsButton />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button onPress={goToday}>{t('Heute')}</Stack.Toolbar.Button>
        <Stack.Toolbar.Button accessibilityLabel={t('Gehe zu Datum')} icon="calendar.badge.clock" onPress={() => router.push('/jump')} />
      </Stack.Toolbar>
      <SectionList
        contentInsetAdjustmentBehavior="automatic"
        initialNumToRender={30}
        keyExtractor={(item, i) => (item.kind === 'event' ? `${item.entry.account}|${item.entry.event.id}|${i}` : `${item.kind}${i}`)}
        ListEmptyComponent={noAccounts ? <Empty symbol="calendar" text={t('Melde dich in Plenum auf dem Mac oder PC mit diesem Plenum-Konto an, dann erscheinen hier deine Konten.')} title={t('Noch keine Konten')} /> : undefined}
        ListHeaderComponent={
          <View>
            <WeekStrip
              busy={busy}
              days={weekOf(selected, firstWeekday)}
              onNext={() => jumpTo(addDays(selected, 7))}
              onPrev={() => jumpTo(addDays(selected, -7))}
              onSelect={jumpTo}
              selected={selected}
            />
            <StatusBanner accounts={data.accounts} at={data.at} errors={data.errors} reachable={data.reachable || noAccounts} />
            {!showPast && !noAccounts && (
              <Pressable accessibilityRole="button" onPress={() => setShowPast(true)} style={styles.earlier}>
                <Text style={styles.earlierText}>{t('Frühere Termine')}</Text>
              </Pressable>
            )}
          </View>
        }
        maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
        onRefresh={refresh}
        onScrollToIndexFailed={() => undefined}
        refreshing={refreshing}
        renderItem={({ item }) =>
          item.kind === 'now' ? (
            <NowLine />
          ) : item.kind === 'empty' ? (
            <EmptyDay />
          ) : (
            <EventRow account={accountOf(item.entry.account)} color={data.colorOf(item.entry)} entry={item.entry} />
          )
        }
        renderSectionHeader={({ section }) => <DayHeader day={section.day} />}
        sections={noAccounts ? [] : sections}
        stickySectionHeadersEnabled
        style={styles.list}
      />
    </>
  )
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: C.plain },
  earlier: { alignItems: 'center', paddingVertical: 8 },
  earlierText: { color: C.accent, fontSize: 15 }
})
