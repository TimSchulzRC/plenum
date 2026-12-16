// Zeitleiste für Tag, 3 Tage und Woche wie in Kalender auf dem iPhone: oben die Tage, darunter ganztägige
// Termine, dann die Stunden mit den Terminen als Blöcken und der roten Linie „jetzt“. Wischen blättert.
import { Link, type Href } from 'expo-router'
import { useRef, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Directions, GestureDetector, useFlingGesture, useSimultaneousGestures } from 'react-native-gesture-handler'
import { t } from '@shared/i18n'
import type { AccountEvent, AgendaDay, AgendaEntry } from '../logic/calendar'
import { isDeclined, isPast } from '../logic/calendar'
import { initialMinutes, isAllDayEntry, layoutDay, wallMinutes, type TimedBlock } from '../logic/calendar-views'
import { clock, dayTitle, daysBetween, weekday } from '../logic/format'
import { eventPath } from '../logic/routes'
import { useNow } from '../lib/accounts'
import { useTab } from './tab'
import { C } from './theme'

export const HOUR = 50
const LABEL_W = 48
const ALL_DAY_ROWS = 2
const CHIP_H = 20
// Höhe der schwebenden Tableiste über dem unteren Rand
const TAB_BAR = 64

// Wischen nach links oder rechts blättert vor oder zurück, mit month auch nach oben oder unten wie im Monat von iOS
export function Swipe({ onStep, children, month }: { onStep: (dir: 1 | -1) => void; children: ReactNode; month?: boolean }) {
  const step = useRef(onStep)
  step.current = onStep
  const left = useFlingGesture({ direction: Directions.LEFT, runOnJS: true, onActivate: () => step.current(1) })
  const right = useFlingGesture({ direction: Directions.RIGHT, runOnJS: true, onActivate: () => step.current(-1) })
  const up = useFlingGesture({ direction: Directions.UP, enabled: !!month, runOnJS: true, onActivate: () => step.current(1) })
  const down = useFlingGesture({ direction: Directions.DOWN, enabled: !!month, runOnJS: true, onActivate: () => step.current(-1) })
  const all = useSimultaneousGestures(left, right, up, down)
  return (
    <GestureDetector gesture={all}>
      {/* Der Monat ist nur so hoch wie sein Raster, die Zeitleiste füllt den Rest */}
      <View collapsable={false} style={month ? undefined : styles.fill}>
        {children}
      </View>
    </GestureDetector>
  )
}

