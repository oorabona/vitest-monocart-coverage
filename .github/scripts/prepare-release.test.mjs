import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = resolve(process.cwd())
const script = fileURLToPath(new URL('./prepare-release.mjs', import.meta.url))
const base = '4383986dda857c28f82cbb881c0b5bf76de4cca1'
const releaseFiles = ['CHANGELOG.md', 'package.json']

test('prepares the requested version and a reversible patch without creating commits or tags', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'prepare-monocart-release-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const repo = join(tmp, 'repo')
  const env = { ...process.env }
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'NODE_AUTH_TOKEN', 'NPM_TOKEN']) delete env[name]
  // Versions released after the base commit must not change what these cases can prepare.
  const origin = join(tmp, 'origin.git')
  execFileSync('git', ['clone', '--quiet', '--shared', '--bare', source, origin], { env })
  const originGit = (...args) => execFileSync('git', args, { cwd: origin, env, encoding: 'utf8' }).trim()
  if (!originGit('tag', '--list', 'v4.0.0')) {
    originGit('fetch', '--quiet', 'https://github.com/oorabona/vitest-monocart-coverage.git', 'tag', 'v4.0.0')
  }
  originGit('update-ref', 'refs/tags/v4.1.0', 'HEAD')
  for (const tag of originGit('tag', '--no-merged', base).split('\n').filter(Boolean)) {
    originGit('update-ref', '-d', `refs/tags/${tag}`)
  }
  execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', origin, repo], { env })
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
  git('switch', '--quiet', '--force-create', 'main', base)
  symlinkSync(join(source, 'node_modules'), join(repo, 'node_modules'), 'dir')
  const gitState = () => git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags')
  const originalRefs = gitState()

  for (const [type, identifier, expected] of [
    ['patch', '', '4.0.1'],
    ['minor', '', '4.1.0'],
    ['major', '', '5.0.0'],
    ['prerelease', '', '4.0.1-0'],
    ['prerelease', 'rc', '4.0.1-rc.0'],
    ['prerelease', '0', '4.0.1-0.0'],
  ]) {
    await t.test(`${type} ${identifier} prepares ${expected}`.replace('  ', ' '), () => {
      git('restore', '--source', base, '--', ...releaseFiles)
      const artifacts = join(tmp, expected)
      mkdirSync(artifacts)
      execFileSync(process.execPath, [script, type, identifier, artifacts], { cwd: repo, env, stdio: 'pipe' })
      const patch = join(artifacts, 'release.patch')
      assert.equal(readFileSync(join(artifacts, 'release-base.txt'), 'utf8').trim(), base)
      assert.equal(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version, expected)
      assert.ok(readFileSync(join(repo, 'CHANGELOG.md'), 'utf8').includes(`## [${expected}]`))
      assert.deepEqual(git('diff', '--name-only', 'HEAD').split('\n'), releaseFiles)
      assert.equal(git('rev-parse', 'HEAD'), base)
      assert.equal(gitState(), originalRefs)
      assert.deepEqual(git('apply', '--numstat', patch).split('\n').map((line) => line.split('\t').at(-1)), releaseFiles)
      git('apply', '--reverse', '--check', patch)
    })
  }

  for (const [type, identifier, expected] of [
    ['unknown', '', 'Invalid version increment.'],
    ['patch', 'rc', 'Select the prerelease increment to use an identifier.'],
  ]) {
    await t.test(`rejects ${type} ${identifier} without an artifact`.replace('  ', ' '), () => {
      git('restore', '--source', base, '--', ...releaseFiles)
      const artifacts = join(tmp, `invalid-${type}`)
      mkdirSync(artifacts)
      const run = spawnSync(process.execPath, [script, type, identifier, artifacts], {
        cwd: repo,
        env,
        encoding: 'utf8',
      })
      assert.equal(run.status, 1)
      assert.ok(run.stderr.includes(expected))
      assert.deepEqual(readdirSync(artifacts), [])
      assert.equal(git('diff', '--name-only', 'HEAD'), '')
      assert.equal(gitState(), originalRefs)
    })
  }

  await t.test('preserves the manually prepared notes in the next release', () => {
    git('restore', '--source', base, '--', ...releaseFiles)
    const changelogPath = join(repo, 'CHANGELOG.md')
    const notes = '    Preserve the leading indentation\n\n### Fixed\n\n- Leave $$$$ and $& as written.\n\n<!--\n  ## [4.0.1]\nA heading in an HTML comment\n-->\n\n---\n\n```markdown\n<!-- literal comment opener -->\n## [4.0.1]\nA heading in a code sample\n```\n\n[4.0.1]: https://example.invalid/old\n\nKeep the rest of the notes.'
    const original = readFileSync(changelogPath, 'utf8')
    writeFileSync(changelogPath, original.replace('## [Unreleased]', () => `\`\`\`inline\`\`\`\n\n## [Unreleased] ##\n\n${notes}`) +
      '\n## [Old example]\n\n```markdown\n## [4.0.1]\n```\n')
    const artifacts = join(tmp, 'manual-notes')
    mkdirSync(artifacts)
    execFileSync(process.execPath, [script, 'patch', '', artifacts], { cwd: repo, env, stdio: 'pipe' })
    const changelog = readFileSync(changelogPath, 'utf8')
    const chapter = '## [4.0.1](https://github.com/oorabona/vitest-monocart-coverage/releases/tag/v4.0.1) - '
    assert.ok(changelog.includes(chapter))
    assert.ok(changelog.slice(changelog.indexOf(chapter)).includes(notes))
    assert.equal(gitState(), originalRefs)
  })

  for (const [previous, type, identifier, expected] of [
    ['4.0.1', 'patch', '', 'The current version 4.0.1 needs its tag'],
    ['4.0.1-rc.0', 'prerelease', 'beta', 'must be greater than the current version'],
  ]) {
    await t.test(`refuses ${type} after ${previous}`, () => {
      git('restore', '--source', base, '--', ...releaseFiles)
      const packagePath = join(repo, 'package.json')
      const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
      writeFileSync(packagePath, JSON.stringify({ ...pkg, version: previous }, null, 2))
      const artifacts = join(tmp, `invalid-${previous}`)
      mkdirSync(artifacts)
      const run = spawnSync(process.execPath, [script, type, identifier, artifacts], {
        cwd: repo, env, encoding: 'utf8',
      })
      assert.equal(run.status, 1)
      assert.ok(run.stderr.includes(expected))
      assert.deepEqual(readdirSync(artifacts), [])
      assert.equal(gitState(), originalRefs)
    })
  }

  await t.test('refuses to replace an already documented version', () => {
    git('restore', '--source', base, '--', ...releaseFiles)
    const changelogPath = join(repo, 'CHANGELOG.md')
    writeFileSync(changelogPath, `${readFileSync(changelogPath, 'utf8')}\n## [4.0.1] - 2026-12-16\n\nExisting notes.\n`)
    const artifacts = join(tmp, 'existing-version')
    mkdirSync(artifacts)
    const run = spawnSync(process.execPath, [script, 'patch', '', artifacts], {
      cwd: repo, env, encoding: 'utf8',
    })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /already has a section for 4\.0\.1/)
    assert.deepEqual(readdirSync(artifacts), [])
    assert.equal(gitState(), originalRefs)
  })

  await t.test('refuses a target tag even without a target changelog section', () => {
    git('restore', '--source', base, '--', ...releaseFiles)
    const packagePath = join(repo, 'package.json')
    const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
    writeFileSync(packagePath, JSON.stringify({ ...pkg, version: '3.0.0' }, null, 2))
    const changelogPath = join(repo, 'CHANGELOG.md')
    writeFileSync(changelogPath, readFileSync(changelogPath, 'utf8').replace(/^## \[3\.0\.1\].*$/m, '## [Earlier release]'))
    const artifacts = join(tmp, 'existing-target-tag')
    mkdirSync(artifacts)
    const run = spawnSync(process.execPath, [script, 'patch', '', artifacts], {
      cwd: repo, env, encoding: 'utf8',
    })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /target tag v3\.0\.1 already exists/)
    assert.deepEqual(readdirSync(artifacts), [])
    assert.equal(gitState(), originalRefs)
  })

  await t.test('refuses a target tag visible only on the clone origin', () => {
    assert.ok(git('ls-remote', '--refs', 'origin', 'refs/tags/v3.0.1'))
    git('update-ref', '-d', 'refs/tags/v3.0.1')
    const remoteOnlyRefs = gitState()
    const artifacts = join(tmp, 'remote-target-tag')
    mkdirSync(artifacts)
    const run = spawnSync(process.execPath, [script, 'patch', '', artifacts], {
      cwd: repo, env, encoding: 'utf8',
    })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /target tag v3\.0\.1 already exists on origin/)
    assert.deepEqual(readdirSync(artifacts), [])
    assert.equal(gitState(), remoteOnlyRefs)
  })
})
