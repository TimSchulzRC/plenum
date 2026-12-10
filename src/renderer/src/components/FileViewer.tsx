import { useEffect } from 'react'
import { create } from 'zustand'
import { t } from '@shared/i18n'
import { driveFileLink, fileNameFromUrl, isSharePointUrl } from '@shared/drive-links'
import type { Attachment } from '@shared/types'
import { api } from '../api'
import { useStore } from '../store'
import { FilePreview, type PreviewFile } from './FilePreview'

// Dateien aus Nachrichten (Chat, Kanal, Thread, Aktivität) öffnen sich in der Vorschau der Ansicht
// „Dateien“, über dem ganzen Fenster. Eine Datei zur Zeit.

// opener: wo der Fokus vorher stand, dorthin geht er beim Schließen zurück
const useViewer = create<{ open: { accountId: string; file: PreviewFile; opener: HTMLElement | null } | null }>(() => ({ open: null }))

export function openFile(accountId: string, file: PreviewFile): void {
  const opener = useViewer.getState().open?.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  useViewer.setState({ open: { accountId, file, opener } })
}

function closeFile(): void {
  const opener = useViewer.getState().open?.opener
  useViewer.setState({ open: null })
  if (opener?.isConnected) opener.focus()
}

// Gastmandanten haben noch keinen Graph-Zugang (siehe driveGraph im Hauptprozess), ihre Dateien öffnet
// weiter der Browser
function canPreview(accountId: string): boolean {
  const account = useStore.getState().accounts.find((a) => a.id === accountId)
  return !!account && !account.parentId
}

// Anhang einer Nachricht: liegt in SharePoint oder OneDrive, sonst geht er an den Browser
export function openAttachment(accountId: string, a: Attachment): void {
  if (!a.url) return
  if (canPreview(accountId) && isSharePointUrl(a.url)) openFile(accountId, { ref: { url: a.url }, name: a.name, webUrl: a.url })
  else void api.openExternal(a.url)
}

// Link im Text einer Nachricht: Dateien in SharePoint und OneDrive in der Vorschau, alles andere im Browser
export function openLink(accountId: string, href: string, text?: string): void {
  const url = canPreview(accountId) ? driveFileLink(href) : null
  if (!url) {
    void api.openExternal(href)
    return
  }
  // Steht im Link selbst eine Adresse, sagt der Text nichts über die Datei
  const label = text?.trim()
  const name = fileNameFromUrl(url) || (label && !/^https?:\/\//i.test(label) ? label : t('Datei'))
  openFile(accountId, { ref: { url }, name, webUrl: href })
}

// Datei aus einem anderen Mandanten, Ordner oder Notizbuch: wie bisher im Browser, dort hilft dessen Anmeldung
function openInBrowser(file: PreviewFile): void {
  closeFile()
  if (file.webUrl) void api.openExternal(file.webUrl)
}

export function FileViewer(): JSX.Element | null {
  const open = useViewer((s) => s.open)
  // Wechselt die Ansicht oder die Unterhaltung, gehört die Datei nicht mehr dazu
  const view = useStore((s) => s.view)
  const selection = useStore((s) => s.selection)
  useEffect(() => {
    if (useViewer.getState().open) useViewer.setState({ open: null })
  }, [view, selection])
  if (!open) return null
  return (
    <div
      className="file-viewer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeFile()
      }}
    >
      <div className="file-viewer-panel">
        <FilePreview accountId={open.accountId} file={open.file} onClose={closeFile} onBrowserOnly={() => openInBrowser(open.file)} />
      </div>
    </div>
  )
}
