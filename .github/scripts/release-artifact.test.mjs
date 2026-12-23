import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const releaseRequire = createRequire(require.resolve('release-it'))
const configRequire = createRequire(releaseRequire.resolve('c12'))
const { parseYAML } = configRequire('confbox/yaml')
const readWorkflow = (name) => parseYAML(readFileSync(`.github/workflows/${name}.yml`, 'utf8'))
const workflow = readWorkflow('publish')
const verifyArtifact = workflow.jobs.npm.steps.find((step) => step.id === 'verify-artifact').run

test('the npm job requires a fresh dispatch to recheck the selected channel', () => {
  const guard = workflow.jobs.npm.steps.find((step) => step.id === 'fresh-dispatch').run
  for (const [attempt, expected] of [['1', 0], ['2', 1]]) {
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', guard], {
      env: { ...process.env, GITHUB_RUN_ATTEMPT: attempt }, encoding: 'utf8',
    })
    assert.equal(result.status, expected, result.stderr)
  }
})

test('GitHub release recovery finalizes drafts and restores notes when available', () => {
  const publish = workflow.jobs['github-release'].steps.find((step) => step.name === 'Publish notes for the verified tag').run
  const repair = readWorkflow('retry-publish').jobs.repair.steps.find((step) => step.name === 'Repair GitHub release notes').run
  const exceptional = readWorkflow('republish').jobs.republish.steps.find((step) => step.name === 'Move the existing tag and update its GitHub release').run
  const source = '1'.repeat(40)
  const tag = 'v4.0.1'
  const ghFixture = `
    gh() {
      case "$1 $2" in
        'api repos/oorabona/vitest-monocart-coverage/commits/v4.0.1') printf '%s\\n' "$RELEASE_SHA" ;;
        'release view')
          if [[ "$TEST_RELEASE" == absent ]]; then return 1; fi
          printf '%s\\n' "$TEST_RELEASE"
          ;;
        'release edit'|'release create') printf '%s\\0' "$@" ;;
        *) return 42 ;;
      esac
    }
    git() {
      case "$1" in config|tag|push) return 0 ;; *) return 42 ;; esac
    }
  `
  for (const [command, release, hasNotes, prerelease, latest, args] of [
    [publish, 'true', 'true', 'false', 'true', ['edit', tag, '--draft=false', '--prerelease=false', '--latest=true', '--notes-file', '/tmp/package/release-notes.md']],
    [publish, 'true', 'false', 'false', 'false', ['edit', tag, '--draft=false', '--prerelease=false', '--latest=false']],
    [publish, 'false', 'true', 'false', 'false', ['edit', tag, '--draft=false', '--prerelease=false']],
    [repair, 'true', 'false', 'false', 'true', ['edit', tag, '--draft=false', '--prerelease=false', '--latest=true']],
    [repair, 'false', 'true', 'true', 'false', ['edit', tag, '--draft=false', '--prerelease=true', '--notes-file', '/tmp/release-notes.md']],
    [repair, 'absent', 'false', 'false', 'false', ['create', tag, '--verify-tag', '--latest=false', '--prerelease=false', '--title', tag, '--notes-file', '/tmp/release-notes.md']],
    [publish, 'absent', 'true', 'false', 'true', ['create', tag, '--verify-tag', '--latest=true', '--prerelease=false', '--title', tag, '--notes-file', '/tmp/package/release-notes.md']],
    [exceptional, 'absent', 'true', 'false', 'false', ['create', tag, '--verify-tag', '--latest=false', '--title', tag, '--notes-file', '/tmp/release-notes.md', '--prerelease=false']],
  ]) {
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', `${ghFixture}\n${command}`], {
      env: {
        ...process.env,
        GITHUB_REPOSITORY: 'oorabona/vitest-monocart-coverage',
        GITHUB_RUN_ATTEMPT: '1',
        RUNNER_TEMP: '/tmp',
        RELEASE_TAG: tag,
        RELEASE_SHA: source,
        OLD_OBJECT: '2'.repeat(40),
        REASON: 'Recovery fixture',
        GITHUB_LATEST: latest,
        TEST_RELEASE: release,
        HAS_NOTES: hasNotes,
        PRERELEASE: prerelease,
      },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.stdout.split('\0').slice(0, -1), ['release', ...args])
  }
})

