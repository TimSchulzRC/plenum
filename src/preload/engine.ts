// Preload der versteckten Teams-Web-App (isolierte Welt).
// Injiziert die Hooks in die Main World und gibt Befehle des Hauptprozesses an sie weiter.
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { engineMainWorld } from './engine-main'

try {
  contextBridge.executeInMainWorld({ func: engineMainWorld, args: [] })
} catch {
  void webFrame.executeJavaScript(`(${engineMainWorld.toString()})()`)
}

ipcRenderer.on('engine:cmd', (_e, msg: unknown) => {
  document.dispatchEvent(new CustomEvent('__tm_to_main', { detail: JSON.stringify(msg) }))
})
