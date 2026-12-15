import { FluentProvider, type FluentProviderCustomStyleHooks, teamsDarkTheme, teamsLightTheme, webDarkTheme, webLightTheme, type Theme } from '@fluentui/react-components'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { AppSettings } from '@shared/types'
import { api, onEvent } from './api'
import { accentTones } from './lib/accent'

const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', sans-serif"

const shape: Partial<Theme> = {
  fontFamilyBase: FONT,
  borderRadiusMedium: '8px',
  borderRadiusLarge: '10px',
  borderRadiusXLarge: '12px'
}

// Menüs, Popups und Fluent-Knöpfe nutzen die Teams-Themes von Fluent unverändert,
// nur die Ecken sind runder. Die Farben in styles.css stammen aus denselben Themes.
export const lightTheme: Theme = {
  ...teamsLightTheme,
  ...shape,
  shadow16: '0 12px 32px rgba(0, 0, 0, 0.16), 0 0 0 1px rgba(0, 0, 0, 0.06)'
}

export const darkTheme: Theme = {
  ...teamsDarkTheme,
  ...shape,
  shadow16: '0 16px 40px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.06)'
}

// Neues Design (Einstellung orbisDesign): Fluent nimmt seine Farben aus denselben CSS-Variablen wie
// styles.css, die dort unter [data-design='orbis'] die Werte aus Orbis tragen. Grundlage sind die
// neutralen Web-Themes, damit kein Teams-Lila übrig bleibt. Die Akzentfarbe (--accent) setzt
// applyAccent nach der Einstellung orbisAccent.
const orbis: Partial<Theme> = {
  ...shape,
  colorNeutralForeground1: 'var(--fg)',
  colorNeutralForeground2: 'var(--fg-2)',
  colorNeutralForeground3: 'var(--fg-3)',
  colorNeutralForeground4: 'var(--fg-4)',
  colorNeutralForegroundOnBrand: 'var(--on-brand)',
  colorNeutralBackground1: 'var(--elevated)',
  colorNeutralBackground1Hover: 'var(--elevated-hover)',
  colorNeutralBackground1Pressed: 'var(--elevated-pressed)',
  colorNeutralBackground1Selected: 'var(--elevated-pressed)',
  colorSubtleBackgroundHover: 'var(--hover)',
  colorSubtleBackgroundPressed: 'var(--selected-strong)',
  colorSubtleBackgroundSelected: 'var(--selected)',
  colorNeutralStroke1: 'var(--border-strong)',
  colorNeutralStroke2: 'var(--border)',
  colorStrokeFocus2: 'var(--brand-fg)',
  // Alles, was im Teams-Look lila ist, trägt den Akzent: Knöpfe, Häkchen, Schalter, Auswahl, Links, Fokus
  colorBrandBackground: 'var(--brand)',
  colorBrandBackgroundHover: 'var(--brand-hover)',
  colorBrandBackgroundPressed: 'var(--brand-pressed)',
  colorBrandBackgroundSelected: 'var(--brand-hover)',
  colorCompoundBrandBackground: 'var(--accent)',
  colorCompoundBrandBackgroundHover: 'var(--accent-hover)',
  colorCompoundBrandBackgroundPressed: 'var(--accent-hover)',
  // Radioknopf: Punkt und Ring ohne Füllung dahinter, deshalb im Ton für Symbole (3:1)
  colorCompoundBrandForeground1: 'var(--accent-mark)',
  colorCompoundBrandForeground1Hover: 'var(--accent-mark)',
  colorCompoundBrandForeground1Pressed: 'var(--accent-mark)',
  colorCompoundBrandStroke: 'var(--accent-mark)',
  colorCompoundBrandStrokeHover: 'var(--accent-mark)',
  colorCompoundBrandStrokePressed: 'var(--accent-mark)',
  // Häkchen und Schalterknopf auf dem Akzent
  colorNeutralForegroundInverted: 'var(--on-accent)',
  colorNeutralForegroundInvertedHover: 'var(--on-accent)',
  colorNeutralForegroundInvertedPressed: 'var(--on-accent)',
  colorNeutralForegroundInvertedSelected: 'var(--on-accent)',
  colorBrandStroke1: 'var(--brand-fg)',
  colorBrandStroke2: 'var(--brand-soft)',
  colorBrandForeground1: 'var(--brand-fg)',
  colorBrandForeground2: 'var(--brand-fg)',
  colorBrandForegroundLink: 'var(--brand-fg)',
  colorBrandForegroundLinkHover: 'var(--brand-fg)',
  colorBrandForegroundLinkPressed: 'var(--brand-fg)',
  colorBrandForegroundLinkSelected: 'var(--brand-fg)',
  shadow16: 'var(--shadow-lg)'
}

