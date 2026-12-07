// Constraints für Mikrofon und Kamera im Medienfenster.
//
// Chromium übergeht ideal-Werte für Gerät und Rauschunterdrückung, sobald im Fenster schon eine
// Quelle offen ist (das bisherige Mikrofon, die zweite Verbindung beim Umzug): getUserMedia liefert
// dann einfach wieder die offene Quelle mit ihren alten Einstellungen. Nur exact erzwingt das
// gewählte Gerät bzw. eine neue Quelle mit anderer Rauschunterdrückung. Ohne Gerät geht es nur als
// Rückfall, wenn das gewählte fehlt (beim Anrufstart).

export function micConstraints(deviceId: string | undefined, noiseSuppression: boolean, fallback: boolean): MediaTrackConstraints[] {
  const base: MediaTrackConstraints = { echoCancellation: true, autoGainControl: true, noiseSuppression: { exact: noiseSuppression } }
  return withDevice(base, deviceId, fallback)
}

export function cameraConstraints(deviceId: string | undefined, fallback: boolean): MediaTrackConstraints[] {
  const base: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
  return withDevice(base, deviceId, fallback)
}

// Bildschirm teilen wie Teams: höchstens 1920 × 1080 (webrtcScreensharingInitialConstraints, Empfang max-fs
// 8160) und 15 Bilder pro Sekunde (webrtcScreensharingCapabilityMaxStreamFPS, Empfang max-fps 1500). Größer
// kann es auch nicht werden: Ein skalierter 4K-Monitor am Mac liefert 5120 × 2880, das kann kein
// H.264-Encoder, und es käme gar kein Bild an. max statt exact hält das Seitenverhältnis. Bei 30 Bildern
// pro Sekunde bekäme jedes Bild nur halb so viele Bits, Text wird matschig.
export const SHARE_CONSTRAINTS: MediaTrackConstraints = { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 15, max: 15 } }

function withDevice(base: MediaTrackConstraints, deviceId: string | undefined, fallback: boolean): MediaTrackConstraints[] {
  if (!deviceId) return [base]
  const exact = { ...base, deviceId: { exact: deviceId } }
  return fallback ? [exact, base] : [exact]
}
