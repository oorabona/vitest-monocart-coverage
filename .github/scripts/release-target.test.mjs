import assert from 'node:assert/strict'
import { test } from 'node:test'
import { releaseNotes } from './release-markdown.mjs'
import { planRelease, shouldPromoteGitHubRelease, versionInfo } from './release-target.mjs'

const repository = 'oorabona/vitest-monocart-coverage'
const sha = '1'.repeat(40)
const tagObject = '2'.repeat(40)
const manifest = { name: '@oorabona/vitest-monocart-coverage', version: '4.0.1' }
const ci = { id: 8, head_sha: sha, head_branch: 'main', event: 'push', path: '.github/workflows/ci.yml', conclusion: 'success' }

function fixture(mode = 'new') {
  const gitResults = new Map([
    [`show ${sha}:package.json`, JSON.stringify(manifest)],
    [`show ${sha}^:package.json`, JSON.stringify({ ...manifest, version: '4.0.0' })],
    ['rev-list --first-parent origin/main', `${'3'.repeat(40)}\n${sha}`],
    ['tag --list v4.0.1', ''],
    ['rev-parse --verify refs/tags/v4.0.1', tagObject],
    ['rev-parse --verify refs/tags/v4.0.1^{commit}', sha],
  ])
  const options = {
    mode,
    ref: 'refs/heads/main',
    sha,
    workflowSha: sha,
    requestedTag: 'v4.0.1',
    repository,
    git: (...args) => {
      const command = args.join(' ')
      assert.ok(gitResults.has(command), command)
      return gitResults.get(command)
    },
    api: async (route) => {
      if (route === `/repos/${repository}/actions/runs/8/jobs?filter=latest&per_page=100`) {
        return { jobs: [{ name: 'Build', conclusion: 'success' }] }
      }
      assert.equal(route, `/repos/${repository}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}`)
      return { workflow_runs: [ci] }
    },
    isPublished: async (version) => {
      assert.equal(version, '4.0.1')
      return false
    },
    distTags: async () => ({ latest: '4.0.0' }),
  }
  return { gitResults, options }
}

test('admits a prepared version on main only with exact successful push CI', async () => {
  const { options, gitResults } = fixture()
  assert.deepEqual(await planRelease(options), {
    version: '4.0.1', tag: 'v4.0.1', prerelease: false, distTag: 'latest', sha, existingObject: null, provenance: true,
  })
  await assert.rejects(planRelease({ ...options, distTags: async () => ({ latest: '4.0.2' }) }), /older than npm latest/)
  await assert.rejects(planRelease({ ...options, ref: 'refs/heads/release' }), /from main/)
  await assert.rejects(planRelease({ ...options, ref: 'refs/tags/v4.0.1' }), /from main/)
  await assert.rejects(planRelease({ ...options, sha: '123' }), /complete release commit/)
  await assert.rejects(planRelease({ ...options, api: async () => ({ workflow_runs: [{ ...ci, event: 'pull_request' }] }) }), /no successful main CI/)
  await assert.rejects(planRelease({
    ...options,
    api: async (route) => route.includes('/jobs?') ? { jobs: [{ name: 'Build', conclusion: 'skipped' }] } : { workflow_runs: [ci] },
  }), /did not build/)
  gitResults.set(`show ${sha}^:package.json`, JSON.stringify(manifest))
  await assert.rejects(planRelease(options), /introduces the release version/)
  gitResults.set('rev-list --first-parent origin/main', '3'.repeat(40))
  await assert.rejects(planRelease(options), /first-parent history/)
})

test('existing lightweight and annotated tags never authorize a new tag', async () => {
  for (const rawTag of [sha, tagObject]) {
    const { options, gitResults } = fixture()
    gitResults.set('tag --list v4.0.1', 'v4.0.1')
    gitResults.set('rev-parse --verify refs/tags/v4.0.1', rawTag)
    await assert.rejects(planRelease(options), /Tag already exists at this commit/)
    gitResults.set('rev-parse --verify refs/tags/v4.0.1^{commit}', '9'.repeat(40))
    await assert.rejects(planRelease(options), /Tag already points elsewhere/)
  }
})

