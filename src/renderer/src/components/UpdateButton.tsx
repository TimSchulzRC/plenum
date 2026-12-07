import { Popover, PopoverSurface, PopoverTrigger } from '@fluentui/react-components'
import { ArrowClockwise24Regular, ArrowDownload24Regular, ErrorCircle24Regular } from '@fluentui/react-icons'
import { useState, type CSSProperties } from 'react'
import { t } from '@shared/i18n'
import { api } from '../api'
import { useStore } from '../store'
import { confirmInstall, resolveUpdateAction, showUpdateButton, updateTooltip } from '../update'
import { UpdateChanges } from './UpdateChanges'

// Update-Knopf unten in der App-Leiste. Erscheint nur, wenn es etwas zu tun gibt.
// Beim Überfahren zeigt er, was das Update ändert, wie in T3 Code.
export function UpdateButton(): JSX.Element | null {
  const update = useStore((s) => s.update)
  const inCall = useStore((s) => s.callState !== null)
  const [open, setOpen] = useState(false)
  if (!update || !showUpdateButton(update)) return null

  const action = resolveUpdateAction(update)
  const downloading = update.status === 'downloading'
  const installing = update.status === 'installing'
  const failed = update.status === 'error'
  const percent = update.downloadPercent ?? 0
  const label = updateTooltip(update)

  const Icon = failed ? ErrorCircle24Regular : action === 'install' || installing ? ArrowClockwise24Regular : ArrowDownload24Regular

  const onClick = () => {
    if (action === 'download') void api.downloadUpdate()
    else if (action === 'install' && confirmInstall(update, inCall)) void api.installUpdate()
  }

  return (
    <Popover
      open={open}
      // Ein Klick startet Download oder Installation und soll die Liste nicht wegklappen
      onOpenChange={(e, d) => e.type !== 'click' && setOpen(d.open)}
      openOnHover
      mouseLeaveDelay={200}
      positioning="after"
      withArrow
      // Überfahren darf den Fokus nicht aus dem Eingabefeld holen
      unstable_disableAutoFocus
    >
      <PopoverTrigger disableButtonEnhancement>
        <button
          className={`rail-item rail-update ${failed ? 'failed' : ''}`}
          aria-label={label}
          disabled={downloading || installing}
          onClick={onClick}
          style={downloading ? ({ '--update-progress': `${percent}%` } as CSSProperties) : undefined}
        >
          <Icon />
        </button>
      </PopoverTrigger>
      <PopoverSurface className="update-popover">
        <div className="update-popover-status">{label}</div>
        <UpdateChanges changes={update.changes} />
        {update.releaseUrl && update.changes.length > 0 && (
          <button className="update-popover-link" onClick={() => void api.openExternal(update.releaseUrl!)}>
            {t('Release-Notes auf GitHub')}
          </button>
        )}
      </PopoverSurface>
    </Popover>
  )
}
