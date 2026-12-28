// Bilder vom Gerät als Dateien im Cache-Ordner: Profilbilder (Methode photo) und Bilder in Nachrichten
// (Methode image). Wer kein Profilbild hat, wird einen Tag lang nicht erneut gefragt. Gleiche Anfragen
// laufen nur einmal, höchstens vier gleichzeitig.
import { digestStringAsync, CryptoDigestAlgorithm } from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { useEffect, useState } from 'react'
import type { PhoneBlob } from '@shared/phone/api'
import { phone } from './phone'
import { onSignOut } from './session'
import { getLocal, setLocal } from './storage'

const dirs = { avatars: new Directory(Paths.cache, 'avatars'), images: new Directory(Paths.cache, 'images') }
type Kind = keyof typeof dirs
const NONE_MS = 24 * 3_600_000
const memory = new Map<string, string | null>()
const pending = new Map<string, Promise<string | null>>()
const queue: (() => void)[] = []
let running = 0
// Steigt beim Abmelden: Bilder aus Anfragen von davor kommen nicht mehr in den Cache
let generation = 0

function slot<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      running++
      fn()
        .then(resolve, reject)
        .finally(() => {
          running--
          queue.shift()?.()
        })
    }
    if (running < 4) run()
    else queue.push(run)
  })
}

async function fetchFile(kind: Kind, key: string, get: () => Promise<PhoneBlob | null>): Promise<string | null> {
  const dir = dirs[kind]
  const file = new File(dir, `${await digestStringAsync(CryptoDigestAlgorithm.SHA1, key)}.img`)
  if (file.exists) return file.uri
  const none = getLocal<Record<string, number>>('avatarsNone', {})
  if (kind === 'avatars' && none[key] && Date.now() - none[key] < NONE_MS) return null
  const gen = generation
  const blob = await slot(get)
  if (gen !== generation) return null
  if (!blob) {
    if (kind === 'avatars') setLocal('avatarsNone', { ...getLocal<Record<string, number>>('avatarsNone', {}), [key]: Date.now() })
    return null
  }
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
  file.write(blob.base64, { encoding: 'base64' })
  return file.uri
}

function useFile(kind: Kind, key: string, get: () => Promise<PhoneBlob | null>): { uri: string | null; failed: boolean } {
  const id = key ? `${kind}|${key}` : ''
  const [state, setState] = useState<{ id: string; uri: string | null; failed: boolean }>({ id, uri: id ? (memory.get(id) ?? null) : null, failed: false })
  useEffect(() => {
    if (!id) return
    if (memory.has(id)) {
      setState({ id, uri: memory.get(id) ?? null, failed: false })
      return
    }
    let alive = true
    let p = pending.get(id)
    if (!p) {
      p = fetchFile(kind, key, get)
      pending.set(id, p)
    }
    p.then(
      (u) => {
        // Ohne Bild nicht im Speicher merken: avatarsNone hält „keins“ fest, ein Fehler versucht es später neu
        if (u) memory.set(id, u)
        pending.delete(id)
        if (alive) setState({ id, uri: u, failed: !u })
      },
      () => {
        pending.delete(id)
        if (alive) setState({ id, uri: null, failed: true })
      }
    )
    return () => {
      alive = false
    }
  }, [id])
  return state.id === id ? { uri: state.uri, failed: state.failed } : { uri: memory.get(id) ?? null, failed: false }
}

export function useAvatar(account: string | undefined, mri: string | undefined, enabled = true): string | null {
  const ok = !!account && !!mri && enabled && !mri.startsWith('mailto:')
  return useFile('avatars', ok ? `${account}|${mri}` : '', () => phone('photo', { account: account ?? '', mri: mri ?? '' })).uri
}

// Bild aus einer Nachricht: Teams-Adressen brauchen die Anmeldung des Geräts, das lädt sie
export function useMessageImage(account: string, url: string): { uri: string | null; failed: boolean } {
  const direct = url.startsWith('data:')
  const file = useFile('images', direct ? '' : `${account}|${url}`, () => phone('image', { account, url }))
  return direct ? { uri: url, failed: false } : file
}

export function clearAvatars(): void {
  generation++
  memory.clear()
  pending.clear()
  for (const dir of Object.values(dirs)) {
    try {
      if (dir.exists) dir.delete()
    } catch {
      // bleibt bis zum nächsten Aufräumen von iOS
    }
  }
}

onSignOut(() => clearAvatars())