export function TimeGrid({
  days,
  agenda,
  colorOf,
  header,
  onOpenDay,
  onStep
}: {
  days: number[]
  agenda: AgendaDay[]
  colorOf: (e: AccountEvent) => string
  // Über der Zeitleiste, etwa der Wochenstreifen in der Tagesansicht. Ohne: die Tage als Spaltenköpfe.
  header?: ReactNode
  onOpenDay: (day: number) => void
  onStep: (dir: 1 | -1) => void
}) {
  const now = useNow(60_000)
  const entriesOf = (day: number) => agenda.find((a) => daysBetween(a.day, day) === 0)?.entries ?? []
  const columns = days.map((day) => {
    const entries = entriesOf(day)
    return { day, allDay: entries.filter(isAllDayEntry), blocks: layoutDay(entries, day) }
  })
  const allDayRows = Math.min(ALL_DAY_ROWS + 1, Math.max(0, ...columns.map((c) => c.allDay.length)))
  // Beim Öffnen: kurz vor jetzt oder dem ersten Termin. Danach bleibt die Höhe beim Blättern.
  const start = useRef(initialMinutes(days, columns.flatMap((c) => c.blocks), now))
  const scroll = useRef<ScrollViewInstance>(null)
  const placed = useRef(false)
  const insets = useSafeAreaInsets()
  // Nach dem Layout. Die Abstände für die Tableiste setzt die Zeitleiste selbst: Passt iOS sie an, verschiebt
  // es den Sprung danach wieder.
  const place = () => {
    if (placed.current) return
    placed.current = true
    requestAnimationFrame(() => scroll.current?.scrollTo({ y: (start.current / 60) * HOUR, animated: false }))
  }
  const single = days.length === 1
  // Mit heute steht die Uhrzeit in Rot links, die Stunde daneben entfällt wie in Kalender
  const showsNow = days.some((d) => daysBetween(d, now) === 0)

  return (
    <View style={styles.fill}>
      {header ?? (
        <View style={styles.heads}>
          <View style={{ width: LABEL_W }} />
          {days.map((day) => {
            const today = daysBetween(day, now) === 0
            return (
              <Pressable accessibilityLabel={dayTitle(day)} accessibilityRole="button" key={day} onPress={() => onOpenDay(day)} style={styles.head}>
                <Text style={[styles.headName, today && { color: C.red }]}>{weekday(day, 'short').replace(/\.$/, '').slice(0, 2).toUpperCase()}</Text>
                <View style={[styles.headCircle, today && { backgroundColor: C.red }]}>
                  <Text style={[styles.headNum, today && styles.headNumToday]}>{new Date(day).getDate()}</Text>
                </View>
              </Pressable>
            )
          })}
        </View>
      )}
      {allDayRows > 0 && (
        <View style={[styles.allDay, { height: allDayRows * (CHIP_H + 2) + 6 }]}>
          <Text style={styles.allDayLabel}>{t('ganztägig')}</Text>
          {columns.map((c) => (
            <View key={c.day} style={styles.allDayCol}>
              {c.allDay.slice(0, c.allDay.length > ALL_DAY_ROWS + 1 ? ALL_DAY_ROWS : ALL_DAY_ROWS + 1).map((entry) => (
                <EventLink entry={entry} key={`${entry.account}|${entry.event.id}`}>
                  <View style={[styles.chip, { height: CHIP_H }]}>
                    <View style={[styles.tint, { backgroundColor: colorOf(entry) }]} />
                    <Text numberOfLines={1} style={[styles.chipText, isDeclined(entry.event) && styles.strike]}>
                      {entry.event.subject || t('(Kein Betreff)')}
                    </Text>
                  </View>
                </EventLink>
              ))}
              {c.allDay.length > ALL_DAY_ROWS + 1 && (
                <Pressable onPress={() => onOpenDay(c.day)} style={[styles.chip, styles.more]}>
                  <Text numberOfLines={1} style={styles.moreText}>
                    {t('+{n} weitere', { n: c.allDay.length - ALL_DAY_ROWS })}
                  </Text>
                </Pressable>
              )}
            </View>
          ))}
        </View>
      )}
      <Swipe onStep={onStep}>
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + TAB_BAR }} contentInsetAdjustmentBehavior="never" onLayout={place} ref={scroll} style={styles.fill}>
          <View style={[styles.hours, { height: 24 * HOUR + 16 }]}>
            {Array.from({ length: 25 }, (_, h) => (
              <View key={h} style={[styles.hourRow, { top: h * HOUR + 8 }]}>
                <Text style={styles.hourText}>{h < 24 && !(showsNow && Math.abs(wallMinutes(now) - h * 60) < 15) ? clock(new Date(2000, 0, 1, h).getTime()) : ''}</Text>
                <View style={styles.hourLine} />
              </View>
            ))}
            <View style={styles.cols}>
              {columns.map((c) => {
                const today = daysBetween(c.day, now) === 0
                return (
                  <View key={c.day} style={[styles.col, !single && styles.colBorder]}>
                    {c.blocks.map((b) => (
                      <Block block={b} color={colorOf(b.entry)} key={`${b.entry.account}|${b.entry.event.id}`} narrow={days.length > 3} now={now} />
                    ))}
                    {today && (
                      <View pointerEvents="none" style={[styles.now, { top: (wallMinutes(now) / 60) * HOUR - 4 }]}>
                        <View style={styles.nowDot} />
                        <View style={styles.nowLine} />
                      </View>
                    )}
                  </View>
                )
              })}
            </View>
            {showsNow && (
              <Text style={[styles.nowLabel, { top: (wallMinutes(now) / 60) * HOUR + 8 - 7 }]}>{clock(now)}</Text>
            )}
          </View>
        </ScrollView>
      </Swipe>
    </View>
  )
}

function EventLink({ entry, children }: { entry: AgendaEntry; children: ReactNode }) {
  const tab = useTab()
  return (
    <Link asChild href={eventPath(entry.account, entry.event.id, tab) as Href}>
      <Link.Trigger>
        <Pressable accessibilityRole="button">{children}</Pressable>
      </Link.Trigger>
      <Link.Preview />
    </Link>
  )
}

