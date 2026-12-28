// Eine Mail als eigenes HTML-Dokument für die WebView: ohne Skripte, Formulare und eingebettete Seiten,
// eingebettete Bilder (cid:) als data:-Adressen, Schrift und Abstände wie in Mail auf dem iPhone. Im dunklen
// Modus kehrt sie die Helligkeit der Farben um wie die Electron-App (mail-dark.ts), Bilder bleiben.
// Reine Funktionen, getestet in test/mobile-mail-html.test.ts.
import type { MailMessage } from '@shared/types'
import { darkColor, darkCss } from '../../../../src/renderer/src/lib/mail-dark'

const DROP_WITH_CONTENT = /<(script|style\s+[^>]*type\s*=\s*["']?text\/(?!css)[^>]*|iframe|frame|frameset|object|embed|applet|noscript|template|svg|math|audio|video|form|title)\b[\s\S]*?<\/\1\s*>/gi
const DROP_TAG = /<\/?(script|iframe|frame|frameset|object|embed|applet|form|input|button|select|textarea|base|meta|link|svg|math|audio|video|source|track)\b[^>]*>/gi

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// Klartext-Mail: Zeilen bleiben, Adressen werden Links
export function textToHtml(text: string): string {
  const linked = escapeHtml(text).replace(/\b(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]])/g, '<a href="$1">$1</a>')
  return `<div class="plain">${linked}</div>`
}

// Ereignis-Attribute, javascript:-Links und gefährliche Stile weg. Ein HTML-Parser fehlt in React Native,
// deshalb wird nur entfernt, nie neu zusammengesetzt. Die WebView läuft zudem ohne JavaScript der Mail.
export function sanitizeHtml(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, '')
  let prev = ''
  while (prev !== out) {
    prev = out
    out = out.replace(DROP_WITH_CONTENT, '')
  }
  out = out.replace(DROP_TAG, '')
  out = out.replace(/<([a-z][a-z0-9:-]*)((?:\s+[^\s>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/gi, (all, tag: string, attrs: string, slash: string) => {
    const kept = attrs.replace(/\s+([^\s=>]+)(\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g, (a, name: string, _eq: string, d?: string, s?: string, u?: string) => {
      const n = name.toLowerCase()
      const v = d ?? s ?? u ?? ''
      if (n.startsWith('on') || n === 'srcdoc' || n === 'formaction') return ''
      if ((n === 'href' || n === 'src' || n === 'background' || n === 'action' || n === 'xlink:href') && /^\s*(javascript|vbscript|data:text\/html)/i.test(v)) return ''
      if (n === 'style' && /expression\s*\(|javascript:|behavior\s*:|-moz-binding/i.test(v)) return ''
      return a
    })
    return `<${tag}${kept}${slash ? ' /' : ''}>`
  })
  return out
}

// cid:-Verweise auf eingebettete Bilder
export function inlineImages(html: string, images: Record<string, string>): string {
  return html.replace(/(["'(])cid:([^"')\s]+)/gi, (all, q: string, id: string) => {
    const key = decodeURIComponent(id).replace(/^<|>$/g, '')
    const data = images[key]
    return data ? `${q}${data}` : all
  })
}

// Farben im dunklen Modus: style-Attribute, <style>-Blöcke, bgcolor und <font color>. Eigene Regeln der Mail
// für den dunklen Modus fallen weg: Sie greifen in der WebView, und umgekehrt würden ihre dunklen Farben wieder hell.
export function darkenHtml(html: string): string {
  return html
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, open: string, css: string, close: string) => open + darkCss(css.replace(/prefers-color-scheme\s*:\s*dark/gi, 'prefers-color-scheme: none')) + close)
    .replace(/(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi, (_, pre: string, _q: string, d?: string, s?: string) => {
      const css = darkCss(d ?? s ?? '')
      return d !== undefined ? `${pre}"${css.replace(/"/g, '&quot;')}"` : `${pre}'${css.replace(/'/g, '&#39;')}'`
    })
    .replace(/(\s(?:bgcolor|color)\s*=\s*)("([^"]*)"|'([^']*)'|([#\w]+))/gi, (all, pre: string, _q: string, d?: string, s?: string, u?: string) => {
      const c = darkColor(d ?? s ?? u ?? '')
      return c ? `${pre}"${c}"` : all
    })
}

const CSS = (dark: boolean) => `
:root { color-scheme: ${dark ? 'dark' : 'light'}; }
html, body { margin: 0; padding: 0; background: transparent; }
body { font: -apple-system-body; font-family: -apple-system, system-ui, sans-serif; color: ${dark ? '#f2f2f7' : '#000'}; padding: 4px 16px 24px; overflow-wrap: anywhere; -webkit-text-size-adjust: 100%; }
a { color: ${dark ? '#f0b040' : '#875800'}; }
img { max-width: 100% !important; height: auto !important; }
table { max-width: 100% !important; }
td, th { word-break: normal; }
pre, code { white-space: pre-wrap; font-family: ui-monospace, Menlo, monospace; font-size: 0.9em; }
blockquote { margin: 0 0 0 4px; padding-left: 10px; border-left: 3px solid ${dark ? '#48484a' : '#d1d1d6'}; color: ${dark ? '#aeaeb2' : '#3c3c43'}; }
.plain { white-space: pre-wrap; }
`

// Bilder, Hintergründe oder Schriften aus dem Netz. Wie auf dem Mac erst nach „Bilder anzeigen“: Sonst sieht
// der Absender am Abruf, ob und wann die Mail gelesen wurde.
const REMOTE = /^\s*(?:https?:)?\/\//i

export function hasRemoteContent(html: string): boolean {
  if (/\b(?:src|background)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\//i.test(html)) return true
  // srcset: jede Angabe für sich, mit und ohne Anführungszeichen
  for (const m of html.matchAll(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    if (srcsetUrls(m[1] ?? m[2] ?? m[3] ?? '').some((u) => REMOTE.test(u))) return true
  }
  return false
}

// Adressen in srcset wie im HTML-Standard: bis zum Leerraum (Kommas in Daten-URLs bleiben drin), dann die
// Angabe (2x, 300w) bis zum nächsten Komma
function srcsetUrls(attr: string): string[] {
  // Zeichenreferenzen wie &#32; oder &#x2C; erst auflösen, der Browser sieht sie als Zeichen
  const value = attr.replace(/&#(x[0-9a-f]+|\d+);?/gi, (_, n: string) => {
    const cp = n[0] === 'x' || n[0] === 'X' ? parseInt(n.slice(1), 16) : Number(n)
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
  })
  const out: string[] = []
  let i = 0
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i])) i++
    let j = i
    while (j < value.length && !/\s/.test(value[j])) j++
    const raw = value.slice(i, j)
    const url = raw.replace(/,+$/, '')
    if (url) out.push(url)
    i = j
    if (raw === url) while (i < value.length && value[i] !== ',') i++
  }
  return out
}

