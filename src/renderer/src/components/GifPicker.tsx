import { Search20Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { Gif } from '@shared/types'

interface Result {
  q: string
  gifs: Gif[]
  failed?: boolean
}

// GIF-Auswahl wie in Teams: ohne Suchbegriff die beliebten, sonst die Treffer. Die Vorschauen kommen
// direkt von Giphy, wie bei GIFs in Nachrichten.
export function GifPicker({ search, onPick }: { search: (q: string) => Promise<Gif[]>; onPick: (gif: Gif) => void }): JSX.Element {
  const [q, setQ] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const query = q.trim()

  useEffect(() => {
    // Eine Antwort, die erst nach der nächsten Eingabe ankommt, verwerfen
    let alive = true
    const timer = setTimeout(
      () => {
        search(query).then(
          (gifs) => alive && setResult({ q: query, gifs }),
          () => alive && setResult({ q: query, gifs: [], failed: true })
        )
      },
      query ? 300 : 0
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  const gifs = result?.gifs ?? []
  const loading = result?.q !== query
  // Während der nächsten Suche bleiben die alten Treffer blass stehen
  let note = ''
  if (loading && gifs.length === 0) note = t('Wird geladen …')
  else if (result?.failed) note = t('GIFs konnten nicht geladen werden. Vielleicht sind sie in deiner Organisation abgeschaltet.')
  else if (gifs.length === 0) note = query ? t('Keine GIFs gefunden') : t('Suchbegriff eingeben')

  return (
    <div className="gif-picker">
      <div className="search-box">
        <Search20Regular />
        <input
          autoFocus
          placeholder={t('GIFs suchen')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !loading && gifs[0]) onPick(gifs[0])
          }}
        />
      </div>
      <div className={`gif-body ${loading && gifs.length ? 'loading' : ''}`}>
        {note ? (
          <div className="gif-note">{note}</div>
        ) : (
          <div className="gif-grid">
            {gifs.map((g) => (
              <button key={g.url} title={g.title || 'GIF'} onClick={() => onPick(g)}>
                <img src={g.preview} alt={g.title || 'GIF'} width={g.width} height={g.height} loading="lazy" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="gif-footer">{t('Bereitgestellt von GIPHY')}</div>
    </div>
  )
}
