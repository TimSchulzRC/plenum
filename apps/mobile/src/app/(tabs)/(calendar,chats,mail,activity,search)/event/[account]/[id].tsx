// Ein Termin wie in Kalender auf dem iPhone: Titel, Zeit und Ort oben, darunter Teilnehmen, Kalender und
// Teilnehmer. Antworten liegen unten in der Leiste. Der Termin kommt aus einer schon geladenen Woche, nur bei
// einem Link von außen lädt die Seite den Zeitraum um heute.
import { Stack, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { StyleSheet, Text, View, type ColorValue } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'
import { t } from '@shared/i18n'
import type { AttendeeResponse, EventAttendee } from '@shared/types'
import { accountName } from '../../../../../logic/accounts'
import { isDeclined, windowAround } from '../../../../../logic/calendar'
import { daysBetween, eventTimeRange, longDate, startOfDay } from '../../../../../logic/format'
import { join, joinUrlOf, respond } from '../../../../../lib/actions'
import { useAccounts } from '../../../../../lib/accounts'
import { load, useFindCached } from '../../../../../lib/use-phone'
import { Avatar } from '../../../../../ui/avatar'
import { REPLIES, replyState } from '../../../../../ui/calendar'
import { Empty, Icon, Row, Screen, Section } from '../../../../../ui/list'
import { C, GUTTER } from '../../../../../ui/theme'

const RESPONSE_ICON: Record<AttendeeResponse, { name: SFSymbol; color: ColorValue }> = {
  accepted: { name: 'checkmark.circle.fill', color: C.green },
  tentative: { name: 'questionmark.circle.fill', color: C.orange },
  declined: { name: 'xmark.circle.fill', color: C.red },
  none: { name: 'circle.dashed', color: C.gray }
}

function responseText(r: AttendeeResponse): string {
  switch (r) {
    case 'accepted':
      return t('Zugesagt')
    case 'tentative':
      return t('Mit Vorbehalt')
    case 'declined':
      return t('Abgesagt')
    default:
      return t('Keine Antwort')
  }
}

function myResponseText(r: string | undefined): string | undefined {
  switch (r) {
    case 'accepted':
      return t('Zugesagt')
    case 'tentativelyAccepted':
      return t('Mit Vorbehalt')
    case 'declined':
      return t('Abgesagt')
    case 'organizer':
      return t('Du organisierst diesen Termin.')
    default:
      return undefined
  }
}

export default function EventScreen() {
  const params = useLocalSearchParams<{ account: string; id: string }>()
  const account = String(params.account)
  const id = String(params.id)
  const { byKey } = useAccounts()
  const acc = byKey(account)
  const event = useFindCached('calendar', (list, args) => (args.account === account ? list.find((e) => e.id === id) : undefined), [account, id])
  const calendar = useFindCached(
    'calendars',
    (list, args) => (args.account === account && event ? (list.find((c) => c.id === (event.calendarId ?? 'default')) ?? undefined) : undefined),
    [account, event?.calendarId]
  )
  const [missing, setMissing] = useState(false)

  // Link aus einer Mitteilung oder von außen: der Termin liegt noch in keiner geladenen Woche
  useEffect(() => {
    if (event) return
    const { start, end } = windowAround(startOfDay(Date.now()))
    let gone = false
    void load('calendar', { account, start, end }).finally(() => {
      if (!gone) setMissing(true)
    })
    return () => {
      gone = true
    }
  }, [account, id, !!event])

  if (!event) {
    return (
      <Screen>
        <Stack.Screen options={{ title: t('Termin') }} />
        {missing ? <Empty symbol="calendar.badge.exclamationmark" text={t('Der Termin liegt nicht im geladenen Zeitraum oder wurde gelöscht.')} title={t('Termin nicht gefunden')} /> : null}
      </Screen>
    )
  }

  const url = joinUrlOf(event)
  const state = replyState({ account, event }, acc)
  const declined = isDeclined(event)
  const multiDay = daysBetween(event.start, event.end - 1) > 0
  const dateLine = multiDay ? eventTimeRange(event.start, event.end, event.isAllDay) : longDate(event.start)
  const timeLine = event.isAllDay ? t('Ganztägig') : multiDay ? '' : eventTimeRange(event.start, event.end, false)
  const attendees = sortAttendees(event.attendees ?? [])
  const mine = myResponseText(event.myResponse)

  return (
    <>
      <Stack.Screen options={{ title: '' }} />
      {state ? (
        <Stack.Toolbar placement="bottom">
          {REPLIES.map((r, i) => [
            i > 0 ? <Stack.Toolbar.Spacer key={`s${r.reply}`} /> : null,
            <Stack.Toolbar.Button key={r.reply} onPress={() => void respond(account, event, r.reply)} selected={state === r.reply}>
              {r.label()}
            </Stack.Toolbar.Button>
          ])}
        </Stack.Toolbar>
      ) : null}
      <Screen>
        <View style={styles.head}>
          <Text selectable style={[styles.title, declined && styles.strike]}>
            {event.subject || t('(Kein Betreff)')}
          </Text>
          {event.isCancelled ? <Text style={styles.cancelled}>{t('Abgesagt')}</Text> : null}
          {event.location ? (
            <Text selectable style={styles.location}>
              {event.location}
            </Text>
          ) : null}
          <Text style={styles.when}>{dateLine}</Text>
          {timeLine ? <Text style={styles.when}>{timeLine}</Text> : null}
          {mine && !event.isCancelled ? <Text style={styles.mine}>{mine}</Text> : null}
        </View>

        {url && !event.isCancelled ? (
          <Section>
            <Row icon={<Icon color={C.accent} name="video.fill" />} onPress={() => join(event)} tint title={t('Teilnehmen')} />
          </Section>
        ) : null}

        <Section>
          <Row
            detail={calendar?.name ?? (acc ? accountName(acc) : account)}
            icon={<View style={[styles.dot, { backgroundColor: calendar?.color ?? acc?.color ?? '#8e8e93' }]} />}
            title={t('Kalender')}
          />
          {event.organizer ? <Row detail={event.organizer} title={t('Organisator')} /> : null}
          {event.isPrivate ? <Row detail={t('Ja')} title={t('Privat')} /> : null}
        </Section>

        {attendees.length ? (
          <Section title={t('Teilnehmer ({n})', { n: attendees.length })}>
            {attendees.map((a, i) => (
              <AttendeeRow attendee={a} key={`${a.email ?? a.name ?? ''}${i}`} />
            ))}
          </Section>
        ) : null}
      </Screen>
    </>
  )
}

// Zusagen zuerst, Räume zuletzt, wie in Outlook
function sortAttendees(list: EventAttendee[]): EventAttendee[] {
  const rank = (a: EventAttendee) => (a.type === 'resource' ? 9 : { accepted: 0, tentative: 1, none: 2, declined: 3 }[a.response])
  return [...list].sort((a, b) => rank(a) - rank(b) || (a.name ?? a.email ?? '').localeCompare(b.name ?? b.email ?? ''))
}

// Nur Monogramme: Bilder für jede Person einer großen Besprechung wären je ein Aufruf beim Gerät
function AttendeeRow({ attendee }: { attendee: EventAttendee }) {
  const icon = RESPONSE_ICON[attendee.response]
  const name = attendee.name || attendee.email || ''
  const sub = [attendee.type === 'optional' ? t('Optional') : attendee.type === 'resource' ? t('Raum') : '', responseText(attendee.response)].filter(Boolean).join(' · ')
  return (
    <Row
      icon={attendee.type === 'resource' ? <Icon name="building.2" /> : <Avatar name={name} size={30} />}
      right={<Icon color={icon.color} name={icon.name} size={18} />}
      subtitle={sub}
      title={name}
    />
  )
}

const styles = StyleSheet.create({
  head: { gap: 4, paddingHorizontal: GUTTER + 4, paddingTop: 12 },
  title: { color: C.label, fontSize: 26, fontWeight: '700', marginBottom: 4 },
  strike: { textDecorationLine: 'line-through', color: C.secondary },
  cancelled: { color: C.red, fontSize: 15, fontWeight: '600' },
  location: { color: C.secondary, fontSize: 16 },
  when: { color: C.label, fontSize: 16 },
  mine: { color: C.secondary, fontSize: 14, marginTop: 6 },
  dot: { borderRadius: 6, height: 12, width: 12 }
})
