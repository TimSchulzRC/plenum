// Wischen in Listen wie in Mail auf dem iPhone: kurz wischen zeigt die Knöpfe, weit wischen führt den
// äußeren Knopf sofort aus. Beim Überschreiten der Schwelle tippt das iPhone spürbar.
import * as Haptics from 'expo-haptics'
import { useRef, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type ColorValue } from 'react-native'
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable'
import Animated, { useAnimatedReaction, useAnimatedStyle, type SharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import type { SFSymbol } from 'sf-symbols-typescript'
import { Icon } from './list'
import { C } from './theme'

export interface SwipeAction {
  label: string
  icon: SFSymbol
  color: ColorValue
  onPress: () => void
}

const BUTTON = 76
// Anteil der Breite, ab dem Loslassen den äußeren Knopf auslöst
const FULL = 0.55

function Actions({ actions, side, translation, close, width, onArm }: { actions: SwipeAction[]; side: 'left' | 'right'; translation: SharedValue<number>; close: () => void; width: number; onArm: (armed: boolean) => void }) {
  const min = actions.length * BUTTON
  const full = width * FULL
  useAnimatedReaction(
    () => Math.abs(translation.value) > full,
    (now, before) => {
      if (before !== null && now !== before) scheduleOnRN(onArm, now)
    }
  )
  // Der äußere Knopf wächst mit, beim weiten Wischen füllt er die ganze Fläche
  const box = useAnimatedStyle(() => ({ width: Math.max(min, Math.abs(translation.value)) }))
  const outer = useAnimatedStyle(() => ({ flexGrow: Math.abs(translation.value) > full ? 100 : 1 }))
  const ordered = side === 'left' ? actions : [...actions].reverse()
  return (
    // VoiceOver bekommt die Knöpfe als Aktionen der Zeile (siehe SwipeRow), die verdeckten hier nicht
    <Animated.View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.actions, side === 'right' && styles.right, box]}>
      {ordered.map((a, i) => {
        const isOuter = side === 'left' ? i === 0 : i === ordered.length - 1
        return (
          <Animated.View key={a.label} style={[styles.slot, isOuter && outer, { backgroundColor: a.color }]}>
            <Pressable
              accessibilityLabel={a.label}
              onPress={() => {
                close()
                a.onPress()
              }}
              style={[styles.button, side === 'left' ? styles.alignEnd : styles.alignStart, isOuter && (side === 'left' ? styles.alignOuterLeft : styles.alignOuterRight)]}
            >
              <View style={styles.content}>
                <Icon color="#fff" name={a.icon} size={22} />
                <Text numberOfLines={1} style={styles.label}>
                  {a.label}
                </Text>
              </View>
            </Pressable>
          </Animated.View>
        )
      })}
    </Animated.View>
  )
}

export function SwipeRow({ leading = [], trailing = [], children }: { leading?: SwipeAction[]; trailing?: SwipeAction[]; children: ReactNode }) {
  const ref = useRef<SwipeableMethods>(null)
  // Weit genug gewischt: beim Loslassen auslösen. Der Wert kommt vom UI-Thread, vor dem Zurückfedern.
  const armed = useRef(false)
  const { width } = useWindowDimensions()
  const close = () => ref.current?.close()
  const all = [...leading, ...trailing]
  const onArm = (on: boolean) => {
    armed.current = on
    if (on) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
  }
  return (
    <ReanimatedSwipeable
      // Die Knöpfe liegen hinter der Zeile, deckend nur mit eigenem Hintergrund
      childrenContainerStyle={styles.front}
      friction={1.4}
      leftThreshold={BUTTON * 0.6}
      onSwipeableWillOpen={(direction) => {
        if (!armed.current) return
        armed.current = false
        // Nach links gewischt (Knöpfe rechts) heißt in gesture-handler LEFT
        const action = direction === 'right' ? leading[0] : trailing[0]
        close()
        action?.onPress()
      }}
      overshootLeft={leading.length > 0}
      overshootRight={trailing.length > 0}
      ref={ref}
      renderLeftActions={
        leading.length
          ? (_p, translation) => <Actions actions={leading} close={close} onArm={onArm} side="left" translation={translation} width={width} />
          : undefined
      }
      renderRightActions={
        trailing.length
          ? (_p, translation) => <Actions actions={trailing} close={close} onArm={onArm} side="right" translation={translation} width={width} />
          : undefined
      }
      rightThreshold={BUTTON * 0.6}
    >
      {/* Eine Zeile für VoiceOver, mit den Wisch-Knöpfen als Aktionen (Wischen nach oben oder unten) */}
      <View
        accessibilityActions={all.map((a) => ({ name: a.label, label: a.label }))}
        accessible
        onAccessibilityAction={(e) => all.find((a) => a.label === e.nativeEvent.actionName)?.onPress()}
      >
        {children}
      </View>
    </ReanimatedSwipeable>
  )
}

const styles = StyleSheet.create({
  front: { backgroundColor: C.plain },
  actions: { flexDirection: 'row', height: '100%' },
  right: { justifyContent: 'flex-end' },
  slot: { flexBasis: BUTTON, flexGrow: 1, overflow: 'hidden' },
  button: { flex: 1, justifyContent: 'center' },
  alignEnd: { alignItems: 'center' },
  alignStart: { alignItems: 'center' },
  alignOuterLeft: { alignItems: 'flex-end' },
  alignOuterRight: { alignItems: 'flex-start' },
  content: { alignItems: 'center', gap: 3, width: BUTTON },
  label: { color: '#fff', fontSize: 13, fontWeight: '500' }
})
