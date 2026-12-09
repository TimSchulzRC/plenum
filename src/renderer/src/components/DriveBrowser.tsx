import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Tooltip } from '@fluentui/react-components'
import {
  ArrowDownload20Regular,
  ArrowSync20Regular,
  ArrowUpload20Regular,
  ChevronRight12Regular,
  Dismiss16Regular,
  Document20Regular,
  DocumentCopy20Regular,
  DocumentPdf20Regular,
  DocumentText20Regular,
  Eye20Regular,
  Folder20Regular,
  FolderAdd20Regular,
  FolderOpen20Regular,
  FolderZip20Regular,
  Image20Regular,
  Link20Regular,
  MoreHorizontal20Regular,
  MusicNote220Regular,
  Notebook20Regular,
  Open20Regular,
  SaveArrowRight20Regular,
  Video20Regular
} from '@fluentui/react-icons'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DriveEntry, DriveFolder, DriveLocation, DrivePage } from '@shared/types'
import { getLocale, t, tn } from '@shared/i18n'
import { api } from '../api'
import { listTime } from '../lib/format'
import { fileSize } from '../lib/mail'
import { ipcErrorText } from '../lib/calendar'
import { cachedPage, driveKey, sortEntries, sortedLocation, storePage, type Crumb } from '../lib/drive'
import { FilePreview } from './FilePreview'

// Wie im Chat: größere Dateien liest die Oberfläche nicht ein
const MAX_UPLOAD_BYTES = 250 * 1024 * 1024

type Notice = { kind: 'error' | 'info'; text: string; path?: string }


const ICON_BY_EXT: [RegExp, () => JSX.Element][] = [
  [/^pdf$/, () => <DocumentPdf20Regular />],
  [/^(png|jpe?g|gif|bmp|webp|heic|svg|tiff?)$/, () => <Image20Regular />],
  [/^(mp4|mov|m4v|avi|mkv|webm)$/, () => <Video20Regular />],
  [/^(mp3|m4a|wav|aac|flac|ogg)$/, () => <MusicNote220Regular />],
  [/^(zip|7z|rar|gz|tgz|tar)$/, () => <FolderZip20Regular />],
  [/^(txt|md|csv|log|json|xml)$/, () => <DocumentText20Regular />]
]

export function EntryIcon({ entry }: { entry: DriveEntry }): JSX.Element {
  if (entry.folder) return <Folder20Regular className="drive-icon folder" />
  if (entry.package) return <Notebook20Regular className="drive-icon" />
  const ext = entry.name.match(/\.([A-Za-z0-9]{1,10})$/)?.[1]?.toLowerCase() ?? ''
  const hit = ICON_BY_EXT.find(([re]) => re.test(ext))
  return <span className="drive-icon">{hit ? hit[1]() : <Document20Regular />}</span>
}

