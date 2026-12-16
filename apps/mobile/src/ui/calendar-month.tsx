// Monatsansicht wie in Kalender auf dem iPhone: das Raster des Monats mit Punkten für Tage mit Terminen.
// Ein Tipp wählt den Tag (darunter seine Termine), ein zweiter öffnet ihn in der Tagesansicht.
import * as Haptics from 'expo-haptics'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { AccountEvent, AgendaDay } from '../logic/calendar'
import { isDeclined } from '../logic/calendar'
import { monthGrid } from '../logic/calendar-views'
import { dayKey, dayTitle, daysBetween, weekday } from '../logic/format'
import { Swipe } from './calendar-grid'
import { C } from './theme'

const MAX_DOTS = 3

export function MonthGrid({
  focus,
  firstWeekday,
  agenda,
  colorOf,
  onSelect,
  onOpenDay,
  onStep
}: {
  focus: number
  firstWeekday: number
  agenda: AgendaDay[]
  colorOf: (e: AccountEvent) => string
  onSelect: (day: number) => void
  onOpenDay: (day: number) => void
  onStep: (dir: 1 | -1) => void
}) {
  const weeks = monthGrid(focus, firstWeekday)
  const month = new Date(focus).getMonth()
  const now = Date.now()
  const colors = new Map(agenda.map((d) => [d.key, [...new Set(d.entries.filter((e) => !isDeclined(e.event)).map(colorOf))].slice(0, MAX_DOTS)]))
  return (
    <Swipe month onStep={onStep}>
      <View style={styles.names}>
        {weeks[0].map((d) => (
          <Text key={d} style={styles.name}>
            {weekday(d, 'short').replace(/\.$/, '').slice(0, 2).toUpperCase()}
          </Text>
        ))}
      </View>
      {weeks.map((week) => (
        <View key={week[0]} style={styles.week}>
          {week.map((d) => {
            const today = daysBetween(d, now) === 0
            const selected = daysBetween(d, focus) === 0
            const other = new Date(d).getMonth() !== month
            const dots = colors.get(dayKey(d)) ?? []
            return (
              <Pressable
                accessibilityLabel={dayTitle(d)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                key={d}
                onPress={() => {
                  void Haptics.selectionAsync()
                  if (selected) onOpenDay(d)
                  else onSelect(d)
                }}
                style={styles.cell}
              >
                <View style={[styles.circle, selected && { backgroundColor: today ? C.red : C.label }]}>
                  <Text style={[styles.num, other && { color: C.tertiary }, today && !selected && { color: C.red }, selected && { color: today ? '#fff' : C.plain, fontWeight: '600' }]}>
                    {new Date(d).getDate()}
                  </Text>
                </View>
                <View style={styles.dots}>
                  {dots.map((c) => (
                    <View key={c} style={[styles.dot, { backgroundColor: c }]} />
                  ))}
                </View>
              </Pressable>
            )
          })}
        </View>
      ))}
    </Swipe>
  )
}

const styles = StyleSheet.create({
  names: { flexDirection: 'row', paddingBottom: 4, paddingHorizontal: 8 },
  name: { color: C.secondary, flex: 1, fontSize: 11, fontWeight: '600', textAlign: 'center' },
  week: { borderTopColor: C.separator, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', paddingHorizontal: 8 },
  cell: { alignItems: 'center', flex: 1, gap: 2, height: 50, paddingTop: 4 },
  circle: { alignItems: 'center', borderRadius: 16, height: 32, justifyContent: 'center', width: 32 },
  num: { color: C.label, fontSize: 18, fontVariant: ['tabular-nums'] },
  dots: { flexDirection: 'row', gap: 3, height: 6 },
  dot: { borderRadius: 3, height: 6, width: 6 }
})
