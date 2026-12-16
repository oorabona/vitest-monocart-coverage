import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const semver = createRequire(require.resolve('release-it'))('semver')
const presetConfig = require.resolve('@oorabona/release-it-preset/config/default')
const presetScript = resolve(dirname(presetConfig), '../bin/run-script.js')
const [increment, identifier, artifactDirectory] = process.argv.slice(2)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const currentVersion = () => JSON.parse(readFileSync('package.json', 'utf8')).version
const versionHeading = (version) =>
  new RegExp(`^##\\s+\\[?v?${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?(?=\\s|$)`, 'm')

function prepare() {
  if (!['patch', 'minor', 'major', 'prerelease'].includes(increment)) {
    throw new Error('Invalid version increment.')
  }
  if (identifier && increment !== 'prerelease') {
    throw new Error('Select the prerelease increment to use an identifier.')
  }

  const previous = currentVersion()
  const version = semver.inc(previous, increment, identifier || undefined)
  if (!version || !semver.gt(version, previous)) {
    throw new Error('The requested version must be greater than the current version.')
  }

  const base = git('rev-parse', 'HEAD')
  const currentTag = `refs/tags/v${previous}`
  const tagged = spawnSync('git', ['merge-base', '--is-ancestor', `${currentTag}^{commit}`, base])
  if (tagged.status !== 0) {
    throw new Error(`Publish the current version ${previous} before preparing another one.`)
  }

  const changelog = readFileSync('CHANGELOG.md', 'utf8')
  if (versionHeading(version).test(changelog)) {
    throw new Error(`CHANGELOG.md already has a section for ${version}.`)
  }
  const unreleased = /^## \[Unreleased\][^\n]*\n([\s\S]*?)(?=^##\s|^---\s*$|$(?![\s\S]))/m.exec(
    changelog,
  )
  if (!unreleased) throw new Error('CHANGELOG.md must contain an [Unreleased] section.')
  if (!unreleased[1].trim() || unreleased[1].trim() === 'No changes yet.') {
    execFileSync(process.execPath, [presetScript, 'populate-unreleased-changelog'], {
      env: { ...process.env, GIT_CHANGELOG_SINCE: git('rev-parse', `${currentTag}^{commit}`) },
      stdio: 'inherit',
    })
  }
  execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'], {
    stdio: 'inherit',
  })
  execFileSync(process.execPath, [presetScript, 'republish-changelog'], { stdio: 'inherit' })

  if (git('rev-parse', 'HEAD') !== base) throw new Error('Release preparation created a commit.')
  if (currentVersion() !== version || !versionHeading(version).test(readFileSync('CHANGELOG.md', 'utf8'))) {
    throw new Error('The release must update both the version and its changelog notes.')
  }
  const patch = execFileSync('git', ['diff', '--binary', base, '--', 'package.json', 'CHANGELOG.md'])
  writeFileSync(join(artifactDirectory, 'release-base.txt'), `${base}\n`)
  writeFileSync(join(artifactDirectory, 'release.patch'), patch)
}

try {
  prepare()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
