import type { JSX } from 'react'
import type { ReleaseChanges } from '@shared/types'
import { t } from '@shared/i18n'

// Was das Update ändert, je Release eine Liste, neueste zuerst
export function UpdateChanges({ changes }: { changes: ReleaseChanges[] }): JSX.Element | null {
  if (!changes.length) return null
  return (
    <div className="update-changes">
      {changes.map((c) => (
        <div key={c.version} className="update-changes-release">
          <div className="update-changes-version">{t('Neu in {version}', { version: c.version })}</div>
          <ul>
            {c.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
