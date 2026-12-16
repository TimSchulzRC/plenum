// Base64 und UTF-8 ohne Buffer, damit dieselben Module auch in der iPhone-App (React Native mit Hermes)
// laufen. Nur atob/btoa, TextEncoder und TextDecoder, die es dort, in Electron und in Node gibt.

// Liest Base64 wie Buffer.from(s, 'base64'): auch das URL-sichere Alphabet, ohne Füllzeichen und mit Leerraum
export function base64ToBytes(s: string): Uint8Array {
  let clean = s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '')
  // Ein einzelnes Zeichen am Ende ergibt kein ganzes Byte, Buffer lässt es weg
  if (clean.length % 4 === 1) clean = clean.slice(0, -1)
  const bin = atob(clean + '='.repeat((4 - (clean.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// Stückweise, weil String.fromCharCode nur begrenzt viele Argumente nimmt
const CHUNK = 0x2000

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(bin)
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function utf8Encode(s: string): Uint8Array {
  return new TextEncoder().encode(s)
}

// Wie Buffer#toString('utf8'): Ungültige Folgen werden zu U+FFFD, ein BOM am Anfang bleibt stehen
export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}
