import { createRoot } from 'react-dom/client'
import { lazy, Suspense } from 'react'
import { routeInfo } from './api'
import { installErrorReporting, reactErrorHandlers } from './analytics'
import { ThemeRoot } from './theme'
import { initLocale, useLocale, useTimeFormat } from './i18n'
import './styles.css'
import './controls.css'

const MainApp = lazy(() => import('./MainApp'))
const CallApp = lazy(() => import('./call/CallApp'))
const PopoutApp = lazy(() => import('./call/PopoutApp'))
const IncomingApp = lazy(() => import('./call/IncomingApp'))

function Root(): JSX.Element {
  // Nach einem Wechsel der Sprache oder des Zeitformats baut sich die Oberfläche neu auf. Der Zustand im Store bleibt.
  const locale = useLocale()
  const timeFormat = useTimeFormat()
  return <Screen key={`${locale}|${timeFormat}`} />
}

function Screen(): JSX.Element {
  const { path } = routeInfo()
  document.body.dataset.route = path.replace('/', '')
  if (path === '/call') return <ThemeRoot force="dark"><CallApp /></ThemeRoot>
  if (path === '/popout') return <ThemeRoot force="dark"><PopoutApp /></ThemeRoot>
  if (path === '/incoming') return <ThemeRoot force="dark"><IncomingApp /></ThemeRoot>
  return <ThemeRoot><MainApp /></ThemeRoot>
}

// Eine Datei, die neben einem Eingabefeld abgelegt wird, würde sonst das Fenster zu file:// navigieren
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
  })
}

// Linux und Windows: Fensterrahmen vom System, ohne Ampel links und ohne Vibrancy (styles.css, call.css)
document.documentElement.dataset.platform = window.teams.platform

installErrorReporting()

// Medienfenster eines Anrufs: unsichtbar, ohne Oberfläche
if (routeInfo().path === '/media') {
  void import('./media/host').then((m) => m.startMediaHost())
} else {
  void initLocale()
    .catch(() => undefined)
    .then(() =>
      createRoot(document.getElementById('root')!, reactErrorHandlers).render(
        <Suspense fallback={null}>
          <Root />
        </Suspense>
      )
    )
}
