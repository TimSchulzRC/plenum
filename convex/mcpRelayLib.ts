// Teile des MCP-Vermittlers ohne Convex-Laufzeit, damit `pnpm test` sie direkt prüfen kann.
// Ablauf und Tabellen: convex/mcpRelay.ts.

// Eine Anfrage liegt als Text in einem Dokument (höchstens 1 MiB), Antworten bis INLINE_RESULT_BYTES
// ebenso. Größere schickt das Gerät an eine Aktion, die sie in den Dateispeicher legt. Argumente einer
// Aktion dürfen höchstens 16 MiB groß sein, daher MAX_RESULT_BYTES. Die HTTP-Aktion (64 MiB Speicher)
// hält die Datei einmal ganz.
export const MAX_REQUEST_BYTES = 512 * 1024
export const INLINE_RESULT_BYTES = 800 * 1024
export const MAX_RESULT_BYTES = 15 * 1024 * 1024

// So lange wartet der Server, bis ein Gerät den Aufruf übernimmt. Danach versucht er das nächste.
export const CLAIM_MS = 8_000
// So lange darf ein Aufruf insgesamt dauern, vom Eingang bis zur Antwort
export const CALL_MS = 120_000
// Das Gerät meldet sich so oft, solange es Aufrufe beantwortet
export const HEARTBEAT_MS = 60_000
// Ohne Lebenszeichen in dieser Zeit gilt ein Gerät als nicht erreichbar
export const REACHABLE_MS = 150_000
// Liegen gebliebene Aufrufe und Ergebnisse räumt der Cron nach dieser Zeit weg
export const STALE_MS = 10 * 60_000
// Höchstens so viele Geräte versucht ein Aufruf nacheinander
export const MAX_TRIES = 3

// Das Geheimnis: 32 zufällige Bytes als base64url (43 Zeichen), vom Gerät erzeugt
const SECRET = /^[A-Za-z0-9_-]{40,128}$/
const HASH = /^[0-9a-f]{64}$/

export function isSecret(s: string): boolean {
  return SECRET.test(s)
}

export function isSecretHash(s: string): boolean {
  return HASH.test(s)
}

// Kurze Kennung des Geheimnisses: Damit erkennt ein Gerät, ob es das gültige kennt, ohne es zu senden
export function secretId(hash: string): string {
  return hash.slice(0, 16)
}

// Das Geheimnis steht im Pfad (/mcp/<geheimnis>) oder als „Authorization: Bearer <geheimnis>“ auf /mcp.
// form sagt, wie die Anfrage abgewiesen wird: ohne Geheimnis im Pfad mit 401, sonst mit 404.
export function secretFrom(pathname: string, authorization: string | null): { secret?: string; form: 'path' | 'bearer' } {
  const path = pathname.replace(/\/+$/, '')
  if (path.startsWith('/mcp/')) {
    const s = path.slice(5)
    return { secret: isSecret(s) ? s : undefined, form: 'path' }
  }
  const m = /^bearer\s+(\S+)$/i.exec((authorization ?? '').trim())
  return { secret: m && isSecret(m[1]) ? m[1] : undefined, form: 'bearer' }
}

type RpcId = string | number | null

// IDs der Anfragen, die eine Antwort brauchen (mit method und id). Benachrichtigungen und Antworten des
// Clients brauchen keine, dann antwortet der Server mit 202.
export function requestIds(body: unknown): RpcId[] {
  const list = Array.isArray(body) ? body : [body]
  const ids: RpcId[] = []
  for (const m of list) {
    if (!m || typeof m !== 'object') {
      ids.push(null)
      continue
    }
    const msg = m as { method?: unknown; id?: unknown }
    if (typeof msg.method !== 'string' || msg.id === undefined) continue
    ids.push(typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null)
  }
  return ids
}

export function isInitialize(body: unknown): boolean {
  const list = Array.isArray(body) ? body : [body]
  return list.some((m) => !!m && typeof m === 'object' && (m as { method?: unknown }).method === 'initialize' && (m as { id?: unknown }).id !== undefined)
}

// -32000: Plenum ist nicht erreichbar oder hat nicht geantwortet. Gleiche Form wie eine Antwort des Geräts,
// bei mehreren Anfragen eine Liste.
export const UNAVAILABLE = -32000

export function rpcErrors(body: unknown, code: number, message: string): unknown {
  const errors = requestIds(body).map((id) => ({ jsonrpc: '2.0', id, error: { code, message } }))
  if (!errors.length) return null
  return Array.isArray(body) ? errors : errors[0]
}

export interface DeviceRow {
  deviceId: string
  name: string
  mcpAnswers?: boolean
  mcpSeenAt?: number
  headless?: boolean
}

export function reachable(d: DeviceRow, now: number): boolean {
  return d.mcpAnswers === true && !!d.mcpSeenAt && now - d.mcpSeenAt < REACHABLE_MS
}

// Wer den Aufruf bekommt: erreichbar, Schalter an, noch nicht versucht. Headless-Instanzen zuerst (sie
// laufen durch), dann das Gerät, das zuletzt geantwortet hat (last), sonst das jüngste Lebenszeichen. So
// bleiben die Aufrufe eines Agenten auf einem Gerät: draft_mail findet die Datei, die read_file dort abgelegt hat.
export function pickDevice<T extends DeviceRow>(devices: T[], now: number, exclude: string[] = [], last?: string): T | undefined {
  return devices
    .filter((d) => reachable(d, now) && !exclude.includes(d.deviceId))
    .sort(
      (a, b) =>
        Number(!!b.headless) - Number(!!a.headless) ||
        Number(b.deviceId === last) - Number(a.deviceId === last) ||
        (b.mcpSeenAt ?? 0) - (a.mcpSeenAt ?? 0)
    )[0]
}

// Wartezeit zwischen zwei Blicken auf den Aufruf: erst kurz, dann bis 500 ms, nach 10 s bis 1 s
export function nextDelay(previous: number, elapsed: number): number {
  return Math.min(Math.round(previous * 1.5), elapsed > 10_000 ? 1_000 : 500)
}

export const MESSAGES = {
  noDevice:
    'Kein Plenum-Gerät ist gerade erreichbar. Starte Plenum auf einem Gerät mit diesem Plenum-Konto und schalte dort unter Einstellungen › Claude Code und Codex „Dieses Gerät beantwortet Aufrufe“ ein.',
  noAnswer: (name: string) => `Plenum auf „${name}“ hat den Aufruf nicht angenommen. Ist die App dort noch offen und online?`,
  timeout: (name: string) => `Plenum auf „${name}“ hat nicht innerhalb von ${CALL_MS / 1000} Sekunden geantwortet.`,
  tooLarge: `Die Anfrage ist größer als ${MAX_REQUEST_BYTES / 1024} KB.`
}
