// Blöcke aus logic/rich-text.ts als native Textansichten: Absätze, Listen, Zitate mit Balken, Code, Bilder.
// Links öffnen in Safari im Blatt, Erwähnungen sind fett.
import { Image } from 'expo-image'
import * as WebBrowser from 'expo-web-browser'
import { memo } from 'react'
import { ActivityIndicator, StyleSheet, Text, View, type ColorValue } from 'react-native'
import type { Block, Inline } from '../logic/rich-text'
import { useMessageImage } from '../lib/avatars'
import { Icon } from './list'
import { C } from './theme'

function openLink(href: string) {
  void WebBrowser.openBrowserAsync(href, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() => undefined)
}

function Run({ run, color, link }: { run: Inline; color: ColorValue; link: ColorValue }) {
  const style = [
    run.b || run.mention !== undefined ? styles.bold : null,
    run.i ? styles.italic : null,
    run.u || run.href ? styles.underline : null,
    run.s ? styles.strike : null,
    run.code ? styles.code : null,
    run.href ? { color: link } : run.mention !== undefined ? { color } : null
  ]
  return (
    <Text onPress={run.href ? () => openLink(run.href ?? '') : undefined} style={style}>
      {run.text}
    </Text>
  )
}

export const RichText = memo(function RichText({ blocks, account, color, linkColor, fontSize = 17, maxImageWidth = 240 }: { blocks: Block[]; account: string; color: ColorValue; linkColor: ColorValue; fontSize?: number; maxImageWidth?: number }) {
  return (
    <View style={styles.wrap}>
      {blocks.map((b, i) => {
        const quoted = b.quote > 0
        const body =
          b.kind === 'image' ? (
            <MessageImage account={account} height={b.height} maxWidth={maxImageWidth} src={b.src} width={b.width} />
          ) : (
            <View style={[styles.line, b.depth > 1 && { paddingLeft: (b.depth - 1) * 14 }]}>
              {b.bullet ? <Text style={[styles.bullet, { color, fontSize, lineHeight: fontSize * 1.3 }]}>{b.bullet}</Text> : null}
              <Text selectable style={[{ color, fontSize, lineHeight: fontSize * 1.3, flexShrink: 1 }, b.style === 'h' && styles.bold, b.style === 'pre' && styles.code]}>
                {b.runs.map((r, j) => (
                  <Run color={color} key={j} link={linkColor} run={r} />
                ))}
              </Text>
            </View>
          )
        return quoted ? (
          <View key={i} style={[styles.quote, { borderColor: color }]}>
            {body}
          </View>
        ) : (
          <View key={i}>{body}</View>
        )
      })}
    </View>
  )
})

function MessageImage({ account, src, width, height, maxWidth }: { account: string; src: string; width?: number; height?: number; maxWidth: number }) {
  const { uri, failed } = useMessageImage(account, src)
  const ratio = width && height ? height / width : 0.75
  const w = Math.min(maxWidth, width ?? maxWidth)
  const box = { width: w, height: Math.min(w * ratio, 360) }
  if (uri) return <Image cachePolicy="memory-disk" contentFit="cover" source={{ uri }} style={[styles.image, box]} transition={150} />
  return <View style={[styles.image, styles.placeholder, box]}>{failed ? <Icon color={C.tertiary} name="photo" size={28} /> : <ActivityIndicator />}</View>
}

const styles = StyleSheet.create({
  wrap: { gap: 4 },
  line: { flexDirection: 'row', gap: 6 },
  bullet: { minWidth: 12 },
  bold: { fontWeight: '600' },
  italic: { fontStyle: 'italic' },
  underline: { textDecorationLine: 'underline' },
  strike: { textDecorationLine: 'line-through' },
  code: { fontFamily: 'Menlo', fontSize: 15 },
  quote: { borderLeftWidth: 3, opacity: 0.75, paddingLeft: 8 },
  image: { borderCurve: 'continuous', borderRadius: 12, marginVertical: 2 },
  placeholder: { alignItems: 'center', backgroundColor: C.fill, justifyContent: 'center' }
})
