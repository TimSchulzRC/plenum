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

function withDevice(base: MediaTrackConstraints, deviceId: string | undefined, fallback: boolean): MediaTrackConstraints[] {
  if (!deviceId) return [base]
  const exact = { ...base, deviceId: { exact: deviceId } }
  return fallback ? [exact, base] : [exact]
}
