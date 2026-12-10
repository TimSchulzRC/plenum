// Wer gerade spricht. Wie in Teams leuchtet die Anzeige nur, solange jemand spricht, und bleibt über die
// kurzen Pausen zwischen Wörtern stehen.

// Ab diesem Pegel spricht jemand (audioLevel aus den WebRTC-Statistiken, 0–1, auf 0,05 gerundet).
// Rauschen nach der Rauschunterdrückung liegt bei etwa 0,01, leise Sprache bei 0,05 bis 0,1.
export const SPEAKING_LEVEL = 0.05

export function isSpeaking(level: number): boolean {
  return level >= SPEAKING_LEVEL
}

// Höchster Pegel der letzten Messungen. Bei einer Messung alle 300 ms hält size 3 die Anzeige knapp eine Sekunde.
export class LevelHold {
  private recent: number[] = []
  private readonly size: number
  constructor(size = 3) {
    this.size = size
  }

  push(level: number): number {
    this.recent.push(level)
    if (this.recent.length > this.size) this.recent.shift()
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