export const orbisLightTheme: Theme = { ...webLightTheme, ...orbis }
export const orbisDarkTheme: Theme = { ...webDarkTheme, ...orbis }

function systemDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

type Look = Pick<AppSettings, 'theme' | 'orbisDesign' | 'orbisAccent'>

const ACCENT_VARS = ['--accent', '--on-accent', '--accent-text', '--accent-mark']

// Setzt die Akzentfarbe des neuen Designs als CSS-Variablen auf <html>, ohne Wert entfernt es sie.
function applyAccent(value: string | undefined | null, dark: boolean): void {
  const style = document.documentElement.style
  if (value === null) return ACCENT_VARS.forEach((v) => style.removeProperty(v))
  const { fill, on, text, mark } = accentTones(value, dark)
  style.setProperty('--accent', fill)
  style.setProperty('--on-accent', on)
  style.setProperty('--accent-text', text)
  style.setProperty('--accent-mark', mark)
}

function useLook(): Look & { sys: boolean } {
  const [look, setLook] = useState<Look>({ theme: 'system' })
  const [sys, setSys] = useState(systemDark())
  useEffect(() => {
    const pick = (s: AppSettings) => setLook({ theme: s.theme, orbisDesign: !!s.orbisDesign, orbisAccent: s.orbisAccent })
    void api.getSettings().then(pick)
    const off = onEvent('settings', pick)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const h = () => setSys(mq.matches)
    mq.addEventListener('change', h)
    return () => {
      off()
      mq.removeEventListener('change', h)
    }
  }, [])
  return { ...look, sys }
}

export function useDarkMode(force?: 'dark' | 'light'): boolean {
  const { theme, sys } = useLook()
  if (force) return force === 'dark'
  return theme === 'dark' || (theme === 'system' && sys)
}

// Gilt das neue Design in diesem Fenster? Anruf- und Pop-out-Fenster bleiben beim alten.
const OrbisContext = createContext(false)

export function useOrbisDesign(): boolean {
  return useContext(OrbisContext)
}

// Neues Design: Felder und Knöpfe von Fluent bekommen Klassen nach Art und Größe, damit controls.css sie
// wie Steuerelemente unter macOS zeichnen kann. Fluent selbst setzt nur fui-Button usw., Art und Größe
// stecken in Griffel-Klassen ohne lesbaren Namen.
type Styled = { root: { className?: string }; appearance?: string; size?: string; iconOnly?: boolean }
const mark =
  (kind: string) =>
  (state: unknown): void => {
    const s = state as Styled
    const parts = [`o-${kind}`, s.appearance && `o-${s.appearance}`, s.size && `o-${s.size}`, s.iconOnly && 'o-icon']
    s.root.className = [s.root.className, ...parts].filter(Boolean).join(' ')
  }
const orbisHooks: FluentProviderCustomStyleHooks = {
  useButtonStyles_unstable: mark('btn'),
  useToggleButtonStyles_unstable: mark('btn'),
  useMenuButtonStyles_unstable: mark('btn'),
  useInputStyles_unstable: mark('field'),
  useTextareaStyles_unstable: mark('field'),
  useDropdownStyles_unstable: mark('pop')
}

export function ThemeRoot({ children, force }: { children: ReactNode; force?: 'dark' | 'light' }): JSX.Element {
  const look = useLook()
  const { theme, sys } = look
  // Anruf- und Pop-out-Fenster haben eigene Farben und bleiben, wie sie sind
  const orbisDesign = !!look.orbisDesign && !force
  const dark = force ? force === 'dark' : theme === 'dark' || (theme === 'system' && sys)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    if (orbisDesign) document.documentElement.dataset.design = 'orbis'
    else delete document.documentElement.dataset.design
  }, [orbisDesign])
  useEffect(() => applyAccent(orbisDesign ? look.orbisAccent : null, dark), [orbisDesign, look.orbisAccent, dark])
  const fluent = orbisDesign ? (dark ? orbisDarkTheme : orbisLightTheme) : dark ? darkTheme : lightTheme
  return (
    // Layout-Stile über style statt className: Fluent kopiert die Klasse auf Portal-Container (Menüs, Tooltips).
    <FluentProvider theme={fluent} customStyleHooks_unstable={orbisDesign ? orbisHooks : undefined} style={{ height: '100%', background: 'transparent', fontFamily: 'var(--font)' }}>
      <OrbisContext.Provider value={orbisDesign}>{children}</OrbisContext.Provider>
    </FluentProvider>
  )
}
