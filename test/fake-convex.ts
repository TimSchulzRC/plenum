// Für die Tests der Geräteseite (MCP von überall, iPhone-App)
import { getFunctionName } from 'convex/server'

type Sub = { name: string; args: unknown; cb: (v: unknown) => void; err: (e: Error) => void; active: boolean }

// Nachgebauter ConvexClient: merkt sich Abos, Mutationen und Aktionen
export class FakeClient {
  subs: Sub[] = []
  calls: { name: string; args: Record<string, unknown> }[] = []
  answers: Record<string, (args: Record<string, unknown>) => unknown> = {}

  onUpdate(ref: unknown, args: unknown, cb: (v: unknown) => void, err: (e: Error) => void) {
    const sub = { name: getFunctionName(ref as never), args, cb, err, active: true }
    this.subs.push(sub)
    return () => {
      sub.active = false
    }
  }

  async mutation(ref: unknown, args: Record<string, unknown>) {
    return this.run(ref, args)
  }

  async action(ref: unknown, args: Record<string, unknown>) {
    return this.run(ref, args)
  }

  connections = 1
  connectionSubs: ((s: { connectionCount: number }) => void)[] = []

  connectionState() {
    return { connectionCount: this.connections }
  }

  subscribeToConnectionState(cb: (s: { connectionCount: number }) => void) {
    this.connectionSubs.push(cb)
    return () => {
      this.connectionSubs = this.connectionSubs.filter((c) => c !== cb)
    }
  }

  reconnect() {
    this.connections++
    for (const cb of this.connectionSubs) cb({ connectionCount: this.connections })
  }

  private run(ref: unknown, args: Record<string, unknown>) {
    const name = getFunctionName(ref as never)
    this.calls.push({ name, args })
    return this.answers[name]?.(args) ?? null
  }

  push(name: string, value: unknown) {
    for (const s of this.subs) if (s.name === name && s.active) s.cb(value)
  }

  active(name: string) {
    return this.subs.some((s) => s.name === name && s.active)
  }

  named(name: string) {
    return this.calls.filter((c) => c.name === name)
  }
}

export const tick = () => new Promise((r) => setTimeout(r, 10))
