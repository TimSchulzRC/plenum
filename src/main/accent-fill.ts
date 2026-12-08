// Fläche für weiße Schrift (gefüllte Knöpfe): die Akzentfarbe so weit abgedunkelt, dass Weiß darauf
// mindestens 4.5:1 erreicht (WCAG). Ein heller Akzent wie Gelb wird dabei deutlich dunkler, Blau kaum.
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const luminance = ([r, g, b]: number[]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
const hex = (c: number[]) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')

export function accentFill(rrggbb: string): string {
  const rgb = [0, 2, 4].map((i) => parseInt(rrggbb.slice(i, i + 2), 16) / 255)
  for (let k = 100; k >= 0; k--) {
    // Gerundet prüfen, damit die ausgegebene Farbe selbst den Kontrast hält
    const c = rgb.map((v) => Math.round(((v * k) / 100) * 255) / 255)
    if (1.05 / (luminance(c) + 0.05) >= 4.5) return hex(c)
  }
  return '#000000'
}
