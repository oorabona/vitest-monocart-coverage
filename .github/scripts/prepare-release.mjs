import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const semver = createRequire(require.resolve('release-it'))('semver')
const presetConfig = require.resolve('@oorabona/release-it-preset/config/default')
const presetScript = resolve(dirname(presetConfig), '../bin/run-script.js')
const [increment = 'patch', identifier = '', requestedDirectory] = process.argv.slice(2)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const readManifest = () => JSON.parse(readFileSync('package.json', 'utf8'))
const versionHeading = (version) =>
  new RegExp(`^\\[?v?${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?(?=[\\s(]|$)`)

function versionHeadings(lines) {
  const headings = []
  let fence
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined
      }
    } else if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1]
    } else {
      const heading = /^ {0,3}##[ \t]+(.*)$/.exec(line)
      if (heading) headings.push({ index, text: heading[1].replace(/[ \t]+#+[ \t]*$/, '').trim() })
    }
  }
  return headings
}

function prepare() {
  if (!['patch', 'minor', 'major', 'prerelease'].includes(increment)) {
    throw new Error('Invalid version increment.')
  }
  if (identifier && increment !== 'prerelease') {
    throw new Error('Select the prerelease increment to use an identifier.')
  }
  const manifest = readManifest()
  const previous = manifest.version
  const version = semver.inc(previous, increment, identifier || undefined)
  if (!version || !semver.gt(version, previous)) {
    throw new Error('The requested version must be greater than the current version.')
  }

  const base = git('rev-parse', 'HEAD')
  const currentTag = `refs/tags/v${previous}`
  const tagged = spawnSync('git', ['merge-base', '--is-ancestor', `${currentTag}^{commit}`, base])
  if (tagged.status !== 0) {
    throw new Error(`The current version ${previous} needs its tag in the branch history.`)
  }
  const targetTag = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/tags/v${version}`])
  if (targetTag.status === 0) throw new Error(`The target tag v${version} already exists.`)
  if (targetTag.status !== 1) throw new Error('Unable to verify that the target tag is available.')
  if (git('remote').split('\n').includes('origin')) {
    const remoteTag = spawnSync('git', ['ls-remote', '--exit-code', '--refs', 'origin', `refs/tags/v${version}`])
    if (remoteTag.status === 0) throw new Error(`The target tag v${version} already exists on origin.`)
    if (remoteTag.status !== 2) throw new Error('Unable to verify that the target tag is available on origin.')
  }

  const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n')
  const headings = versionHeadings(lines)
  if (headings.some(({ text }) => versionHeading(version).test(text))) {
    throw new Error(`CHANGELOG.md already has a section for ${version}.`)
  }
  const unreleased = headings.findIndex(({ text }) => text === '[Unreleased]')
  if (unreleased === -1) throw new Error('CHANGELOG.md must contain an [Unreleased] section.')
  const start = headings[unreleased].index + 1
  const end = headings[unreleased + 1]?.index ?? lines.length
  let notes = lines.slice(start, end).join('\n')
  if (!notes.trim() || notes.trim() === 'No changes yet.') {
    writeFileSync('CHANGELOG.md', '## [Unreleased]\n')
    execFileSync(process.execPath, [presetScript, 'populate-unreleased-changelog'], {
      env: { ...process.env, GIT_CHANGELOG_SINCE: git('rev-parse', `${currentTag}^{commit}`) },
      stdio: 'inherit',
    })
    notes = readFileSync('CHANGELOG.md', 'utf8').split('\n').slice(1).join('\n')
  }

  execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'], {
    stdio: 'inherit',
  })
  const repo = manifest.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')
  const date = new Date().toISOString().slice(0, 10)
  const heading = `## [${version}](${repo}/releases/tag/v${version}) - ${date}`
  const changelog = [...lines.slice(0, start), '', heading, notes, '', ...lines.slice(end)].join('\n')
  writeFileSync('CHANGELOG.md', changelog)

  if (git('rev-parse', 'HEAD') !== base) throw new Error('Release preparation created a commit.')
  const preparedLines = changelog.split('\n')
  if (readManifest().version !== version ||
    !versionHeadings(preparedLines).some(({ text }) => versionHeading(version).test(text))) {
    throw new Error('The release must update both the version and its changelog notes.')
  }
  const patch = execFileSync('git', ['diff', '--binary', base, '--', 'package.json', 'CHANGELOG.md'])
  const artifactDirectory = requestedDirectory ?? mkdtempSync(join(tmpdir(), 'monocart-release-'))
  writeFileSync(join(artifactDirectory, 'release-base.txt'), `${base}\n`)
  writeFileSync(join(artifactDirectory, 'release.patch'), patch)
  console.log(`Prepared ${version}. Release patch files are in ${artifactDirectory}.`)
}

try {
  prepare()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
