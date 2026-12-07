import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeLines } from '../scripts/release-changes.mjs'

const commit = (subject: string, body = '', author = 'Dev') => ({ hash: '0123456789abcdef', subject, body, author })

test('Release-Notes: ein Punkt je Pull Request mit dessen Titel, ohne Dependabot', () => {
  assert.deepEqual(
    changeLines([
      commit('Merge pull request #111 from owner/t2/sign-in', '\nNever load the Teams web app\n\nmore text'),
      commit('Suggest people while typing attendees (#83)'),
      commit('Bump tar from 7.5.23 to 7.5.24 (#78)', '', 'dependabot[bot]'),
      commit('Merge pull request #2 from owner/dependabot/npm_and_yarn/typescript-7.0.2', 'Bump typescript'),
      commit("Merge branch 'main' into feature"),
      commit('Fix typo in README'),
      commit('Merge pull request #5 from owner/no-body')
    ]),
    [
      '- Never load the Teams web app (#111)',
      '- Suggest people while typing attendees (#83)',
      '- Fix typo in README (0123456)',
      '- Merge pull request #5 from owner/no-body'
    ]
  )
})
