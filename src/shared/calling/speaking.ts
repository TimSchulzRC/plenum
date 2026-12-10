// Wer gerade spricht. Wie in Teams leuchtet die Anzeige nur, solange jemand spricht, und bleibt über die
// kurzen Pausen zwischen Wörtern stehen.

// Ab diesem Pegel spricht jemand (Spitzenpegel 0–1 wie audioLevel in WebRTC, auf 0,05 abgerundet).
// Rauschen nach der Rauschunterdrückung liegt bei etwa 0,01, leise Sprache bei 0,05 bis 0,1.
export const SPEAKING_LEVEL = 0.05

export function isSpeaking(level: number): boolean {
  return level >= SPEAKING_LEVEL
}

// Höchster Pegel der letzten drei Messungen. Bei einer Messung alle 300 ms hält das die Anzeige knapp eine Sekunde.
export class LevelHold {
  private recent: number[] = []

  push(level: number): number {
    this.recent.push(level)
    if (this.recent.length > 3) this.recent.shift()
    return Math.max(0, ...this.recent)
  }

  reset(): void {
    this.recent = []
  }
}

// Besprechung: Der Medienserver mischt alle Stimmen in einen Ton. Sein Pegel sagt, ob gerade jemand spricht,
// der Verlauf der dominanten Sprecher (MSIs, der aktuelle zuerst), wer. Der Verlauf behält den letzten
// Sprecher auch in der Stille, deshalb allein kein Zeichen fürs Sprechen.
export function meetingSpeaker(dominant: number[], remoteLevel: number): number | undefined {
  return isSpeaking(remoteLevel) ? dominant[0] : undefined
}
