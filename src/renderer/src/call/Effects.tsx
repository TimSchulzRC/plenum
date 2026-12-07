import { useEffect, useState, type JSX, type KeyboardEvent } from 'react'
import { Menu, MenuDivider, MenuGroup, MenuGroupHeader, MenuItemCheckbox, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, MenuItem, Slider, Spinner } from '@fluentui/react-components'
import { ChevronDown16Regular, Speaker020Regular, Speaker220Regular } from '@fluentui/react-icons'
import type { CallDevices } from '@shared/types'
import { msg, t } from '@shared/i18n'
import { api } from '../api'

const LABELS = { video: msg('Videooptionen'), mic: msg('Mikrofonoptionen'), speaker: msg('Lautsprecheroptionen') }

// Tab schließt ein Fluent-Menü. Zwischen Regler und Geräteliste soll es stattdessen wechseln.
function tabTo(e: KeyboardEvent<HTMLElement>, back: boolean, selector: string): void {
  if (e.key !== 'Tab' || e.shiftKey !== back) return
  const target = e.currentTarget.closest('.fui-MenuPopover')?.querySelector<HTMLElement>(selector)
  if (!target) return
  e.preventDefault()
  e.stopPropagation()
  target.focus()
}

// Lautstärke des Anrufs, schickt jede Änderung sofort, damit man sie beim Ziehen hört
function VolumeSlider({ volume }: { volume: number }): JSX.Element {
  const [value, setValue] = useState(volume)
  useEffect(() => setValue(volume), [volume])
  return (
    <div className="cw-volume" onKeyDown={(e) => tabTo(e, false, '[role="menuitemradio"]')}>
      <span className="cw-volume-head">{t('Lautstärke')}</span>
      <div className="cw-volume-row">
        {value === 0 ? <Speaker020Regular /> : <Speaker220Regular />}
        <Slider
          className="cw-volume-slider"
          min={0}
          max={100}
          step={5}
          value={value}
          aria-label={t('Lautstärke')}
          aria-valuetext={`${value} %`}
          onChange={(_e, d) => {
            setValue(d.value)
            void api.setCallSound({ volume: d.value })
          }}
        />
        <span className="cw-volume-value">{value} %</span>
      </div>
    </div>
  )
}

// Pfeil neben Kamera, Mikrofon bzw. Ton mit Geräteauswahl wie in Teams
export function DeviceChevron({ kind, volume, disabled }: { kind: 'video' | 'mic' | 'speaker'; volume?: number; disabled?: boolean }): JSX.Element {
  const [devices, setDevices] = useState<CallDevices | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setDevices(null)
    void api
      .getCallDevices()
      .then(setDevices)
      .catch(() => setDevices({ cameras: [], mics: [], speakers: [] }))
  }, [open])

  // Haken sofort setzen, das Medienfenster braucht für ein neues Mikrofon einen Moment. Scheitert der
  // Wechsel, zeigt das nächste Öffnen wieder das Gerät, das wirklich läuft.
  const select = (k: 'camera' | 'mic' | 'speaker' | 'noise', id: string) => {
    if (k === 'noise') setDevices((d) => d && { ...d, noiseSuppression: !d.noiseSuppression })
    void api
      .setCallDevice(k, id)
      .catch(() => undefined)
      .finally(() => setOpen(false))
  }

  const checked: Record<string, string[]> = {}
  if (devices) {
    checked.camera = devices.cameras.filter((d) => d.selected).map((d) => d.id)
    checked.mic = devices.mics.filter((d) => d.selected).map((d) => d.id)
    checked.speaker = devices.speakers.filter((d) => d.selected).map((d) => d.id)
    checked.noise = devices.noiseSuppression ? ['on'] : []
  }

  return (
    <Menu open={open} onOpenChange={(_e, d) => setOpen(d.open)} checkedValues={checked} positioning="below-end">
      <MenuTrigger disableButtonEnhancement>
        <button className="cw-chevron" disabled={disabled} aria-label={t(LABELS[kind])}>
          <ChevronDown16Regular />
        </button>
      </MenuTrigger>
      <MenuPopover style={{ minWidth: 300 }}>
        {kind === 'speaker' && volume !== undefined && <VolumeSlider volume={volume} />}
        <MenuList onKeyDown={kind === 'speaker' ? (e) => tabTo(e, true, '.cw-volume-slider input') : undefined}>
          {!devices && (
            <div style={{ padding: 16, display: 'flex', justifyContent: 'center' }}>
              <Spinner size="tiny" />
            </div>
          )}
          {devices && kind === 'video' && (
            <MenuGroup>
              <MenuGroupHeader>{t('Kamera')}</MenuGroupHeader>
              {devices.cameras.length === 0 && <MenuItem disabled>{t('Keine Kamera gefunden')}</MenuItem>}
              {devices.cameras.map((c) => (
                <MenuItemRadio key={c.id} name="camera" value={c.id} onClick={() => select('camera', c.id)}>
                  {c.label}
                </MenuItemRadio>
              ))}
            </MenuGroup>
          )}
          {devices && kind === 'speaker' && (
            <MenuGroup>
              <MenuGroupHeader>{t('Lautsprecher')}</MenuGroupHeader>
              {devices.speakers.length === 0 && <MenuItem disabled>{t('Kein Lautsprecher gefunden')}</MenuItem>}
              {devices.speakers.map((c) => (
                <MenuItemRadio key={c.id} name="speaker" value={c.id} onClick={() => select('speaker', c.id)}>
                  {c.label}
                </MenuItemRadio>
              ))}
            </MenuGroup>
          )}
          {devices && kind === 'mic' && (
            <>
              <MenuGroup>
                <MenuGroupHeader>{t('Mikrofon')}</MenuGroupHeader>
                {devices.mics.length === 0 && <MenuItem disabled>{t('Kein Mikrofon gefunden')}</MenuItem>}
                {devices.mics.map((c) => (
                  <MenuItemRadio key={c.id} name="mic" value={c.id} onClick={() => select('mic', c.id)}>
                    {c.label}
                  </MenuItemRadio>
                ))}
              </MenuGroup>
              {devices.noiseSuppression !== undefined && (
                <>
                  <MenuDivider />
                  <MenuItemCheckbox name="noise" value="on" onClick={() => select('noise', 'toggle')}>
                    {t('Rauschunterdrückung')}
                  </MenuItemCheckbox>
                </>
              )}
            </>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}