test('npm retry uses a tested tag commit and rejects an already published version', async () => {
  const { options, gitResults } = fixture('retry')
  assert.equal((await planRelease(options)).sha, sha)
  assert.equal((await planRelease({ ...options, distTags: async () => ({ latest: '4.0.2' }) })).distTag, 'recovered-v4.0.1')
  assert.equal((await planRelease({ ...options, workflowSha: '3'.repeat(40) })).provenance, false)
  await assert.rejects(planRelease({ ...options, sha: '3'.repeat(40) }), /does not point to the requested commit/)
  await assert.rejects(planRelease({ ...options, isPublished: async () => true }), /already on npm/)
  await assert.rejects(planRelease({ ...options, api: async () => ({ workflow_runs: [] }) }), /no successful main CI/)
  gitResults.delete('rev-parse --verify refs/tags/v4.0.1^{commit}')
  await assert.rejects(planRelease(options), /refs\/tags\/v4\.0\.1/)
})

test('preserves both active and recovery channels when retrying older prereleases', async () => {
  const { options, gitResults } = fixture('retry')
  options.requestedTag = 'v4.0.1-rc.0'
  options.isPublished = async () => false
  gitResults.set('rev-parse --verify refs/tags/v4.0.1-rc.0', tagObject)
  gitResults.set('rev-parse --verify refs/tags/v4.0.1-rc.0^{commit}', sha)
  gitResults.set(`show ${sha}:package.json`, JSON.stringify({ ...manifest, version: '4.0.1-rc.0' }))

  assert.equal((await planRelease({ ...options, distTags: async () => ({ rc: '4.0.0-rc.1' }) })).distTag, 'rc')
  assert.equal((await planRelease({
    ...options,
    distTags: async () => ({ rc: '4.0.1-rc.1', recovered: '4.0.0-recovered.1' }),
  })).distTag, 'recovered-v4.0.1-rc.0')
  await assert.rejects(planRelease({
    ...options,
    distTags: async () => ({ rc: '4.0.1-rc.1', 'recovered-v4.0.1-rc.0': '4.0.1-rc.1' }),
  }), /recovery channel.*already exists/)
})

test('only a current stable publication or repair may become GitHub Latest', async () => {
  const release = versionInfo('4.0.1')
  assert.equal(await shouldPromoteGitHubRelease(release, 'retry', async () => 'v4.0.0'), true)
  assert.equal(await shouldPromoteGitHubRelease(release, 'github-only', async () => 'v4.0.0'), true)
  assert.equal(await shouldPromoteGitHubRelease(release, 'github-only', async () => 'v4.0.2'), false)
  assert.equal(await shouldPromoteGitHubRelease(release, 'github-only', async () => null), true)
  const denied = async () => { throw new Error('Unexpected request for GitHub Latest') }
  assert.equal(await shouldPromoteGitHubRelease({ ...release, distTag: 'recovered-v4.0.1' }, 'retry', denied), false)
  assert.equal(await shouldPromoteGitHubRelease(versionInfo('4.0.2-rc.1'), 'retry', denied), false)
})

test('historical GitHub repair cannot ask for npm credentials or a CI fallback', async () => {
  const { options } = fixture('github-only')
  const denied = async () => { throw new Error('Unexpected external request') }
  const plan = await planRelease({ ...options, isPublished: denied, api: denied, distTags: denied })
  assert.equal(plan.tag, 'v4.0.1')
  assert.equal(plan.existingObject, tagObject)
})

