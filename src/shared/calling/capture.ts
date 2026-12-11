// Chromium übergeht ideal-Werte für Gerät und Rauschunterdrückung, solange im Fenster schon eine Quelle
// offen ist, und liefert dann die offene Quelle mit alten Einstellungen. Nur exact erzwingt das gewählte
// Gerät bzw. andere Rauschunterdrückung. Ohne Gerät nur als Rückfall, wenn das gewählte fehlt (Anrufstart).

export function micConstraints(deviceId: string | undefined, noiseSuppression: boolean, fallback: boolean): MediaTrackConstraints[] {
  const base: MediaTrackConstraints = { echoCancellation: true, autoGainControl: true, noiseSuppression: { exact: noiseSuppression } }
  return withDevice(base, deviceId, fallback)
}

export function cameraConstraints(deviceId: string | undefined, fallback: boolean): MediaTrackConstraints[] {
  const base: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
  return withDevice(base, deviceId, fallback)
}

// Wie Teams: höchstens 1920 × 1080 (webrtcScreensharingInitialConstraints, Empfang max-fs 8160) und 15 fps
// (webrtcScreensharingCapabilityMaxStreamFPS, max-fps 1500). Ein skalierter 4K-Monitor am Mac liefert
// 5120 × 2880, das schafft kein H.264-Encoder. max statt exact hält das Seitenverhältnis; 30 fps machen Text matschig.
export const SHARE_CONSTRAINTS: MediaTrackConstraints = { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 15, max: 15 } }

function withDevice(base: MediaTrackConstraints, deviceId: string | undefined, fallback: boolean): MediaTrackConstraints[] {
  if (!deviceId) return [base]
  const exact = { ...base, deviceId: { exact: deviceId } }
  return fallback ? [exact, base] : [exact]
}

// Richtung der Freigabe-m-Zeile. Teams sendet die eigene Freigabe immer nur (sendonly, ScreenSharer) und empfängt auf
// der Zeile nur, solange es nicht teilt (createSender, getSignalingMediaTypes). In Besprechungen empfängt die Zeile
// vorher fremde Freigaben; mit sendrecv leitet der Medienserver die eigene Freigabe nicht an die anderen weiter.
// receivedBefore: Die Zeile empfing vor dem Teilen, danach empfängt sie wieder.
export function shareDirection(sharing: boolean, receivedBefore: boolean): RTCRtpTransceiverDirection {
  if (sharing) return 'sendonly'
  return receivedBefore ? 'recvonly' : 'inactive'
}

// Richtung einer m-Zeile, bevor Plenum ein neues Angebot der Gegenseite beantwortet. Im eigenen 1:1-Angebot sind
// Video und Freigabe inaktiv. Schaltet die Gegenseite später Kamera oder Freigabe ein, sendet ihr Angebot auf der
// Zeile, und ein inaktiver Transceiver würde inaktiv antworten: kein Bild. Dann empfängt die Zeile. Eine eigene
// Freigabe bleibt sendonly (shareDirection).
export function answerDirection(current: RTCRtpTransceiverDirection, offered: string): RTCRtpTransceiverDirection {
  return current === 'inactive' && /send/.test(offered) ? 'recvonly' : current
}