export function mailDocument(mail: Pick<MailMessage, 'body' | 'bodyType' | 'inlineImages'>, opts: { dark: boolean; remote?: boolean }): string {
  let body = mail.bodyType === 'text' ? textToHtml(mail.body) : sanitizeHtml(mail.body)
  body = inlineImages(body, mail.inlineImages ?? {})
  if (opts.dark && mail.bodyType !== 'text') body = darkenHtml(body)
  // Ganze Dokumente: nur der Inhalt von <body>, eigene <style>-Blöcke aus <head> bleiben
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(body)?.[1] ?? ''
  const styles = head.match(/<style\b[\s\S]*?<\/style>/gi)?.join('\n') ?? ''
  const inner = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(body)?.[1] ?? body.replace(/<\/?(html|head|body)\b[^>]*>/gi, '')
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: cid:${opts.remote ? ' https: http:' : ''}; style-src 'unsafe-inline'; font-src data:${opts.remote ? ' https:' : ''}; script-src 'none'"><style>${CSS(opts.dark)}</style>${styles}</head><body>${inner}</body></html>`
}

// Skript der App (nicht der Mail): meldet die Höhe, damit die WebView so hoch wird wie die Mail. Breite
// Tabellen verkleinert es auf die Bildschirmbreite wie Mail auf dem iPhone.
export const MEASURE_SCRIPT = `(function () {
  var post = function () {
    var h = Math.ceil(document.documentElement.scrollHeight || document.body.scrollHeight);
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ height: h }));
  };
  var fit = function () {
    var body = document.body; if (!body) return;
    body.style.zoom = '';
    var w = document.documentElement.clientWidth, sw = body.scrollWidth;
    if (sw > w + 2) body.style.zoom = String(Math.max(0.4, w / sw));
    post();
  };
  window.addEventListener('load', fit);
  document.addEventListener('DOMContentLoaded', fit);
  Array.prototype.forEach.call(document.images, function (img) { img.addEventListener('load', fit); });
  if (window.ResizeObserver) new ResizeObserver(post).observe(document.documentElement);
  fit();
})(); true;`
