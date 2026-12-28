// Die iPhone-App. PLENUM_IOS_BUNDLE_ID und PLENUM_IOS_TEAM signieren sie mit dem eigenen Apple-Team
// (siehe README.md). Der Plenum-Server steht fest im Build, auf der Anmeldeseite lässt sich ein anderer
// eintragen.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExpoConfig } from 'expo/config'
import { type ConfigPlugin, withEntitlementsPlist } from 'expo/config-plugins'

const root = join(__dirname, '../..')

// Für die Entwicklung: dasselbe Convex-Deployment wie die Electron-App (.env.local von `npx convex dev`)
function devEnv(): Record<string, string> {
  const file = join(root, '.env.local')
  if (!existsSync(file)) return {}
  const env: Record<string, string> = {}
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
  return env
}

const dev = devEnv()
// Adresse und Site-Adresse kommen aus derselben Quelle. Bei Convex Cloud leitet die App die Site-Adresse selbst ab.
const fromEnv = Boolean(process.env.PLENUM_SERVER_URL?.trim())
const serverUrl = fromEnv ? process.env.PLENUM_SERVER_URL!.trim() : dev.VITE_CONVEX_URL || ''
const serverSiteUrl = fromEnv ? process.env.PLENUM_SERVER_SITE_URL?.trim() || '' : dev.VITE_CONVEX_SITE_URL || ''
const version: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version

const bundleIdentifier = process.env.PLENUM_IOS_BUNDLE_ID || 'io.github.timschulzrc.plenum'
const appleTeamId = process.env.PLENUM_IOS_TEAM || undefined
// Mitteilungen brauchen ein bezahltes Entwicklerkonto. Mit einem Personal Team: PLENUM_IOS_PUSH=0.
const push = process.env.PLENUM_IOS_PUSH !== '0'
// APNs-Umgebung im Entitlement. Xcode ersetzt sie beim Export für TestFlight und den App Store.
const apnsMode = process.env.PLENUM_APNS_ENV === 'production' ? 'production' : 'development'

// Expo wendet das Plugin von expo-notifications auch ungefragt an und trägt dabei das APNs-Entitlement ein.
// Ein Personal Team darf es nicht signieren, deshalb fällt es ohne Push wieder heraus.
const withoutPush: ConfigPlugin = (config) =>
  withEntitlementsPlist(config, (c) => {
    delete c.modResults['aps-environment']
    return c
  })

const config: ExpoConfig = {
  name: 'Plenum',
  slug: 'plenum',
  scheme: 'plenum',
  version,
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  platforms: ['ios'],
  ios: {
    bundleIdentifier,
    appleTeamId,
    deploymentTarget: '26.0',
    supportsTablet: false,
    icon: { light: './assets/icon.png', dark: './assets/icon-dark.png', tinted: './assets/icon-tinted.png' },
    infoPlist: {
      // Ohne die Liste läuft iOS die App auf einem deutschen iPhone auf Englisch, auch Datumsauswahl und Menüs
      CFBundleDevelopmentRegion: 'en',
      CFBundleLocalizations: ['en', 'de'],
      // Selbst gehostete Server laufen im Heimnetz oft ohne HTTPS
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      NSLocalNetworkUsageDescription: 'Plenum verbindet sich mit deinem Plenum-Server, auch im lokalen Netzwerk.',
      ITSAppUsesNonExemptEncryption: false
    }
  },
  extra: { serverUrl, serverSiteUrl, push },
  plugins: [
    'expo-router',
    'expo-sqlite',
    'expo-secure-store',
    'expo-localization',
    'expo-web-browser',
    // Mit Push trägt das Plugin die APNs-Umgebung ein. Lokale Erinnerungen gehen auch ohne.
    ...(push ? ([['expo-notifications', { mode: apnsMode }]] as [string, object][]) : []),
    [
      'expo-splash-screen',
      {
        image: './assets/splash.png',
        imageWidth: 96,
        backgroundColor: '#F2F2F7',
        dark: { image: './assets/splash-dark.png', backgroundColor: '#000000' }
      }
    ]
  ]
}

export default (): ExpoConfig => (push ? config : withoutPush(config))
