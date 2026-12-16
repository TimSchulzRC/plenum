// Kalender: Termine aller Konten in der Ansicht, die man oben rechts wählt, wie in Kalender auf dem iPhone:
// Liste, Tag, 3 Tage, Woche oder Monat. „Heute“ springt zurück, das Datumsblatt zu einem beliebigen Tag.
import { router, Stack } from 'expo-router'
import { useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, SectionList, StyleSheet, Text, useColorScheme, View } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'
import { t } from '@shared/i18n'
import { agendaDays, nowIndex, weekOf, type AgendaDay, type AgendaEntry } from '../../../logic/calendar'
import { CALENDAR_VIEWS, GRID_DAYS, LIST_DAYS, stepView, viewRange, type CalendarView, type Range } from '../../../logic/calendar-views'
import { addDays, daysBetween, monthTitle, startOfDay } from '../../../logic/format'
import { setAnchor, useAnchor, useCalendarData, type CalendarData } from '../../../lib/calendar-data'
import { firstWeekday } from '../../../lib/i18n'
import { useLocal } from '../../../lib/storage'
import { DayHeader, EmptyDay, EventRow, NowLine, WeekStrip } from '../../../ui/calendar'
import { TimeGrid } from '../../../ui/calendar-grid'
import { MonthGrid } from '../../../ui/calendar-month'
import { Empty } from '../../../ui/list'
import { StatusBanner } from '../../../ui/status'
import { SettingsButton } from '../../../ui/tab'
import { C } from '../../../ui/theme'

const VIEW_LABEL: Record<CalendarView, () => string> = {
  list: () => t('Liste'),
  day: () => t('Tag'),
  threeDays: () => t('3 Tage'),
  week: () => t('Woche'),
  month: () => t('Monat')
}

const VIEW_ICON: Record<CalendarView, SFSymbol> = {
  list: 'list.bullet',
  day: 'calendar.day.timeline.left',
  threeDays: 'rectangle.split.3x1',
  week: 'rectangle.split.3x3',
  month: 'calendar'
}

// Wie weit die Liste nach dem gewählten Tag beim Scrollen höchstens wächst
const LIST_MAX_DAYS = 366

