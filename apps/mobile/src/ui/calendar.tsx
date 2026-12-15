// Bausteine der Terminliste: Wochenstreifen, Tageskopf, Termin als Zeile und die rote Linie „jetzt“.
import * as Haptics from 'expo-haptics'
import { Link, type Href } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
import { replySources } from '@shared/rsvp'
import type { EventReply } from '@shared/types'
import type { Account } from '../logic/accounts'
import { isDeclined, isNow, isPast, type AgendaEntry } from '../logic/calendar'
import { clock, dayKey, dayTitle, daysBetween, weekday } from '../logic/format'
import { eventPath } from '../logic/routes'
import { join, joinUrlOf, respond } from '../lib/actions'
import { Icon } from './list'
import { useTab } from './tab'
import { C, GUTTER } from './theme'

export function WeekStrip({ days, selected, busy, onSelect, onPrev, onNext }: { days: number[]; selected: number; busy: Set<string>; onSelect: (day: number) => void; onPrev: () => void; onNext: () => void }) {
  const today = Date.now()
  return (
    <View style={styles.strip}>
      <Pressable accessibilityLabel={t('Vorherige Woche')} hitSlop={8} onPress={onPrev} style={styles.arrow}>
        <Icon color={C.accent} name="chevron.left" size={16} weight="semibold" />
      </Pressable>
      {days.map((d) => {
        const isToday = daysBetween(d, today) === 0
        const isSel = daysBetween(d, selected) === 0
        return (
          <Pressable
            accessibilityLabel={dayTitle(d)}
            accessibilityRole="button"
            accessibilityState={{ selected: isSel }}
            key={d}
            onPress={() => {
              void Haptics.selectionAsync()
              onSelect(d)
            }}
            style={styles.day}
          >
            <Text style={styles.dayName}>{weekday(d, 'short').replace(/\.$/, '').slice(0, 2).toUpperCase()}</Text>
            <View style={[styles.dayCircle, isSel && { backgroundColor: isToday ? C.red : C.label }]}>
              <Text style={[styles.dayNum, isToday && !isSel && { color: C.red }, isSel && { color: isToday ? '#fff' : C.plain, fontWeight: '600' }]}>{new Date(d).getDate()}</Text>
            </View>
            <View style={[styles.dot, { opacity: busy.has(dayKey(d)) ? 1 : 0 }]} />
          </Pressable>
        )
      })}
      <Pressable accessibilityLabel={t('Nächste Woche')} hitSlop={8} onPress={onNext} style={styles.arrow}>
        <Icon color={C.accent} name="chevron.right" size={16} weight="semibold" />
      </Pressable>
    </View>
  )
}

export function DayHeader({ day }: { day: number }) {
  const today = daysBetween(day, Date.now()) === 0
  return (
    <View style={styles.header}>
      <Text accessibilityRole="header" style={[styles.headerText, today && { color: C.red }]}>
        {dayTitle(day)}
        {today || daysBetween(Date.now(), day) === 1 ? <Text style={styles.headerSub}>{`  ${weekday(day)}`}</Text> : null}
      </Text>
    </View>
  )
}

export function NowLine() {
  return (
    <View accessibilityLabel={t('Jetzt')} style={styles.now}>
      <Text style={styles.nowTime}>{clock(Date.now())}</Text>
      <View style={styles.nowDot} />
      <View style={styles.nowLine} />
    </View>
  )
}

export function EmptyDay() {
  return <Text style={styles.emptyDay}>{t('Keine Termine')}</Text>
}

const REPLIES: { reply: EventReply; label: () => string; icon: 'checkmark.circle' | 'questionmark.circle' | 'xmark.circle' }[] = [
  { reply: 'accept', label: () => t('Zusagen'), icon: 'checkmark.circle' },
  { reply: 'tentative', label: () => t('Mit Vorbehalt'), icon: 'questionmark.circle' },
  { reply: 'decline', label: () => t('Absagen'), icon: 'xmark.circle' }
]

// Kann dieses Konto auf die Einladung antworten, und was hat es geantwortet?
export function replyState(entry: { account: string; event: AgendaEntry['event'] }, account: Account | undefined) {
  if (!account) return undefined
  return replySources(
    [{ accountId: entry.account, event: entry.event }],
    () => account.kind === 'microsoft',
    () => ({ address: account.label, name: account.displayName })
  )[0]?.state
}

