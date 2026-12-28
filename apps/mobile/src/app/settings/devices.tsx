// Geräte mit Plenum, die Daten für die App laden. Die App selbst spricht nie mit Microsoft oder Apple: Ein
// Mac, PC oder Server mit Plenum beantwortet ihre Aufrufe über den Plenum-Server.
import { StyleSheet, Text, View } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'
import { t } from '@shared/i18n'
import { deviceReachable, type Device } from '../../logic/accounts'
import { ago } from '../../logic/format'
import { useDevices } from '../../lib/accounts'
import { Empty, Icon, Row, Screen, Section } from '../../ui/list'
import { C, GUTTER } from '../../ui/theme'

function deviceIcon(d: Device): SFSymbol {
  if (d.headless) return 'server.rack'
  if (d.platform === 'darwin') return 'laptopcomputer'
  return 'pc'
}

export default function DevicesScreen() {
  const { devices, now } = useDevices()
  const list = (devices ?? []).filter((d) => d.platform !== 'ios').sort((a, b) => b.seenAt - a.seenAt)
  return (
    <Screen>
      {list.length ? (
        <Section title={t('Plenum-Geräte')}>
          {list.map((d) => {
            const on = deviceReachable(d, now)
            const state = !d.answers ? t('Beantwortet keine Aufrufe') : on ? t('Erreichbar') : d.seenAt ? t('Zuletzt {time}', { time: ago(d.seenAt, now) }) : t('Nicht erreichbar')
            return (
              <Row
                icon={<Icon color={on ? C.green : C.secondary} name={deviceIcon(d)} size={24} />}
                key={d.deviceId}
                right={<View style={[styles.dot, { backgroundColor: on ? C.green : C.quaternary }]} />}
                subtitle={`${state}${d.accounts.length ? ` · ${t('{n} Konten', { n: d.accounts.length })}` : ''}`}
                title={d.name}
              />
            )
          })}
        </Section>
      ) : devices ? (
        <Empty symbol="desktopcomputer" text={t('Noch hat sich kein Gerät mit Plenum bei diesem Plenum-Konto gemeldet.')} title={t('Keine Geräte')} />
      ) : null}
      <View style={styles.help}>
        <Text style={styles.helpTitle}>{t('So kommen die Daten aufs iPhone')}</Text>
        <Text style={styles.helpText}>
          {t('Öffne Plenum auf dem Mac, PC oder Server und melde dich unter Einstellungen › Plenum Sync mit demselben Plenum-Konto an. „Dieses Gerät beantwortet Aufrufe“ muss dort an sein (Standard). Solange eins dieser Geräte läuft, lädt die App Chats, Mails und Termine. Ohne Gerät zeigt sie den letzten Stand.')}
        </Text>
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  dot: { borderRadius: 5, height: 10, width: 10 },
  help: { gap: 6, marginHorizontal: GUTTER * 2, marginTop: 24 },
  helpTitle: { color: C.label, fontSize: 15, fontWeight: '600' },
  helpText: { color: C.secondary, fontSize: 14, lineHeight: 20 }
})