export default function CalendarScreen() {
  const focus = useAnchor()
  const [stored, setView] = useLocal<CalendarView>('calendarView', 'list')
  const view = CALENDAR_VIEWS.includes(stored) ? stored : 'list'
  // Die Liste beginnt am gewählten Tag und wächst beim Scrollen in beide Richtungen. visible ist der Tag oben in
  // der Liste, reset zählt Sprünge zum selben Tag (die Liste beginnt dann neu oben).
  const fresh = (day: number, reset = 0) => ({ focus: day, start: day, end: addDays(day, LIST_DAYS), visible: day, reset })
  const [list, setList] = useState(() => fresh(focus))
  const listRange = list.focus === focus ? list : fresh(focus)
  if (listRange !== list) setList(listRange)
  // Die Tagesansicht zeigt darüber ihre Woche, mit Punkten für Tage mit Terminen
  // Die Liste lädt ganze Wochen, damit der Wochenstreifen an ihren Rändern seine Punkte hat
  const range: Range =
    view === 'list'
      ? { start: weekOf(listRange.start, firstWeekday)[0], end: addDays(weekOf(addDays(listRange.end, -1), firstWeekday)[0], 7) }
      : view === 'day'
        ? viewRange('week', focus, firstWeekday)
        : viewRange(view, focus, firstWeekday)
  const data = useCalendarData(range)

  // Zum Tag springen. Ist er schon gewählt, beginnt die Liste trotzdem neu oben.
  const go = (day: number) => {
    const d = startOfDay(day)
    if (d === focus) setList(fresh(d, listRange.reset + 1))
    else setAnchor(d)
  }
  // „Heute“ baut die Zeitleiste neu auf, so steht sie wieder kurz vor jetzt
  const [todays, setTodays] = useState(0)
  const goToday = () => {
    setTodays((n) => n + 1)
    go(Date.now())
  }
  const openDay = (day: number) => {
    setAnchor(day)
    setView('day')
  }

  const noAccounts = !data.accounts.length
  // Grund der Kopfzeile wie systemBackground. Systemfarben löst die Kopfzeile nur einmal auf, nicht beim Wechsel
  // zwischen hell und dunkel.
  const bar = useColorScheme() === 'dark' ? '#000000' : '#ffffff'
  const title = monthTitle(view === 'list' ? listRange.visible : focus)

  return (
    <>
      {/* Nicht durchsichtig: Sonst kleben die Tagesköpfe der Liste unter der Kopfzeile, und die Ansichten müssten
          ihre Höhe selbst abziehen */}
      <Stack.Screen options={{ title, headerLargeTitle: view === 'list', headerTransparent: false, headerStyle: { backgroundColor: bar }, headerLargeStyle: { backgroundColor: bar } }} />
      <SettingsButton />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button onPress={goToday}>{t('Heute')}</Stack.Toolbar.Button>
        <Stack.Toolbar.Menu accessibilityLabel={t('Ansicht')} icon={VIEW_ICON[view]}>
          <Stack.Toolbar.Menu inline>
            {CALENDAR_VIEWS.map((v) => (
              <Stack.Toolbar.MenuAction icon={VIEW_ICON[v]} isOn={v === view} key={v} onPress={() => setView(v)}>
                {VIEW_LABEL[v]()}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
          <Stack.Toolbar.MenuAction icon="calendar.badge.clock" onPress={() => router.push('/jump')}>
            {t('Gehe zu Datum')}
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      {noAccounts ? (
        <ScrollView contentInsetAdjustmentBehavior="automatic" style={styles.fill}>
          <Empty symbol="calendar" text={t('Melde dich in Plenum auf dem Mac oder PC mit diesem Plenum-Konto an, dann erscheinen hier deine Konten.')} title={t('Noch keine Konten')} />
        </ScrollView>
      ) : view === 'list' ? (
        <AgendaList
          data={data}
          focus={focus}
          key={`${focus}|${listRange.reset}`}
          onEarlier={() => setList((l) => ({ ...l, start: addDays(l.start, -LIST_DAYS) }))}
          onLater={() => setList((l) => (daysBetween(l.focus, l.end) < LIST_MAX_DAYS ? { ...l, end: addDays(l.end, LIST_DAYS) } : l))}
          onSelect={go}
          onVisible={(visible) => setList((l) => ({ ...l, visible }))}
          range={listRange}
        />
      ) : view === 'month' ? (
        <MonthView data={data} focus={focus} onOpenDay={openDay} />
      ) : (
        <GridView data={data} focus={focus} key={todays} onOpenDay={openDay} view={view} />
      )}
    </>
  )
}

type Item = { kind: 'event'; entry: AgendaEntry } | { kind: 'now' } | { kind: 'empty' }

// Liste nach Tagen ab dem gewählten Tag. Der Wochenstreifen und der Titel folgen dem Tag oben in der Liste.
function AgendaList({
  data,
  focus,
  range,
  onSelect,
  onVisible,
  onEarlier,
  onLater
}: {
  data: CalendarData
  focus: number
  range: Range & { visible: number }
  onSelect: (day: number) => void
  onVisible: (day: number) => void
  onEarlier: () => void
  onLater: () => void
}) {
  const [refreshing, setRefreshing] = useState(false)
  const today = startOfDay(Date.now())
  const days = useMemo(() => agendaDays(data.events, range.start, range.end, Date.now(), [focus]), [data.events, range.start, range.end, focus])
  const sections = useMemo(
    () =>
      days.map((d) => {
        const items: Item[] = d.entries.map((entry) => ({ kind: 'event', entry }))
        if (daysBetween(d.day, today) === 0) items.splice(nowIndex(d.entries), 0, { kind: 'now' })
        if (!d.entries.length) items.push({ kind: 'empty' })
        return { ...d, data: items }
      }),
    [days, today]
  )
  // Der oberste sichtbare Tag bestimmt Titel und Wochenstreifen
  const report = useRef(onVisible)
  report.current = onVisible
  const shown = useRef(range.visible)
  const onViewable = useRef(({ viewableItems }: { viewableItems: { section?: unknown }[] }) => {
    const first = viewableItems.find((v) => v.section)?.section as AgendaDay | undefined
    if (first && first.day !== shown.current) {
      shown.current = first.day
      report.current(first.day)
    }
  }).current
  const strip = range.visible
  const week = weekOf(strip, firstWeekday)
  const busy = useBusy(data, week)

  const refresh = async () => {
    setRefreshing(true)
    await data.refresh()
    setRefreshing(false)
  }
  const accountOf = (key: string) => data.accounts.find((a) => a.key === key)

  return (
    <SectionList
      contentInsetAdjustmentBehavior="automatic"
      initialNumToRender={30}
      keyExtractor={(item, i) => (item.kind === 'event' ? `${item.entry.account}|${item.entry.event.id}|${i}` : `${item.kind}${i}`)}
      ListHeaderComponent={
        <View>
          <WeekStrip busy={busy} days={week} onNext={() => onSelect(addDays(strip, 7))} onPrev={() => onSelect(addDays(strip, -7))} onSelect={onSelect} selected={strip} />
          <StatusBanner accounts={data.accounts} at={data.at} errors={data.errors} reachable={data.reachable} />
          <Pressable accessibilityRole="button" onPress={onEarlier} style={styles.earlier}>
            <Text style={styles.earlierText}>{t('Frühere Termine')}</Text>
          </Pressable>
        </View>
      }
      // onEndReached kommt nur einmal je Länge. Bringen vier Wochen keine Termine, wächst die Liste über den Knopf weiter.
      ListFooterComponent={
        daysBetween(focus, range.end) < LIST_MAX_DAYS ? (
          <Pressable accessibilityRole="button" onPress={onLater} style={styles.later}>
            <Text style={styles.earlierText}>{t('Spätere Termine')}</Text>
          </Pressable>
        ) : undefined
      }
      maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
      onEndReached={onLater}
      onEndReachedThreshold={1}
      onRefresh={refresh}
      onViewableItemsChanged={onViewable}
      refreshing={refreshing}
      renderItem={({ item }) =>
        item.kind === 'now' ? <NowLine /> : item.kind === 'empty' ? <EmptyDay /> : <EventRow account={accountOf(item.entry.account)} color={data.colorOf(item.entry)} entry={item.entry} />
      }
      renderSectionHeader={({ section }) => <DayHeader day={section.day} />}
      sections={sections}
      stickySectionHeadersEnabled
      style={styles.fill}
      viewabilityConfig={VIEWABILITY}
    />
  )
}

// Tage der Woche mit Terminen, für die Punkte im Wochenstreifen
function useBusy(data: CalendarData, week: number[]): Set<string> {
  return useMemo(() => new Set(agendaDays(data.events, week[0], addDays(week[0], 7)).filter((d) => d.entries.length).map((d) => d.key)), [data.events, week[0]])
}

const VIEWABILITY = { itemVisiblePercentThreshold: 1, minimumViewTime: 0 }

// Tag, 3 Tage oder Woche als Zeitleiste. Die Tagesansicht hat ihren Wochenstreifen darüber.
function GridView({ data, focus, view, onOpenDay }: { data: CalendarData; focus: number; view: CalendarView; onOpenDay: (day: number) => void }) {
  const range = viewRange(view, focus, firstWeekday)
  const columns = Array.from({ length: GRID_DAYS[view] ?? 1 }, (_, i) => addDays(range.start, i))
  const week = weekOf(focus, firstWeekday)
  const agenda = useMemo(() => agendaDays(data.events, range.start, range.end), [data.events, range.start, range.end])
  const busy = useBusy(data, week)
  return (
    <View style={styles.fill}>
      <StatusBanner accounts={data.accounts} at={data.at} errors={data.errors} reachable={data.reachable} />
      <TimeGrid
        agenda={agenda}
        colorOf={data.colorOf}
        days={columns}
        header={
          view === 'day' ? (
            <View style={styles.stripBar}>
              <WeekStrip busy={busy} days={week} onNext={() => setAnchor(addDays(focus, 7))} onPrev={() => setAnchor(addDays(focus, -7))} onSelect={setAnchor} selected={focus} />
            </View>
          ) : undefined
        }
        onOpenDay={onOpenDay}
        onStep={(dir) => setAnchor(stepView(view, focus, dir))}
      />
    </View>
  )
}

// Monatsraster, darunter die Termine des gewählten Tags
function MonthView({ data, focus, onOpenDay }: { data: CalendarData; focus: number; onOpenDay: (day: number) => void }) {
  const range = viewRange('month', focus, firstWeekday)
  const agenda = useMemo(() => agendaDays(data.events, range.start, range.end), [data.events, range.start, range.end])
  const day = agenda.find((d) => daysBetween(d.day, focus) === 0)
  const accountOf = (key: string) => data.accounts.find((a) => a.key === key)
  // Auf den ersten des Monats, aber im gleichen Monat wie heute auf heute
  const step = (dir: 1 | -1) => {
    const next = stepView('month', focus, dir)
    const today = startOfDay(Date.now())
    const d = new Date(next)
    const t0 = new Date(today)
    setAnchor(d.getFullYear() === t0.getFullYear() && d.getMonth() === t0.getMonth() ? today : next)
  }
  return (
    <View style={styles.fill}>
      <StatusBanner accounts={data.accounts} at={data.at} errors={data.errors} reachable={data.reachable} />
      <MonthGrid agenda={agenda} colorOf={data.colorOf} firstWeekday={firstWeekday} focus={focus} onOpenDay={onOpenDay} onSelect={setAnchor} onStep={step} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" style={[styles.fill, styles.monthList]}>
        <DayHeader day={focus} />
        {day?.entries.length ? (
          day.entries.map((entry) => <EventRow account={accountOf(entry.account)} color={data.colorOf(entry)} entry={entry} key={`${entry.account}|${entry.event.id}`} />)
        ) : (
          <EmptyDay />
        )}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: C.plain },
  earlier: { alignItems: 'center', paddingVertical: 8 },
  later: { alignItems: 'center', paddingVertical: 12 },
  earlierText: { color: C.accent, fontSize: 15 },
  stripBar: { borderBottomColor: C.separator, borderBottomWidth: StyleSheet.hairlineWidth },
  monthList: { borderTopColor: C.separator, borderTopWidth: StyleSheet.hairlineWidth }
})
