// Log für Module, die auch in der iPhone-App laufen. Am Desktop ist das log aus log.ts (Datei und Konsole),
// es kommt über den Konstruktor herein, damit diese Module log.ts (Electron, fs) nicht laden.
export interface Logger {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}
