// Gruppierte Listen wie in den Apps von iOS: Abschnitte als abgerundete Karten, Zeilen mit Symbol, Titel,
// Details rechts und Trennlinien, die beim Text beginnen. Leere Zustände zeigt SwiftUI selbst
// (ContentUnavailableView).
import { Button as SwiftButton, ContentUnavailableView, Host } from '@expo/ui/swift-ui'
import { SymbolView } from 'expo-symbols'
import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, type ColorValue, type ScrollViewProps, type ViewStyle } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'
import { C, GUTTER, RADIUS } from './theme'

// Eine Seite unter der nativen Kopfzeile: große Titel klappen mit ihr ein
export function Screen({ children, onRefresh, refreshing = false, ...rest }: ScrollViewProps & { onRefresh?: () => void; refreshing?: boolean }) {
  return (
    <ScrollView
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl onRefresh={onRefresh} refreshing={refreshing} /> : undefined}
      style={styles.screen}
      {...rest}
    >
      {children}
    </ScrollView>
  )
}

export function Section({ title, footer, children, style }: { title?: ReactNode; footer?: ReactNode; children: ReactNode; style?: ViewStyle }) {
  const rows = Children.toArray(children).filter(Boolean)
  if (!rows.length) return null
  return (
    <View style={[styles.section, style]}>
      {title !== undefined && (typeof title === 'string' ? <Text style={styles.header}>{title}</Text> : title)}
      <View style={styles.card}>
        {rows.map((row, i) => (
          <Fragment key={isValidElement(row) && row.key != null ? row.key : i}>
            {i > 0 && <View style={[styles.separator, !hasIcon(rows[i - 1]) && styles.plainSeparator]} />}
            {row}
          </Fragment>
        ))}
      </View>
      {footer !== undefined && (typeof footer === 'string' ? <Text style={styles.footer}>{footer}</Text> : footer)}
    </View>
  )
}

// Wie in iOS beginnt die Trennlinie beim Text: hinter dem Symbol, ohne Symbol am Rand
function hasIcon(row: ReactNode): boolean {
  return !(isValidElement<{ icon?: ReactNode }>(row) && row.type === Row && row.props.icon === undefined)
}

export function Icon({ name, color = C.secondary, size = 22, weight }: { name: SFSymbol; color?: ColorValue; size?: number; weight?: 'regular' | 'medium' | 'semibold' | 'bold' }) {
  return <SymbolView name={name} resizeMode="scaleAspectFit" size={size} style={{ width: size, height: size }} tintColor={color} type="hierarchical" weight={weight} />
}

// Farbiges Quadrat mit weißem Symbol wie in den Einstellungen von iOS
export function Badge({ name, color }: { name: SFSymbol; color: ColorValue }) {
  return (
    <View style={[styles.badge, { backgroundColor: color }]}>
      <SymbolView name={name} resizeMode="scaleAspectFit" size={17} style={{ width: 17, height: 17 }} tintColor="#fff" type="monochrome" />
    </View>
  )
}

export function Row({
  icon,
  title,
  subtitle,
  detail,
  right,
  chevron,
  onPress,
  destructive,
  tint,
  titleLines = 1,
  subtitleLines = 2,
  accessibilityLabel
}: {
  icon?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  detail?: ReactNode
  right?: ReactNode
  chevron?: boolean
  onPress?: () => void
  destructive?: boolean
  // Titel in Akzentfarbe, für Zeilen, die etwas tun („Abmelden“, „Person hinzufügen“)
  tint?: boolean
  titleLines?: number
  subtitleLines?: number
  accessibilityLabel?: string
}) {
  const body = (
    <View style={styles.row}>
      {icon !== undefined && <View style={styles.icon}>{icon}</View>}
      <View style={styles.texts}>
        <Text numberOfLines={titleLines} style={[styles.title, tint && { color: C.accent }, destructive && { color: C.red }]}>
          {title}
        </Text>
        {subtitle !== undefined && subtitle !== '' && (
          <Text numberOfLines={subtitleLines} style={styles.subtitle}>
            {subtitle}
          </Text>
        )}
      </View>
      {detail !== undefined && detail !== '' && (
        <Text numberOfLines={1} style={styles.detail}>
          {detail}
        </Text>
      )}
      {right}
      {chevron && <Icon color={C.tertiary} name="chevron.right" size={13} weight="semibold" />}
    </View>
  )
  if (!onPress) return body
  return (
    <Pressable accessibilityLabel={accessibilityLabel} accessibilityRole="button" onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>
      {body}
    </Pressable>
  )
}

// Leerer Zustand in der Mitte der Seite, gezeichnet von SwiftUI wie in den Apps von Apple
export function Empty({ symbol, title, text, action }: { symbol: SFSymbol; title: string; text?: string; action?: { label: string; onPress: () => void } }) {
  return (
    <View style={styles.empty}>
      <Host matchContents={{ vertical: true }} style={styles.emptyHost}>
        <ContentUnavailableView
          actions={action ? <SwiftButton label={action.label} onPress={action.onPress} /> : undefined}
          description={text}
          systemImage={symbol}
          title={title}
        />
      </Host>
    </View>
  )
}

export const listStyles = StyleSheet.create({
  pressed: { backgroundColor: C.pressed }
})

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.grouped },
  content: { paddingBottom: 48 },
  section: { marginTop: 22, marginHorizontal: GUTTER },
  header: { color: C.secondary, fontSize: 13, marginBottom: 7, marginHorizontal: GUTTER, textTransform: 'uppercase' },
  footer: { color: C.secondary, fontSize: 13, lineHeight: 18, marginHorizontal: GUTTER, marginTop: 7 },
  card: { backgroundColor: C.card, borderCurve: 'continuous', borderRadius: RADIUS, overflow: 'hidden' },
  separator: { backgroundColor: C.separator, height: StyleSheet.hairlineWidth, marginLeft: 58 },
  plainSeparator: { marginLeft: GUTTER },
  row: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 52, paddingHorizontal: GUTTER, paddingVertical: 10 },
  pressed: { backgroundColor: C.pressed },
  icon: { alignItems: 'center', justifyContent: 'center', width: 30 },
  texts: { flex: 1, gap: 2 },
  title: { color: C.label, fontSize: 17 },
  subtitle: { color: C.secondary, fontSize: 14 },
  detail: { color: C.secondary, fontSize: 17, maxWidth: '50%' },
  badge: { alignItems: 'center', borderCurve: 'continuous', borderRadius: 7, height: 29, justifyContent: 'center', width: 29 },
  empty: { alignItems: 'center', flexGrow: 1, justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 60 },
  emptyHost: { width: '100%' }
})
