import { FluentProvider, createDarkTheme, createLightTheme, type BrandVariants, type Theme } from '@fluentui/react-components'
import { useEffect, useState, type ReactNode } from 'react'
import type { AppSettings } from '@shared/types'
import { api, onEvent } from './api'

// Fluent-Bausteine (Menüs, Popups, Knöpfe, Felder) nehmen ihre Farben aus denselben CSS-Variablen wie
// styles.css. Die Markenfarbe ist die Akzentfarbe des Systems (--brand), abgestuft per color-mix:
// 80 ist der Ton selbst, darunter dunkler, darüber heller.
const brand = Object.fromEntries(
  Array.from({ length: 16 }, (_, i) => {
    const step = (i + 1) * 10
    if (step === 80) return [step, 'var(--brand)']
    const mix = step < 80 ? `#000 ${Math.round(((80 - step) / 80) * 100)}%` : `#fff ${Math.round(((step - 80) / 84) * 100)}%`
    return [step, `color-mix(in srgb, var(--brand), ${mix})`]
  })
) as unknown as BrandVariants

const shared: Partial<Theme> = {
  fontFamilyBase: 'var(--font)',
  // Schriftgröße der Bedienelemente wie in macOS
  fontSizeBase300: '13px',
  lineHeightBase300: '18px',
  borderRadiusMedium: '8px',
  borderRadiusLarge: '10px',
  borderRadiusXLarge: '14px',
  colorNeutralForeground1: 'var(--fg)',
  colorNeutralForeground2: 'var(--fg-2)',
  colorNeutralForeground3: 'var(--fg-3)',
  colorNeutralForeground4: 'var(--fg-4)',
  colorNeutralBackground1: 'var(--elevated)',
  colorNeutralStroke1: 'var(--border-strong)',
  colorNeutralStroke2: 'var(--border)',
  // Gefüllte Knöpfe mit weißer Schrift etwas dunkler (--brand-fill), Häkchen und Auswahl im Akzent selbst
  colorBrandBackground: 'var(--brand-fill)',
  colorBrandBackgroundHover: 'var(--brand-hover)',
  colorBrandBackgroundPressed: 'var(--brand-pressed)',
  colorCompoundBrandBackground: 'var(--brand)',
  colorCompoundBrandBackgroundHover: 'var(--brand-hover)',
  colorCompoundBrandBackgroundPressed: 'var(--brand-pressed)',
  colorCompoundBrandStroke: 'var(--brand)',
  colorBrandStroke1: 'var(--brand)',
  colorBrandForeground1: 'var(--brand-fg)',
  shadow16: 'var(--shadow-lg)'
}

export const lightTheme: Theme = { ...createLightTheme(brand), ...shared }
export const darkTheme: Theme = { ...createDarkTheme(brand), ...shared }

function systemDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function useDarkMode(force?: 'dark' | 'light'): boolean {
  const [pref, setPref] = useState<AppSettings['theme']>('system')
  const [sys, setSys] = useState(systemDark())
  useEffect(() => {
    void api.getSettings().then((s) => setPref(s.theme))
    const off = onEvent('settings', (s) => setPref(s.theme))
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const h = () => setSys(mq.matches)
    mq.addEventListener('change', h)
    return () => {
      off()
      mq.removeEventListener('change', h)
    }
  }, [])
  if (force) return force === 'dark'
  return pref === 'dark' || (pref === 'system' && sys)
}

export function ThemeRoot({ children, force }: { children: ReactNode; force?: 'dark' | 'light' }): JSX.Element {
  const dark = useDarkMode(force)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  return (
    // Layout-Stile über style statt className: Fluent kopiert die Klasse auf Portal-Container (Menüs, Tooltips).
    <FluentProvider theme={dark ? darkTheme : lightTheme} style={{ height: '100%', background: 'transparent', fontFamily: 'var(--font)' }}>
      {children}
    </FluentProvider>
  )
}
