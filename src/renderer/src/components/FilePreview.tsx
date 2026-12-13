import { Button, Spinner, Tooltip } from '@fluentui/react-components'
import { ArrowDownload20Regular, Dismiss20Regular, DocumentDismiss48Regular, Open20Regular } from '@fluentui/react-icons'
import { useEffect, useRef, useState } from 'react'
import type { DrivePreview, DriveRef } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from '../api'
import { ipcErrorText } from '../lib/calendar'
import { FileIcon } from './FileIcon'

type Shown = { preview: DrivePreview; url?: string; text?: string }

// Datei für die Vorschau: wo sie liegt, ihr Name (bis Graph den echten liefert) und die Adresse für
// „Im Browser öffnen“
export interface PreviewFile {
  ref: DriveRef
  name: string
  webUrl?: string
}

// Vorschau einer Datei aus der Dateiliste oder einer Nachricht. PDF (auch umgewandelte Office-Dateien)
// zeigt Chromium selbst unter tmimg://preview/…, Bilder, Videos und Ton die passenden Elemente als Blob,
// Text als reiner Text. Ein Blob kommt nie in ein iframe: Er liefe mit dem Ursprung der App.
// onBrowserOnly: Die Datei öffnet nur der Browser (reason browser). Ohne steht das in der Vorschau.
export function FilePreview({ accountId, file, onClose, onBrowserOnly }: { accountId: string; file: PreviewFile; onClose: () => void; onBrowserOnly?: () => void }): JSX.Element {
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ path: string } | { error: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const browserOnly = useRef(onBrowserOnly)
  browserOnly.current = onBrowserOnly
  // Fokus auf „Schließen“ erst im Effekt, nicht mit autoFocus: React setzt autoFocus, bevor der Tooltip
  // drumherum seine Handler hat, dessen onFocus wirft dann „Cannot call an event handler while rendering“.
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => closeButton.current?.focus(), [])

  // Neu laden nur, wenn sich die Datei ändert, nicht bei jedem neuen Objekt mit derselben Datei
  const ref = file.ref
  const key = 'url' in ref ? ref.url : `${ref.driveId}|${ref.itemId}`
  useEffect(() => {
    let alive = true
    let url: string | undefined
    setShown(null)
    setError(null)
    setSaved(null)
    api
      .previewDriveItem(accountId, ref)
      .then((p) => {
        if (!alive) return
        if (p.kind === 'none' && p.reason === 'browser' && browserOnly.current) return browserOnly.current()
        if (p.kind === 'none') return setShown({ preview: p })
        if (p.kind === 'pdf') return setShown({ preview: p, url: p.url })
        if (p.kind === 'text') return setShown({ preview: p, text: new TextDecoder('utf-8').decode(p.data) })
        url = URL.createObjectURL(new Blob([p.data as BlobPart], { type: p.mime }))
        setShown({ preview: p, url })
      })
      .catch((e) => alive && setError(ipcErrorText(e)))
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
    // ref gehört zu key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, key])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const download = async () => {
    setSaving(true)
    try {
      const path = await api.openDriveItem(accountId, ref, 'download')
      setSaved(path ? { path } : null)
    } catch (e) {
      setSaved({ error: ipcErrorText(e) })
    } finally {
      setSaving(false)
    }
  }

  const openInBrowser = file.webUrl ? () => void api.openExternal(file.webUrl!) : undefined
  const p = shown?.preview
  // Bei einem Freigabelink kennt erst Graph den Namen
  const name = p?.name || file.name

  let body: JSX.Element
  if (error) body = <Fallback text={t('Keine Vorschau: {error}', { error })} openInBrowser={openInBrowser} download={download} />
  else if (!p) {
    body = (
      <div className="file-preview-center">
        <Spinner size="small" label={t('Vorschau wird geladen …')} />
      </div>
    )
  } else if (p.kind === 'none') {
    const text =
      p.reason === 'size'
        ? t('Die Datei ist zu groß für die Vorschau.')
        : p.reason === 'convert'
          ? t('OneDrive konnte für diese Datei keine Vorschau erstellen.')
          : p.reason === 'browser'
            ? t('Diese Datei lässt sich nur im Browser öffnen.')
            : t('Für diesen Dateityp gibt es keine Vorschau.')
    body = <Fallback text={text} openInBrowser={openInBrowser} download={download} />
  } else if (p.kind === 'pdf') body = <iframe className="file-preview-pdf" src={shown!.url} title={p.name} />
  else if (p.kind === 'image') {
    body = (
      <div className="file-preview-media">
        <img src={shown!.url} alt={p.name} />
      </div>
    )
  } else if (p.kind === 'video') {
    body = (
      <div className="file-preview-media">
        <video src={shown!.url} controls autoPlay={false} />
      </div>
    )
  } else if (p.kind === 'audio') {
    body = (
      <div className="file-preview-media">
        <audio src={shown!.url} controls />
      </div>
    )
  } else body = <pre className="file-preview-text">{shown!.text}</pre>

  return (
    <div className="file-preview" role="dialog" aria-label={t('Vorschau: {name}', { name })}>
      <div className="file-preview-bar">
        <FileIcon name={name} />
        <span className="file-preview-name" title={name}>
          {name}
        </span>
        {saved && 'path' in saved && (
          <Button size="small" appearance="subtle" onClick={() => void api.showSavedFile(saved.path)}>
            {t('Im Ordner zeigen')}
          </Button>
        )}
        {saved && 'error' in saved && <span className="file-preview-error">{saved.error}</span>}
        {openInBrowser && (
          <Tooltip content={t('Im Browser öffnen')} relationship="label">
            <button className="icon-btn" onClick={openInBrowser}>
              <Open20Regular />
            </button>
          </Tooltip>
        )}
        <Tooltip content={t('Herunterladen')} relationship="label">
          <button className="icon-btn" disabled={saving} onClick={() => void download()}>
            {saving ? <Spinner size="extra-tiny" /> : <ArrowDownload20Regular />}
          </button>
        </Tooltip>
        <Tooltip content={t('Schließen (Esc)')} relationship="label">
          <button ref={closeButton} className="icon-btn" onClick={onClose}>
            <Dismiss20Regular />
          </button>
        </Tooltip>
      </div>
      <div className="file-preview-body">{body}</div>
    </div>
  )
}

function Fallback({ text, openInBrowser, download }: { text: string; openInBrowser?: () => void; download: () => Promise<void> }): JSX.Element {
  return (
    <div className="file-preview-center">
      <DocumentDismiss48Regular className="file-preview-none-icon" />
      <p>{text}</p>
      <div className="file-preview-actions">
        {openInBrowser && (
          <Button appearance="primary" icon={<Open20Regular />} onClick={openInBrowser}>
            {t('Im Browser öffnen')}
          </Button>
        )}
        <Button icon={<ArrowDownload20Regular />} onClick={() => void download()}>
          {t('Herunterladen')}
        </Button>
      </div>
    </div>
  )
}
