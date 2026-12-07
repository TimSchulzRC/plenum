// Listet für die Release-Notes, was seit dem letzten Release dazukam: ein Punkt je Pull Request
// mit dessen Titel, dazu direkte Commits auf main. Die einzelnen Commits eines Pull Requests
// (Zwischenstände, Review-Nachbesserungen) bleiben draußen, ebenso Dependabot.
// Die App zeigt diese Punkte beim Update-Knopf (src/main/update/releases.ts).
//
//   node scripts/release-changes.mjs <von-tag> <bis-commit>
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const FIELD = '\x1f'
const RECORD = '\x1e'

// commits: { hash, subject, body, author } in der Reihenfolge von git log (neueste zuerst)
export function changeLines(commits) {
  const lines = []
  for (const c of commits) {
    if (/dependabot/i.test(c.author)) continue
    const merge = /^Merge pull request #(\d+) from (\S+)/.exec(c.subject)
    if (merge) {
      if (/(^|\/)dependabot\//.test(merge[2])) continue
      const title = c.body.split('\n').map((l) => l.trim()).find(Boolean)
      lines.push(title ? `- ${title} (#${merge[1]})` : `- ${c.subject}`)
    } else if (!/^Merge /.test(c.subject)) {
      // Squash-Merges tragen die PR-Nummer schon im Titel
      lines.push(/\(#\d+\)$/.test(c.subject) ? `- ${c.subject}` : `- ${c.subject} (${c.hash.slice(0, 7)})`)
    }
  }
  return lines
}

export function readCommits(range) {
  const out = execFileSync('git', ['log', '--first-parent', `--format=%H${FIELD}%s${FIELD}%b${FIELD}%an${RECORD}`, range], { encoding: 'utf8' })
  return out
    .split(RECORD)
    .map((r) => r.replace(/^\n/, ''))
    .filter(Boolean)
    .map((r) => {
      const [hash, subject, body, author] = r.split(FIELD)
      return { hash, subject, body, author }
    })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [from, to] = process.argv.slice(2)
  if (!from || !to) {
    console.error('Aufruf: node scripts/release-changes.mjs <von-tag> <bis-commit>')
    process.exit(1)
  }
  const lines = changeLines(readCommits(`${from}..${to}`))
  console.log(lines.length ? lines.join('\n') : '- Keine Änderungen für Nutzer')
}