export function EventRow({ entry, color, account }: { entry: AgendaEntry; color: string; account?: Account }) {
  const tab = useTab()
  const e = entry.event
  const now = Date.now()
  const past = isPast(e, now)
  const declined = isDeclined(e)
  const url = joinUrlOf(e)
  const state = replyState(entry, account)
  const tentative = e.myResponse === 'tentativelyAccepted' || state === 'none'
  const timeTop = e.isAllDay || (entry.continued && entry.continues) ? t('ganztägig') : entry.continued ? t('bis') : clock(e.start)
  const timeBottom = e.isAllDay || (entry.continued && entry.continues) ? '' : entry.continued ? clock(e.end) : clock(e.end)
  return (
    <Link asChild href={eventPath(entry.account, e.id, tab) as Href}>
      <Link.Trigger>
        {/* Link.Trigger reicht nur feste Stile weiter, keine Funktion: Hervorheben übernimmt iOS mit der Vorschau */}
        <Pressable style={styles.row}>
          <View style={styles.times}>
            <Text numberOfLines={1} style={[styles.timeTop, past && styles.dim]}>
              {timeTop}
            </Text>
            {!!timeBottom && <Text style={styles.timeBottom}>{timeBottom}</Text>}
          </View>
          <View style={[styles.bar, { backgroundColor: color }, tentative && !declined && styles.barTentative, tentative && !declined && { borderColor: color }]} />
          <View style={styles.texts}>
            <Text numberOfLines={2} style={[styles.title, (past || declined) && styles.dim, declined && styles.strike]}>
              {e.subject || t('(Kein Betreff)')}
            </Text>
            {(e.isCancelled || e.location) && (
              <Text numberOfLines={1} style={styles.sub}>
                {e.isCancelled ? t('Abgesagt') : e.location}
              </Text>
            )}
          </View>
          {url && !declined && !past ? <Icon color={isNow(e, now) ? C.accent : C.tertiary} name="video.fill" size={17} /> : null}
        </Pressable>
      </Link.Trigger>
      <Link.Preview />
      <Link.Menu>
        {url && !declined ? <Link.MenuAction icon="video" onPress={() => join(e)} title={t('Teilnehmen')} /> : null}
        {state ? (
          <Link.Menu icon="envelope.badge" title={t('Antworten')}>
            {REPLIES.map((r) => (
              <Link.MenuAction icon={r.icon} isOn={state === r.reply} key={r.reply} onPress={() => void respond(entry.account, e, r.reply)} title={r.label()} />
            ))}
          </Link.Menu>
        ) : null}
      </Link.Menu>
    </Link>
  )
}

export { REPLIES }

const styles = StyleSheet.create({
  strip: { alignItems: 'center', flexDirection: 'row', paddingHorizontal: 4, paddingTop: 4, paddingBottom: 8 },
  arrow: { alignItems: 'center', justifyContent: 'center', width: 28, height: 44 },
  day: { alignItems: 'center', flex: 1, gap: 3 },
  dayName: { color: C.secondary, fontSize: 11, fontWeight: '600' },
  dayCircle: { alignItems: 'center', borderRadius: 17, height: 34, justifyContent: 'center', width: 34 },
  dayNum: { color: C.label, fontSize: 19, fontVariant: ['tabular-nums'] },
  dot: { backgroundColor: C.tertiary, borderRadius: 2.5, height: 5, width: 5 },
  header: { backgroundColor: C.plain, paddingHorizontal: GUTTER, paddingTop: 14, paddingBottom: 6 },
  headerText: { color: C.label, fontSize: 17, fontWeight: '600' },
  headerSub: { color: C.secondary, fontWeight: '400' },
  row: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 56, paddingHorizontal: GUTTER, paddingVertical: 8 },
  times: { width: 58 },
  timeTop: { color: C.label, fontSize: 14, fontVariant: ['tabular-nums'] },
  timeBottom: { color: C.secondary, fontSize: 13, fontVariant: ['tabular-nums'], marginTop: 1 },
  bar: { alignSelf: 'stretch', borderRadius: 2, width: 4 },
  barTentative: { backgroundColor: 'transparent', borderStyle: 'dashed', borderWidth: 1.5 },
  texts: { flex: 1, gap: 2 },
  title: { color: C.label, fontSize: 16, fontWeight: '500' },
  sub: { color: C.secondary, fontSize: 14 },
  dim: { color: C.secondary },
  strike: { textDecorationLine: 'line-through' },
  now: { alignItems: 'center', flexDirection: 'row', height: 14, marginVertical: 2, paddingLeft: GUTTER },
  nowTime: { color: C.red, fontSize: 11, fontVariant: ['tabular-nums'], fontWeight: '600', width: 58 },
  nowDot: { backgroundColor: C.red, borderRadius: 4, height: 8, marginLeft: 8, width: 8 },
  nowLine: { backgroundColor: C.red, flex: 1, height: 1.5 },
  emptyDay: { color: C.tertiary, fontSize: 15, paddingHorizontal: GUTTER, paddingVertical: 10, paddingLeft: GUTTER + 68 }
})
