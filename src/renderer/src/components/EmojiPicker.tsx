import { Search20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { EMOJI_CATEGORIES, emojiText } from '../lib/html'
import { loadUnicodeEmoji, withSkinTone, type EmojiCategory, type PickerEmoji } from '../lib/unicode-emoji'

const RECENT_MAX = 16
const TONE_KEY = 'emoji-tone'
// Hand in den fünf Hauttönen, davor ohne Ton
const TONE_HANDS = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿']

function loadRecent(key: string, byId: Map<string, PickerEmoji>): PickerEmoji[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(ids) ? ids.map((id) => byId.get(String(id))).filter((e): e is PickerEmoji => !!e) : []
  } catch {
    return []
  }
}

function remember(key: string, byId: Map<string, PickerEmoji>, id: string): void {
  try {
    const ids = [id, ...loadRecent(key, byId).map((e) => e.id).filter((x) => x !== id)].slice(0, RECENT_MAX)
    localStorage.setItem(key, JSON.stringify(ids))
  } catch {
    /* ohne Speicher eben ohne Verlauf */
  }
}

function loadTone(): number {
  try {
    const n = Number(localStorage.getItem(TONE_KEY))
    return n >= 1 && n <= 5 ? n : 0
  } catch {
    return 0
  }
}

function saveTone(tone: number): void {
  try {
    localStorage.setItem(TONE_KEY, String(tone))
  } catch {
    /* dann gilt der Ton nur bis zum Schließen */
  }
}

// Auswahl mit Suche (deutsch und englisch), Kategorien und den zuletzt gewählten oben.
// onPick bekommt den Eintrag und das Zeichen, mit Hautton, wenn die Auswahl Töne anbietet.
export function EmojiPicker({
  categories,
  recentKey,
  tones = false,
  onPick
}: {
  categories: EmojiCategory[]
  recentKey: string
  tones?: boolean
  onPick: (e: PickerEmoji, text: string) => void
}): JSX.Element {
  const byId = useMemo(() => new Map(categories.flatMap((c) => c.items.map((e) => [e.id, e] as const))), [categories])
  const [q, setQ] = useState('')
  const [recent] = useState(() => loadRecent(recentKey, byId))
  const [tone, setTone] = useState(() => (tones ? loadTone() : 0))
  const [toneOpen, setToneOpen] = useState(false)
  const body = useRef<HTMLDivElement>(null)

  // Wie im Index: Doppelpunkt und Komma trennen Wörter (Flagge: Deutschland)
  const words = useMemo(() => q.toLowerCase().split(/[\s:,]+/).filter(Boolean), [q])
  const searching = words.length > 0
  const sections = useMemo(() => {
    if (searching) {
      const hits = categories.flatMap((c) => c.items).filter((e) => words.every((w) => e.search.includes(w)))
      const title = hits.length ? t('Suchergebnisse') : t('Nichts gefunden')
      return [{ title, titleEn: title, items: hits }]
    }
    const title = t('Zuletzt verwendet')
    return recent.length ? [{ title, titleEn: title, items: recent }, ...categories] : categories
  }, [words, searching, recent, categories])

  const pick = (e: PickerEmoji) => {
    remember(recentKey, byId, e.id)
    onPick(e, withSkinTone(e, tone))
  }

  const chooseTone = (n: number) => {
    setTone(n)
    saveTone(n)
    setToneOpen(false)
  }

  return (
    <div className="emoji-picker">
      <div className="emoji-search-row">
        <div className="search-box">
          <Search20Regular />
          <input
            autoFocus
            placeholder={t('Emoji suchen')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              // Sonst landet der Zeilenumbruch im Eingabefeld, das nach der Wahl den Fokus bekommt
              e.preventDefault()
              if (searching && sections[0].items[0]) pick(sections[0].items[0])
            }}
          />
        </div>
        {tones && (
          <button className={`emoji-tone ${toneOpen ? 'active' : ''}`} title={t('Hautton')} aria-expanded={toneOpen} onClick={() => setToneOpen(!toneOpen)}>
            {TONE_HANDS[tone]}
          </button>
        )}
      </div>
      {toneOpen ? (
        <div className="emoji-tabs" role="radiogroup" aria-label={t('Hautton')}>
          {TONE_HANDS.map((hand, i) => (
            <button key={hand} role="radio" aria-checked={i === tone} className={i === tone ? 'active' : ''} onClick={() => chooseTone(i)}>
              {hand}
            </button>
          ))}
        </div>
      ) : (
        !searching && (
          <div className="emoji-tabs">
            {categories.map((c, i) => (
              <button
                key={c.title}
                title={emojiText(c.title, c.titleEn)}
                onClick={() => body.current?.querySelector(`[data-cat="${i}"]`)?.scrollIntoView({ block: 'start' })}
              >
                {c.items[0]?.emoji}
              </button>
            ))}
          </div>
        )
      )}
      <div className="emoji-body" ref={body}>
        {sections.map((s) => (
          <section key={s.title} data-cat={categories.indexOf(s as EmojiCategory)}>
            <div className="emoji-cat">{emojiText(s.title, s.titleEn)}</div>
            <div className="emoji-grid">
              {s.items.map((e) => (
                <button key={e.id} title={emojiText(e.name, e.nameEn)} onClick={() => pick(e)}>
                  {withSkinTone(e, tone)}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

// Reaktionen: der Teams-Katalog, denn Teams speichert eine Reaktion unter dessen ID
export function ReactionPicker({ onPick }: { onPick: (id: string) => void }): JSX.Element {
  return <EmojiPicker categories={EMOJI_CATEGORIES} recentKey="emoji-recent" onPick={(e) => onPick(e.id)} />
}

// Eingabefeld: alle Unicode-Emojis mit Hautton. Der Katalog lädt beim ersten Öffnen.
export function UnicodeEmojiPicker({ onPick }: { onPick: (text: string) => void }): JSX.Element {
  const [categories, setCategories] = useState<EmojiCategory[] | null>(null)
  useEffect(() => {
    let alive = true
    void loadUnicodeEmoji().then((c) => alive && setCategories(c))
    return () => {
      alive = false
    }
  }, [])
  if (!categories) return <div className="emoji-picker" />
  return <EmojiPicker categories={categories} recentKey="emoji-recent-text" tones onPick={(_e, text) => onPick(text)} />
}
