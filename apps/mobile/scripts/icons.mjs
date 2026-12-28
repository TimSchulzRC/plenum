// App-Icon und Startbild der iPhone-App, aus derselben Marke wie scripts/icons.mjs (Stable).
// iOS rundet die Ecken selbst und will ein volles Quadrat ohne Transparenz. Dunkel und getönt haben
// einen transparenten Grund, den Verlauf dahinter legt iOS selbst.
//
// Aufruf: pnpm --filter @plenum/mobile run icons. Schreibt assets/icon*.png und assets/splash*.png.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const out = join(dirname(fileURLToPath(import.meta.url)), '../assets')

// Wie in scripts/icons.mjs: Scheibe um (506, 506), der Punkt sitzt unter 45° auf ihrem Rand
const CX = 506
const CY = 506
const R = 208
const DOT = 72
const GAP = 44
const DX = +(CX + R * Math.SQRT1_2).toFixed(2)
const DY = DX

const AMBER = ['#F6B93E', '#E0940F']
const DARK_MARK = ['#FFFFFF', '#D8D8D8']
const LIGHT_MARK = ['#4A4A4A', '#111111']
const GRAY = ['#FFFFFF', '#BFBFBF']

const gradient = (id, [a, b], x2 = 1, y2 = 1) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`

// viewBox: Der Körper des Mac-Icons (100 bis 924) füllt das Quadrat
function icon({ tile, mark, dot, shadow = 0.17 }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824" width="1024" height="1024">
<defs>
<filter id="msh" color-interpolation-filters="sRGB" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="19" stdDeviation="19" flood-color="#000" flood-opacity="${shadow}"/></filter>
${tile ? gradient('tile', tile, 0.7) : ''}${gradient('mark', mark, 0.6)}${gradient('dot', dot)}
<mask id="cut"><rect width="1024" height="1024" fill="#fff"/><circle cx="${DX}" cy="${DY}" r="${DOT + GAP}" fill="#000"/></mask>
</defs>
${tile ? '<rect x="100" y="100" width="824" height="824" fill="url(#tile)"/>' : ''}
<g filter="url(#msh)"><circle cx="${CX}" cy="${CY}" r="${R}" fill="url(#mark)" mask="url(#cut)"/>
<circle cx="${DX}" cy="${DY}" r="${DOT}" fill="url(#dot)"/></g>
</svg>
`
}

const png = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()

writeFileSync(join(out, 'icon.png'), png(icon({ tile: ['#FDFCFA', '#EEEAE2'], mark: LIGHT_MARK, dot: AMBER }), 1024))
writeFileSync(join(out, 'icon-dark.png'), png(icon({ mark: DARK_MARK, dot: AMBER, shadow: 0.35 }), 1024))
writeFileSync(join(out, 'icon-tinted.png'), png(icon({ mark: GRAY, dot: GRAY, shadow: 0 }), 1024))
// Startbild: nur die Marke, der Grund kommt aus app.config.ts
writeFileSync(join(out, 'splash.png'), png(icon({ mark: LIGHT_MARK, dot: AMBER }), 512))
writeFileSync(join(out, 'splash-dark.png'), png(icon({ mark: DARK_MARK, dot: AMBER, shadow: 0.35 }), 512))
console.log('Icons geschrieben: apps/mobile/assets/icon.png, icon-dark.png, icon-tinted.png, splash.png, splash-dark.png')
