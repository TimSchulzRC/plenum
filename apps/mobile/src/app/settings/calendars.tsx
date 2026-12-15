// Kalender: welche Kalender jedes Kontos die Liste zeigt und wann die Erinnerungen kommen
import { MenuView } from '@react-native-menu/menu'
import { StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
import type { CalendarInfo } from '@shared/types'
import { accountName, type Account } from '../../logic/accounts'
import { useCalendarData, useCalendars, useCalendarSelection } from '../../lib/calendar-data'
import { startOfDay } from '../../logic/format'
import { LEAD_OPTIONS, resetReminders, useReminderLead } from '../../lib/reminders'
import { Icon, Row, Screen, Section } from '../../ui/list'
import { C } from '../../ui/theme'

function leadLabel(v: number | null): string {
  if (v === null) return t('Keine')
  if (v === 0) return t('Zu Beginn')
  return t('{n} Min. vorher', { n: v })
}

// Ohne Auswahl: bei Microsoft der Hauptkalender, bei iCloud alle
function shown(a: Account, list: CalendarInfo[], selection: string[] | undefined): Set<string> {
  if (selection?.length) return new Set(selection)
  if (a.kind === 'icloud') return new Set(list.map((c) => c.id))
  return new Set(list.filter((c) => c.isDefault || c.id === 'default').map((c) => c.id))
}

export default function CalendarSettingsScreen() {
  // Der Zeitraum um heute, aus dem auch die Erinnerungen kommen
  const data = useCalendarData(startOfDay(Date.now()))
  const [selection, setSelection] = useCalendarSelection()
  const [lead, setLead] = useReminderLead()
  const calendars = useCalendars(data.accounts, (key) => !!data.accounts.find((a) => a.key === key)?.reachable)

  const toggle = (a: Account, list: CalendarInfo[], id: string) => {
    const now = shown(a, list, selection[a.key])
    if (now.has(id)) now.delete(id)
    else now.add(id)
    // Mindestens einer bleibt
    if (!now.size) return
    setSelection({ ...selection, [a.key]: [...now] })
  }

  return (
    <Screen>
      <Section footer={t('Als Mitteilung auf diesem iPhone, auch ohne Netz. Ganztägige und abgelehnte Termine bekommen keine.')} title={t('Erinnerungen')}>
        <MenuView
          actions={LEAD_OPTIONS.map((v) => ({ id: String(v), title: leadLabel(v), state: v === lead ? 'on' : 'off' }))}
          onPressAction={({ nativeEvent }) => {
            const v = nativeEvent.event === 'null' ? null : Number(nativeEvent.event)
            setLead(v)
            void resetReminders(data.events)
          }}
        >
          <Row
            right={
              <View style={styles.menu}>
                <Text style={styles.menuText}>{leadLabel(lead)}</Text>
                <Icon color={C.tertiary} name="chevron.up.chevron.down" size={13} />
              </View>
            }
            title={t('Vorlaufzeit')}
          />
        </MenuView>
      </Section>

      {data.accounts.map((a) => {
        const list = calendars.find((c) => c.account === a.key)?.data ?? []
        const on = shown(a, list, selection[a.key])
        return (
          <Section footer={!list.length ? t('Die Kalender lädt ein erreichbares Gerät.') : undefined} key={a.key} title={accountName(a)}>
            {list.map((c) => (
              <Row
                icon={<View style={[styles.dot, { backgroundColor: c.color ?? a.color }]} />}
                key={c.id}
                onPress={() => toggle(a, list, c.id)}
                right={on.has(c.id) ? <Icon color={C.accent} name="checkmark" size={17} weight="semibold" /> : undefined}
                subtitle={c.owner}
                title={c.name}
              />
            ))}
          </Section>
        )
      })}
    </Screen>
  )
}

const styles = StyleSheet.create({
  dot: { borderRadius: 7, height: 14, width: 14 },
  menu: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  menuText: { color: C.secondary, fontSize: 17 }
})