test('npm retains a configured channel whose name starts with a dash', () => {
  const result = execFileSync('npm', ['config', 'get', 'tag'], {
    encoding: 'utf8', env: { ...process.env, npm_config_tag: '-candidate' },
  })
  assert.equal(result.trim(), '-candidate')
})

test('the real npm job verifies an archive before publication', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'monocart-release-artifact-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const destination = join(tmp, 'package', 'release-package')
  const archive = join(destination, 'release.tgz')
  mkdirSync(destination, { recursive: true })
  const working = join(tmp, 'fixture')
  mkdirSync(join(working, 'package', 'dist'), { recursive: true })
  const entryPoint = join(working, 'package', 'dist', 'index.js')
  for (const [label, expected, manifest, missingEntry, tampered] of [
    ['expected archive', 0, {}, false, false],
    ['digest mismatch', 1, {}, false, true],
    ['wrong package', 1, { name: 'another-package' }, false, false],
    ['wrong version', 1, { version: '4.0.2' }, false, false],
    ['private package', 1, { private: true }, false, false],
    ['package channel override', 1, { tag: 'latest' }, false, false],
    ['publish configuration channel override', 1, { publishConfig: { tag: 'latest' } }, false, false],
    ['missing entry point', 1, {}, true, false],
  ]) {
    await t.test(label, () => {
      const pkg = { name: '@oorabona/vitest-monocart-coverage', version: '4.0.1', ...manifest }
      writeFileSync(join(working, 'package', 'package.json'), JSON.stringify(pkg))
      if (missingEntry) rmSync(entryPoint)
      else writeFileSync(entryPoint, 'export const fixture = true\n')
      execFileSync('tar', ['-czf', archive, '-C', working, 'package'])
      const digest = createHash('sha256').update(readFileSync(archive)).digest('hex')
      if (tampered) appendFileSync(archive, 'changed')
      const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', verifyArtifact], {
        env: { ...process.env, RUNNER_TEMP: tmp, RELEASE_DIGEST: digest, RELEASE_VERSION: '4.0.1' },
        encoding: 'utf8',
      })
      assert.equal(result.status, expected, result.stderr)
    })
  }
})

test('the pack job refuses an archive without a file the package exposes', async (t) => {
  const check = workflow.jobs.pack.steps.find((step) => step.id === 'package-files').run
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const named = [
    'dist/index.js',
    'dist/index.cjs',
    'dist/index.d.ts',
    'dist/browser.js',
    'dist/browser.d.ts',
    'dist/browser-runtime.js',
    'dist/browser-runtime.d.ts',
    'dist/browser-provider.js',
    'dist/browser-provider.d.ts',
  ]
  const tmp = mkdtempSync(join(tmpdir(), 'monocart-package-files-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  mkdirSync(join(tmp, 'release-package'))
  const working = join(tmp, 'package')
  mkdirSync(join(working, 'dist'), { recursive: true })
  const run = (pkg) => {
    writeFileSync(join(working, 'package.json'), JSON.stringify(pkg))
    execFileSync('tar', ['-czf', join(tmp, 'release-package/release.tgz'), '-C', tmp, 'package'])
    return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', check], {
      env: { ...process.env, RUNNER_TEMP: tmp }, encoding: 'utf8',
    })
  }
  for (const file of named) writeFileSync(join(working, file), '')
  const complete = run(manifest)
  assert.equal(complete.status, 0, complete.stderr)
  for (const file of named) {
    await t.test(`without ${file}`, () => {
      rmSync(join(working, file))
      const result = run(manifest)
      writeFileSync(join(working, file), '')
      assert.equal(result.status, 1)
      assert.equal(result.stderr, `The package does not contain package/${file}.\n`)
    })
  }
  for (const [field, value] of [
    ['main', './dist/absent.js'],
    ['module', './dist/absent.js'],
    ['types', './dist/absent.js'],
    ['exports', { ...manifest.exports, './new': { import: { default: './dist/absent.js' } } }],
  ]) {
    await t.test(`${field} names an absent file`, () => {
      const result = run({ ...manifest, [field]: value })
      assert.equal(result.status, 1)
      assert.equal(result.stderr, 'The package does not contain package/dist/absent.js.\n')
    })
  }
})

test('no build cleans the directory the others write to at the same time', async () => {
  const { default: builds } = await import('../../tsup.config.ts')
  assert.ok(builds.length > 1)
  assert.deepEqual(builds.map(({ outDir, clean }) => ({ outDir, clean })),
    builds.map(() => ({ outDir: 'dist', clean: false })))
})
