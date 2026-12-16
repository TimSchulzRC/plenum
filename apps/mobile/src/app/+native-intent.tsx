// Links von außen (plenum://chat/<konto>/<chat>, plenum://mail, …) auf die Pfade der App
import { linkPath } from '../logic/routes'

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    return linkPath(path)
  } catch {
    return '/'
  }
}
