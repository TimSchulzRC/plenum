// Profilbild oder Monogramm wie in Kontakte und Nachrichten
import { Image } from 'expo-image'
import { DynamicColorIOS, StyleSheet, Text, View } from 'react-native'
import { initials } from '../logic/format'
import { useAvatar } from '../lib/avatars'
import { Icon } from './list'

const MONO = DynamicColorIOS({ light: '#a2a8b4', dark: '#5f636d' })

export function Avatar({ account, mri, name, size = 44, group }: { account?: string; mri?: string; name: string; size?: number; group?: boolean }) {
  const uri = useAvatar(account, mri, !group)
  const box = { width: size, height: size, borderRadius: size / 2 }
  if (uri) return <Image cachePolicy="memory" contentFit="cover" source={{ uri }} style={[box, styles.image]} transition={120} />
  return (
    <View style={[box, styles.mono]}>
      {group ? (
        <Icon color="#fff" name="person.2.fill" size={size * 0.48} />
      ) : (
        <Text allowFontScaling={false} style={[styles.letters, { fontSize: size * 0.4 }]}>
          {initials(name)}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  image: { backgroundColor: MONO },
  mono: { alignItems: 'center', backgroundColor: MONO, justifyContent: 'center' },
  letters: { color: '#fff', fontWeight: '600' }
})