function Block({ block, color, narrow, now }: { block: TimedBlock; color: string; narrow: boolean; now: number }) {
  const e = block.entry.event
  const height = Math.max(((block.bottom - block.top) / 60) * HOUR, 18)
  const declined = isDeclined(e)
  const dim = isPast(e, now) || declined
  const tentative = e.myResponse === 'tentativelyAccepted' || e.myResponse === 'notResponded'
  const showTime = height >= 34 && !narrow
  return (
    <View
      style={{
        position: 'absolute',
        top: (block.top / 60) * HOUR + 8,
        height: height - 1,
        left: `${(block.col / block.cols) * 100}%`,
        width: `${100 / block.cols}%`,
        paddingHorizontal: 1
      }}
    >
      <EventLink entry={block.entry}>
        <View accessibilityLabel={`${e.subject}, ${clock(e.start)}`} style={[styles.block, { height: height - 1 }, dim && styles.dimBlock]}>
          <View style={[styles.tint, { backgroundColor: color }, tentative && !declined && styles.tintTentative]} />
          <View style={[styles.blockBar, { backgroundColor: color }]} />
          <View style={styles.blockTexts}>
            <Text numberOfLines={Math.max(1, Math.floor((height - (showTime ? 16 : 4)) / 15))} style={[styles.blockTitle, narrow && styles.blockTitleNarrow, declined && styles.strike]}>
              {e.subject || t('(Kein Betreff)')}
            </Text>
            {showTime && (
              <Text numberOfLines={1} style={styles.blockTime}>
                {block.entry.continued ? `${t('bis')} ${clock(e.end)}` : clock(e.start)}
                {!block.entry.continued && e.location ? ` · ${e.location}` : ''}
              </Text>
            )}
          </View>
        </View>
      </EventLink>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  heads: { flexDirection: 'row', paddingBottom: 6, borderBottomColor: C.separator, borderBottomWidth: StyleSheet.hairlineWidth },
  head: { alignItems: 'center', flex: 1, gap: 2 },
  headName: { color: C.secondary, fontSize: 11, fontWeight: '600' },
  headCircle: { alignItems: 'center', borderRadius: 15, height: 30, justifyContent: 'center', width: 30 },
  headNum: { color: C.label, fontSize: 17, fontVariant: ['tabular-nums'] },
  headNumToday: { color: '#fff', fontWeight: '600' },
  allDay: { borderBottomColor: C.separator, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', paddingVertical: 3 },
  allDayLabel: { color: C.secondary, fontSize: 10, paddingTop: 4, textAlign: 'right', paddingRight: 6, width: LABEL_W },
  allDayCol: { flex: 1, gap: 2, paddingHorizontal: 1 },
  chip: { backgroundColor: C.plain, borderRadius: 4, justifyContent: 'center', overflow: 'hidden', paddingHorizontal: 4 },
  chipText: { color: C.label, fontSize: 11, fontWeight: '600' },
  more: { height: CHIP_H },
  moreText: { color: C.secondary, fontSize: 11 },
  hours: { position: 'relative' },
  hourRow: { alignItems: 'center', flexDirection: 'row', height: 14, left: 0, marginTop: -7, position: 'absolute', right: 0 },
  hourText: { color: C.secondary, fontSize: 11, fontVariant: ['tabular-nums'], paddingRight: 6, textAlign: 'right', width: LABEL_W },
  hourLine: { backgroundColor: C.separator, flex: 1, height: StyleSheet.hairlineWidth },
  cols: { bottom: 0, flexDirection: 'row', left: LABEL_W, position: 'absolute', right: 0, top: 0 },
  col: { flex: 1 },
  colBorder: { borderLeftColor: C.separator, borderLeftWidth: StyleSheet.hairlineWidth },
  block: { backgroundColor: C.plain, borderRadius: 5, flexDirection: 'row', overflow: 'hidden' },
  dimBlock: { opacity: 0.55 },
  tint: { ...StyleSheet.absoluteFill, opacity: 0.22 },
  tintTentative: { opacity: 0.1 },
  blockBar: { width: 3 },
  blockTexts: { flex: 1, paddingHorizontal: 4, paddingVertical: 2 },
  blockTitle: { color: C.label, fontSize: 12, fontWeight: '600', lineHeight: 15 },
  blockTitleNarrow: { fontSize: 11, lineHeight: 14 },
  blockTime: { color: C.secondary, fontSize: 11 },
  strike: { textDecorationLine: 'line-through' },
  now: { alignItems: 'center', flexDirection: 'row', height: 8, left: -4, marginTop: 8, position: 'absolute', right: 0 },
  nowDot: { backgroundColor: C.red, borderRadius: 4, height: 8, width: 8 },
  nowLine: { backgroundColor: C.red, flex: 1, height: 1.5 },
  nowLabel: { backgroundColor: C.plain, color: C.red, fontSize: 11, fontVariant: ['tabular-nums'], fontWeight: '600', left: 0, paddingRight: 6, position: 'absolute', textAlign: 'right', width: LABEL_W }
})
