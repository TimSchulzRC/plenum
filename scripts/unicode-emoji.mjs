// Schreibt alle Unicode-Emojis aus emojibase-data auf Deutsch und Englisch kompakt nach
// src/renderer/src/lib/unicode-emoji.json. Der Emoji-Knopf im Eingabefeld zeigt diesen
// Katalog. Der Teams-Katalog (teams-emoji.mjs) bleibt für Reaktionen, weil Teams dort
// eigene IDs speichert, und er hat weder Flaggen noch die neueren Emojis.
//
// Aufruf nach einem Update von emojibase-data: pnpm run unicode-emoji. Danach die geänderte
// JSON-Datei mit einchecken.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const load = (file) => JSON.parse(readFileSync(require.resolve(`emojibase-data/${file}`), 'utf8'))

const de = load('de/data.json')
const en = new Map(load('en/data.json').map((e) => [e.hexcode, e]))
const groupsDe = load('de/messages.json').groups
const groupsEn = load('en/messages.json').groups
const github = load('en/shortcodes/github.json')

const COMPONENT = groupsDe.find((g) => g.key === 'component').order
const words = (list) => (list ?? []).flatMap((w) => String(w).toLowerCase().split(/[\s:,]+/)).filter(Boolean)
const codes = (hex) => [github[hex] ?? []].flat()
// emojibase schreibt Namen und Gruppen klein (smileys & emotion, winkende Hand)
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1)

// Ein Hautton je Stufe 1–5. Bei Emojis mit zwei Personen gilt die Variante, in der beide
// denselben Ton haben (🧑‍🤝‍🧑). Gemischte Töne bietet die Auswahl nicht an.
// Gibt die Töne und ihre Emoji-Version zurück. Die ist manchmal neuer als das Emoji selbst
// (👯 seit 0.6, 👯🏽 seit 17).
function tones(e) {
  if (!e.skins) return undefined
  const skins = [1, 2, 3, 4, 5].map((t) => e.skins.find((s) => s.tone === t || (Array.isArray(s.tone) && s.tone.every((x) => x === t))))
  return skins.every(Boolean) ? { list: skins.map((s) => s.emoji), version: Math.max(...skins.map((s) => s.version)) } : undefined
}

const groups = groupsDe.filter((g) => g.order !== COMPONENT).sort((a, b) => a.order - b.order)
const categories = groups.map((g) => ({ title: upper(g.message), titleEn: upper(groupsEn.find((x) => x.order === g.order).message), items: [] }))
const byGroup = new Map(groups.map((g, i) => [g.order, i]))

for (const e of [...de].sort((a, b) => a.order - b.order)) {
  const cat = byGroup.get(e.group)
  if (cat === undefined) continue
  const english = en.get(e.hexcode)
  const name = upper(e.label)
  const nameEn = upper(english?.label ?? e.label)
  const search = [...new Set([...words([e.label]), ...words(e.tags), ...words([english?.label]), ...words(english?.tags), ...codes(e.hexcode).map((c) => c.toLowerCase())])]
  // [Emoji, Name, Suchwörter, Emoji-Version, englischer Name (nur wenn anders), fünf Hauttöne,
  //  Version der Hauttöne (nur wenn neuer als das Emoji)]
  const item = [e.emoji, name, search.join(' '), e.version]
  const t = tones(e)
  if (nameEn !== name || t) item.push(nameEn === name ? 0 : nameEn)
  if (t) item.push(t.list)
  if (t && t.version > e.version) item.push(t.version)
  categories[cat].items.push(item)
}

const out = join(root, 'src/renderer/src/lib/unicode-emoji.json')
writeFileSync(out, JSON.stringify({ categories }) + '\n')
const total = categories.reduce((n, c) => n + c.items.length, 0)
console.log(`${total} Emojis in ${categories.length} Kategorien → ${out}`)
