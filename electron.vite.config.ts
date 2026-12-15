import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { build, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Nutzungsdaten (PostHog): Projektschlüssel und Host kommen beim Bauen aus der Umgebung,
// im Release-Workflow aus den Repository-Variablen. Ohne Schlüssel sendet die App nichts.
const posthog = {
  __POSTHOG_KEY__: JSON.stringify(process.env.POSTHOG_KEY?.trim() ?? ''),
  __POSTHOG_HOST__: JSON.stringify(process.env.POSTHOG_HOST?.trim() ?? '')
}

// Plenum-Server (Convex) für das optionale Plenum-Konto: Adresse beim Bauen aus PLENUM_SERVER_URL, im
// Release-Workflow aus der Repository-Variablen. Lokal ohne Variable das Dev-Deployment, das
// `npx convex dev` in .env.local einträgt. Ohne Adresse gibt es kein Plenum-Konto in der App.
// PLENUM_SERVER_SITE_URL nur für selbst gehostete Server, bei Convex Cloud folgt sie aus der Adresse.
function devConvexUrl(): string {
  try {
    return readFileSync('.env.local', 'utf8').match(/^VITE_CONVEX_URL=(.+)$/m)?.[1].trim() ?? ''
  } catch {
    return ''
  }
}
const server = {
  __PLENUM_SERVER_URL__: JSON.stringify(process.env.PLENUM_SERVER_URL?.trim() || devConvexUrl()),
  __PLENUM_SERVER_SITE_URL__: JSON.stringify(process.env.PLENUM_SERVER_SITE_URL?.trim() ?? '')
}

// Befehl „plenum“ für den Servermodus (src/main/cli.ts) als eigene Datei out/cli/cli.js. Er läuft in Electron als
// Node ohne Chromium (scripts/install-server.sh) und darf deshalb nichts aus dem Hauptprozess laden. Als zweiter
// Einstieg im Hauptprozess lädt Rolldown index.js mit.
function cliBuild(): Plugin {
  return {
    name: 'plenum-cli',
    apply: 'build',
    async closeBundle() {
      await build({
        configFile: false,
        logLevel: 'warn',
        resolve: { alias: { '@shared': resolve('src/shared') } },
        build: {
          ssr: resolve('src/main/cli.ts'),
          outDir: resolve('out/cli'),
          emptyOutDir: true,
          target: 'node22',
          minify: false,
          rollupOptions: { output: { format: 'cjs', entryFileNames: 'cli.js' } }
        }
      })
    }
  }
}

// Google-Konten: OAuth-Anwendung der App (Desktop-Client). Ohne sie kann sich die App nicht mit Google verbinden.
const google = {
  __GOOGLE_CLIENT_ID__: JSON.stringify(process.env.GOOGLE_CLIENT_ID?.trim() ?? ''),
  __GOOGLE_CLIENT_SECRET__: JSON.stringify(process.env.GOOGLE_CLIENT_SECRET?.trim() ?? '')
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), cliBuild()],
    define: { ...posthog, ...server, ...google },
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      rollupOptions: {
        input: {
          ui: resolve('src/preload/ui.ts'),
          'sign-in': resolve('src/preload/sign-in.ts')
        },
        output: { format: 'cjs', entryFileNames: '[name].js' }
      }
    }
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') }
      }
    }
  }
})
