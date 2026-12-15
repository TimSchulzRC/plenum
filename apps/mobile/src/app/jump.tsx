// Datum wählen als Blatt: der Monatskalender von iOS, ein Tipp springt in der Terminliste dorthin.
import { DatePicker, Host } from '@expo/ui/swift-ui'
import { datePickerStyle, tint } from '@expo/ui/swift-ui/modifiers'
import { router, Stack } from 'expo-router'
import { StyleSheet, useColorScheme, View } from 'react-native'
import { t } from '@shared/i18n'
import { startOfDay } from '../logic/format'
import { setAnchor, useAnchor } from '../lib/calendar-data'
import { ACCENT_HEX, C } from '../ui/theme'

export default function JumpScreen() {
  const anchor = useAnchor()
  const dark = useColorScheme() === 'dark'
  const pick = (day: number) => {
    setAnchor(startOfDay(day))
    router.back()
  }
  return (
    <View style={styles.sheet}>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button onPress={() => pick(Date.now())}>{t('Heute')}</Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button accessibilityLabel={t('Schließen')} icon="xmark" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Host matchContents={{ vertical: true }} style={styles.host}>
        <DatePicker
          displayedComponents={['date']}
          modifiers={[datePickerStyle('graphical'), tint(dark ? ACCENT_HEX.dark : ACCENT_HEX.light)]}
          onDateChange={(d) => pick(d.getTime())}
          selection={new Date(anchor)}
        />
      </Host>
    </View>
  )
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: C.plain, paddingTop: 64, paddingHorizontal: 12 },
  host: { width: '100%' }
})
