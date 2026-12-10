// Dateien aus Zwischenablage und Drag & Drop, für den Chat-Editor und die Eingabe des Agenten

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'])

export const isImage = (f: File): boolean => IMAGE_TYPES.has(f.type)

// Dateien aus der Zwischenablage. Bilder nur, wenn sie das Kopierte selbst sind: Word und Excel legen
// neben dem Text ein Bild der Auswahl ab, dann soll der Text ankommen. Andere Dateien (aus dem
// Finder kopiert) kommen immer als Anhang.
export function clipboardFiles(data: DataTransfer): File[] {
  const files = [...data.files]
  const others = files.filter((f) => !isImage(f))
  const images = files.filter(isImage)
  if (images.length === 0 || data.types.includes('text/rtf')) return others
  const html = data.getData('text/html')
  if (html && !/<img\b/i.test(html)) return others
  return files
}
