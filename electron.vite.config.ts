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

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), cliBuild()],
    define: posthog,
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