test('exceptional recovery refuses a missing or invalid tag and requires a tested target', async () => {
  const { options, gitResults } = fixture('exceptional')
  assert.equal((await planRelease(options)).existingObject, tagObject)
  await assert.rejects(planRelease({ ...options, sha: 'short' }), /complete release commit/)
  await assert.rejects(planRelease({ ...options, api: async () => ({ workflow_runs: [] }) }), /no successful main CI/)
  gitResults.set(`show ${sha}:package.json`, JSON.stringify({ ...manifest, version: '4.0.2' }))
  await assert.rejects(planRelease(options), /tag version does not match/)
  gitResults.set(`show ${sha}:package.json`, JSON.stringify(manifest))
  gitResults.set('rev-list --first-parent origin/main', '3'.repeat(40))
  await assert.rejects(planRelease(options), /first-parent history/)
  gitResults.delete('rev-parse --verify refs/tags/v4.0.1^{commit}')
  await assert.rejects(planRelease(options), /refs\/tags\/v4\.0\.1/)
})

test('prereleases select a non-latest npm tag and release notes are version-specific', () => {
  assert.equal(versionInfo('4.0.1-rc.0').distTag, 'rc')
  assert.equal(versionInfo('4.0.1-0').distTag, 'next')
  assert.equal(versionInfo('4.0.1-latest.0').distTag, 'next')
  assert.equal(versionInfo('4.0.1-v1.0').distTag, 'next')
  assert.equal(versionInfo('4.0.1-x.0').distTag, 'next')
  assert.equal(versionInfo('4.0.1-v8engine.0').distTag, 'v8engine')
  assert.equal(versionInfo('4.0.1-123beta.0').distTag, '123beta')
  assert.equal(versionInfo('4.0.1-RC.0').distTag, 'RC')
  assert.equal(versionInfo('4.0.1--candidate.0').distTag, '-candidate')
  assert.equal(releaseNotes('## [4.0.1] - date\n\n- Fix\n\n## [4.0.0]\n\nOld', '4.0.1'), '- Fix')
  assert.equal(
    releaseNotes('## [4.0.1]\n\n```markdown\n## Example\n```\n\nStill in the notes.\n\n## [4.0.0]\n', '4.0.1'),
    '```markdown\n## Example\n```\n\nStill in the notes.',
  )
  assert.equal(releaseNotes('## [4.0.1]\n\n- [Fix]\n\n## [4.0.0]\n\n[Fix]: https://example.com/fix', '4.0.1'),
    '- [Fix]\n\n[Fix]: https://example.com/fix')
  assert.equal(releaseNotes('[Fix]: https://example.com/fix\n\n   ## [4.0.1]\n\n[fix]\n\n  ## [4.0.0]\n\nOld notes', '4.0.1'),
    '[Fix]: https://example.com/fix\n\n[fix]')
})

test('release notes retain reference destinations, continuation titles and Markdown block boundaries', () => {
  assert.equal(releaseNotes(
    'Outside paragraph.\n[guide]: /inert\n\n## [4.0.1]\n\n[Guide]\n\n## [4.0.0]\n\n[guide]: /valid',
    '4.0.1',
  ), '[Guide]\n\n[guide]: /valid')
  assert.equal(releaseNotes(
    '[release guide]:\n  </first>\n  "The original guide"\n\n## [4.0.1]\n\n[Release  guide]\n\n[release guide]: /duplicate',
    '4.0.1',
  ), '[release guide]:\n  </first>\n  "The original guide"\n\n[Release  guide]\n\n[release guide]: /duplicate')
  const notes = 'First.\n\n<!--\n  ## Example in a comment\n-->\n\n```markdown\n<!--\n```\n\nLast.'
  assert.equal(releaseNotes(`## [4.0.1]\n\n${notes}\n\n  ## [4.0.0]\n\nOld.`, '4.0.1'), notes)
  assert.equal(releaseNotes('## [4.0.1]\n\n    An indented example.\n\n## [4.0.0]\n', '4.0.1'), '    An indented example.')
})
