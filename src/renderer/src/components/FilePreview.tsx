import { Button, Spinner, Tooltip } from '@fluentui/react-components'
import { ArrowDownload20Regular, Dismiss20Regular, DocumentDismiss48Regular, Open20Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import type { DriveEntry, DrivePreview } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from '../api'
import { ipcErrorText } from '../lib/calendar'
import { EntryIcon } from './DriveBrowser'

type Shown = { preview: DrivePreview; url?: string; text?: string }

// Vorschau einer Datei über der Dateiliste. PDF (auch umgewandelte Office-Dateien) zeigt Chromium selbst
// unter tmimg://preview/…, Bilder, Videos und Ton die passenden Elemente als Blob, Text als reiner Text.
// Ein Blob kommt nie in ein iframe: Er liefe mit dem Ursprung der App.
export function FilePreview({ accountId, entry, onClose }: { accountId: string; entry: DriveEntry; onClose: () => void }): JSX.Element {
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ path: string } | { error: string } | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    let url: string | undefined
    setShown(null)
    setError(null)
    setSaved(null)
    api
      .previewDriveItem(accountId, entry.driveId, entry.id)
      .then((p) => {
        if (!alive) return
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
  }, [accountId, entry.driveId, entry.id])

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
      const path = await api.openDriveItem(accountId, entry.driveId, entry.id, 'download')
      setSaved(path ? { path } : null)
    } catch (e) {
      setSaved({ error: ipcErrorText(e) })
    } finally {
      setSaving(false)
    }
  }

  const openInBrowser = entry.webUrl ? () => void api.openExternal(entry.webUrl!) : undefined
  const p = shown?.preview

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
    <div className="file-preview" role="dialog" aria-label={t('Vorschau: {name}', { name: entry.name })}>
      <div className="file-preview-bar">
        <EntryIcon entry={entry} />
        <span className="file-preview-name" title={entry.name}>
          {entry.name}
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
          <button className="icon-btn" onClick={onClose} autoFocus>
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