// Inhalt eines Orts in OneDrive oder SharePoint: oben Brotkrumen und Knöpfe, darunter die Liste.
// Ordner öffnen sich in der Liste, Dateien in der Vorschau über der Liste. Bearbeiten geht im Browser
// (eine lokale Kopie verlöre die Änderungen), Notizbücher öffnen sich gleich dort.
// path: Pfad, mit dem die Liste startet (Ordner aus dem Baum der Seitenleiste). onNavigate meldet jeden Wechsel.
export function DriveBrowser({
  accountId,
  root,
  rootName,
  path,
  onNavigate,
  aside
}: {
  accountId: string
  root: DriveLocation
  rootName: string
  path?: Crumb[]
  onNavigate?: (crumbs: Crumb[]) => void
  aside?: ReactNode
}): JSX.Element {
  const [crumbs, setCrumbs] = useState<Crumb[]>(() => (path?.length ? path : [{ loc: root, name: rootName }]))
  useEffect(() => onNavigate?.(crumbs), [crumbs, onNavigate])
  const here = crumbs[crumbs.length - 1]
  const key = driveKey(accountId, here.loc)
  const [page, setPage] = useState<DrivePage | null>(() => cachedPage(key) ?? null)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [uploading, setUploading] = useState(0)
  const [dropping, setDropping] = useState(false)
  const [newFolder, setNewFolder] = useState(false)
  const [reload, setReload] = useState(0)
  const [preview, setPreview] = useState<DriveEntry | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // Zählt jedes Laden der ersten Seite. Eine Folgeseite, die danach ankommt, gehört zu einem alten Stand.
  const loads = useRef(0)

  useEffect(() => {
    let alive = true
    loads.current++
    setPage(cachedPage(key) ?? null)
    setError(null)
    setSelected(null)
    setPreview(null)
    setLoading(true)
    api
      .listDrive(accountId, here.loc)
      .then((p) => {
        if (!alive) return
        storePage(key, p)
        setPage(p)
      })
      .catch((e) => alive && setError(ipcErrorText(e)))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
    // here.loc gehört zu key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, key, reload])

  const collator = useMemo(() => new Intl.Collator(getLocale(), { numeric: true, sensitivity: 'base' }), [])
  const items = useMemo(() => (page ? (sortedLocation(here.loc) ? sortEntries(page.items, collator) : page.items) : []), [page, here.loc, collator])
  const withLocation = here.loc.kind === 'recent' || here.loc.kind === 'shared' || here.loc.kind === 'search'
  const folder: DriveFolder | undefined = page?.folder

  const loadMore = () => {
    // Während die erste Seite neu lädt, gehört der Cursor noch zum alten Stand
    if (!page?.next || loadingMore || loading) return
    const from = loads.current
    setLoadingMore(true)
    api
      .listDrive(accountId, here.loc, page.next)
      .then((more) => {
        if (loads.current !== from) return
        const merged = { ...page, items: [...page.items, ...more.items], next: more.next }
        storePage(key, merged)
        setPage(merged)
      })
      .catch((e) => loads.current === from && setNotice({ kind: 'error', text: ipcErrorText(e) }))
      .finally(() => setLoadingMore(false))
  }

  const openEntry = (e: DriveEntry) => {
    if (e.folder) {
      setCrumbs((c) => [...c, { loc: { kind: 'folder', driveId: e.driveId, itemId: e.id }, name: e.name }])
      return
    }
    if (e.package) {
      if (e.webUrl) void api.openExternal(e.webUrl)
      return
    }
    setPreview(e)
  }

  const closePreview = useCallback(() => {
    setPreview(null)
    list.current?.focus()
  }, [])

  const save = useCallback(
    async (e: DriveEntry, mode: 'open' | 'download' | 'saveAs') => {
      setNotice(mode === 'open' ? { kind: 'info', text: t('{name} wird geladen …', { name: e.name }) } : null)
      try {
        const path = await api.openDriveItem(accountId, e.driveId, e.id, mode)
        setNotice(path ? { kind: 'info', text: t('{name} gespeichert', { name: e.name }), path } : null)
      } catch (err) {
        setNotice({ kind: 'error', text: t('{name}: {error}', { name: e.name, error: ipcErrorText(err) }) })
      }
    },
    [accountId]
  )

  const copyLink = (e: DriveEntry) => {
    if (!e.webUrl) return
    void navigator.clipboard.writeText(e.webUrl).then(() => setNotice({ kind: 'info', text: t('Link kopiert') }))
  }

  const upload = async (list: File[]) => {
    if (!folder || list.length === 0) return
    const tooBig = list.filter((f) => f.size > MAX_UPLOAD_BYTES)
    const ok = list.filter((f) => f.size <= MAX_UPLOAD_BYTES)
    if (tooBig.length) setNotice({ kind: 'error', text: t('{files}: Dateien dürfen hier höchstens 250 MB groß sein.', { files: tooBig.map((f) => f.name).join(', ') }) })
    if (!ok.length) return
    setUploading((n) => n + ok.length)
    try {
      const files = await Promise.all(ok.map(async (f) => ({ name: f.name || t('Datei'), contentType: f.type || 'application/octet-stream', data: new Uint8Array(await f.arrayBuffer()) })))
      const n = await api.uploadDriveFiles(accountId, { driveId: folder.driveId, itemId: folder.itemId }, files)
      if (!tooBig.length) setNotice({ kind: 'info', text: tn(n, '{n} Datei hochgeladen', '{n} Dateien hochgeladen') })
      setReload((r) => r + 1)
    } catch (err) {
      setNotice({ kind: 'error', text: t('Hochladen fehlgeschlagen: {error}', { error: ipcErrorText(err) }) })
      setReload((r) => r + 1)
    } finally {
      setUploading((n) => n - ok.length)
    }
  }

  const onKeyDown = (ev: React.KeyboardEvent) => {
    if (!items.length) return
    const i = items.findIndex((x) => rowKey(x) === selected)
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      const next = ev.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1)
      setSelected(rowKey(items[next]))
      document.getElementById(`drive-row-${next}`)?.scrollIntoView({ block: 'nearest' })
    } else if (ev.target !== ev.currentTarget) {
      // Enter und Rücktaste auf einem Knopf in der Liste gehören dem Knopf
      return
    } else if (ev.key === 'Enter' && i >= 0) {
      ev.preventDefault()
      openEntry(items[i])
    } else if (ev.key === 'Backspace' && crumbs.length > 1) {
      ev.preventDefault()
      setCrumbs((c) => c.slice(0, -1))
    }
  }

  const canWrite = !!folder
  const who = here.loc.kind === 'shared' ? t('Freigegeben von') : t('Geändert von')

  return (
    <div className="drive">
      <div className="drive-toolbar">
        <nav className="drive-crumbs" aria-label={t('Pfad')}>
          {crumbs.map((c, i) => (
            <span key={i} className="drive-crumb-wrap">
              {i > 0 && <ChevronRight12Regular className="drive-crumb-sep" />}
              <button className={`drive-crumb ${i === crumbs.length - 1 ? 'current' : ''}`} disabled={i === crumbs.length - 1} onClick={() => setCrumbs((cur) => cur.slice(0, i + 1))}>
                {c.name}
              </button>
            </span>
          ))}
        </nav>
        {aside}
        {canWrite && (
          <>
            <Tooltip content={t('Neuer Ordner')} relationship="label">
              <button className="icon-btn" onClick={() => setNewFolder(true)}>
                <FolderAdd20Regular />
              </button>
            </Tooltip>
            <Tooltip content={t('Dateien hochladen')} relationship="label">
              <button className="icon-btn" onClick={() => fileInput.current?.click()}>
                <ArrowUpload20Regular />
              </button>
            </Tooltip>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const list = [...(e.target.files ?? [])]
                e.target.value = ''
                void upload(list)
              }}
            />
          </>
        )}
        {folder?.webUrl && (
          <Tooltip content={t('Im Browser öffnen')} relationship="label">
            <button className="icon-btn" onClick={() => void api.openExternal(folder.webUrl!)}>
              <Open20Regular />
            </button>
          </Tooltip>
        )}
        <Tooltip content={t('Neu laden')} relationship="label">
          <button className="icon-btn" onClick={() => setReload((r) => r + 1)}>
            <ArrowSync20Regular />
          </button>
        </Tooltip>
      </div>
      {(notice || uploading > 0) && (
        <div className={`banner drive-notice ${notice?.kind === 'error' ? 'warn' : ''}`}>
          {uploading > 0 && <Spinner size="extra-tiny" />}
          <span className="grow">{uploading > 0 ? tn(uploading, '{n} Datei wird hochgeladen …', '{n} Dateien werden hochgeladen …') : notice?.text}</span>
          {uploading === 0 && notice?.path && (
            <Button size="small" appearance="subtle" onClick={() => void api.showSavedFile(notice.path!)}>
              {t('Im Ordner zeigen')}
            </Button>
          )}
          {uploading === 0 && (
            <button className="icon-btn small" aria-label={t('Schließen')} onClick={() => setNotice(null)}>
              <Dismiss16Regular />
            </button>
          )}
        </div>
      )}
      <div
        ref={list}
        className={`drive-list ${dropping ? 'drop' : ''}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onDragOver={(e) => {
          if (!canWrite || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setDropping(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
        }}
        onDrop={(e) => {
          setDropping(false)
          if (!canWrite || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          void upload([...e.dataTransfer.files])
        }}
      >
        <div className="drive-row drive-head" role="row">
          <span />
          <span>{t('Name')}</span>
          <span>{t('Geändert')}</span>
          <span>{who}</span>
          <span className="size">{t('Größe')}</span>
          <span />
        </div>
        {loading && !page && (
          <div style={{ padding: 40, display: 'flex', justifyContent: 'center' }}>
            <Spinner size="small" />
          </div>
        )}
        {error && !page && <div className="empty-state">{t('Nicht geladen: {error}', { error })}</div>}
        {error && page && <div className="banner warn drive-notice">{t('Nicht aktualisiert: {error}', { error })}</div>}
        {page && items.length === 0 && (
          <div className="empty-state">
            {here.loc.kind === 'search' ? t('Keine Treffer.') : canWrite ? t('Dieser Ordner ist leer. Zieh Dateien hierher, um sie hochzuladen.') : t('Hier ist nichts.')}
          </div>
        )}
        {items.map((e, i) => {
          const k = rowKey(e)
          return (
            <div
              key={k}
              id={`drive-row-${i}`}
              role="row"
              className={`drive-row ${selected === k ? 'selected' : ''}`}
              onClick={() => setSelected(k)}
              onDoubleClick={() => openEntry(e)}
              title={e.location ? `${e.name}\n${e.location}` : e.name}
            >
              <EntryIcon entry={e} />
              <span className="drive-name">
                <button className="drive-name-btn" onClick={(ev) => (ev.stopPropagation(), setSelected(k), openEntry(e))}>
                  {e.name}
                </button>
                {withLocation && e.location && <span className="drive-loc">{e.location}</span>}
              </span>
              <span className="drive-meta">{e.modified ? listTime(e.modified) : ''}</span>
              <span className="drive-meta">{(here.loc.kind === 'shared' ? e.sharedBy : e.modifiedBy) ?? ''}</span>
              <span className="drive-meta size">{e.folder ? (e.childCount !== undefined ? tn(e.childCount, '{n} Element', '{n} Elemente') : '') : e.size !== undefined ? fileSize(e.size) : ''}</span>
              <span className="drive-actions" onClick={(ev) => ev.stopPropagation()} onDoubleClick={(ev) => ev.stopPropagation()}>
                {!e.folder && !e.package && (
                  <Tooltip content={t('Herunterladen')} relationship="label">
                    <button className="icon-btn" onClick={() => void save(e, 'download')}>
                      <ArrowDownload20Regular />
                    </button>
                  </Tooltip>
                )}
                <Menu positioning="below-end">
                  <MenuTrigger disableButtonEnhancement>
                    <Tooltip content={t('Weitere Aktionen')} relationship="label">
                      <button className="icon-btn" onClick={() => setSelected(k)}>
                        <MoreHorizontal20Regular />
                      </button>
                    </Tooltip>
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      {e.folder && (
                        <MenuItem icon={<FolderOpen20Regular />} onClick={() => openEntry(e)}>
                          {t('Öffnen')}
                        </MenuItem>
                      )}
                      {!e.folder && !e.package && (
                        <MenuItem icon={<Eye20Regular />} onClick={() => setPreview(e)}>
                          {t('Vorschau')}
                        </MenuItem>
                      )}
                      {e.webUrl && (
                        <MenuItem icon={<Open20Regular />} onClick={() => void api.openExternal(e.webUrl!)}>
                          {t('Im Browser öffnen')}
                        </MenuItem>
                      )}
                      {!e.folder && !e.package && (
                        <MenuItem icon={<DocumentCopy20Regular />} onClick={() => void save(e, 'open')}>
                          {t('Kopie mit Standard-App öffnen')}
                        </MenuItem>
                      )}
                      {!e.folder && !e.package && (
                        <MenuItem icon={<ArrowDownload20Regular />} onClick={() => void save(e, 'download')}>
                          {t('Herunterladen')}
                        </MenuItem>
                      )}
                      {!e.folder && !e.package && (
                        <MenuItem icon={<SaveArrowRight20Regular />} onClick={() => void save(e, 'saveAs')}>
                          {t('Speichern unter …')}
                        </MenuItem>
                      )}
                      {e.webUrl && (
                        <MenuItem icon={<Link20Regular />} onClick={() => copyLink(e)}>
                          {t('Link kopieren')}
                        </MenuItem>
                      )}
                    </MenuList>
                  </MenuPopover>
                </Menu>
              </span>
            </div>
          )
        })}
        {page?.next && (
          <div style={{ padding: 12, display: 'flex', justifyContent: 'center' }}>
            <Button size="small" disabled={loadingMore || loading} onClick={loadMore}>
              {loadingMore ? <Spinner size="extra-tiny" /> : t('Mehr laden')}
            </Button>
          </div>
        )}
        {dropping && <div className="drive-drop">{t('Zum Hochladen loslassen')}</div>}
      </div>
      {preview && <FilePreview accountId={accountId} entry={preview} onClose={closePreview} />}
      {newFolder && folder && (
        <NewFolderDialog
          onClose={() => setNewFolder(false)}
          onCreate={async (name) => {
            await api.createDriveFolder(accountId, { driveId: folder.driveId, itemId: folder.itemId }, name)
            setReload((r) => r + 1)
          }}
        />
      )}
    </div>
  )
}

const rowKey = (e: DriveEntry) => `${e.driveId}|${e.id}`

function NewFolderDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string) => Promise<void> }): JSX.Element {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      await onCreate(name.trim())
      onClose()
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{t('Neuer Ordner')}</DialogTitle>
          <DialogContent>
            <Input
              autoFocus
              style={{ width: '100%' }}
              placeholder={t('Name des Ordners')}
              value={name}
              onChange={(_e, d) => setName(d.value)}
              onKeyDown={(e) => e.key === 'Enter' && void submit()}
            />
            {error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 8 }}>{error}</div>}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t('Abbrechen')}
            </Button>
            <Button appearance="primary" disabled={!name.trim() || busy} onClick={() => void submit()}>
              {busy ? <Spinner size="extra-tiny" /> : t('Erstellen')}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
