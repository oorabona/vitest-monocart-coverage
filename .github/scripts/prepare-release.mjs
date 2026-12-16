import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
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
  new RegExp(`^##\\s+\\[?v?${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?(?=\\s|$)`)

function versionHeadings(lines) {
  const headings = []
  let fence
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined
      }
    } else if (marker) {
      fence = marker[1]
    } else if (/^##\s/.test(line)) {
      headings.push(index)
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
  const previous = currentVersion()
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

  const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n')
  const headings = versionHeadings(lines)
  if (headings.some((index) => versionHeading(version).test(lines[index]))) {
    throw new Error(`CHANGELOG.md already has a section for ${version}.`)
  }
  const unreleased = headings.findIndex((index) => /^## \[Unreleased\]\s*$/.test(lines[index]))
  if (unreleased === -1) throw new Error('CHANGELOG.md must contain an [Unreleased] section.')
  const start = headings[unreleased] + 1
  const end = headings[unreleased + 1] ?? lines.length
  const notes = lines.slice(start, end).join('\n')
  let placeholder
  if (!notes.trim() || notes.trim() === 'No changes yet.') {
    execFileSync(process.execPath, [presetScript, 'populate-unreleased-changelog'], {
      env: { ...process.env, GIT_CHANGELOG_SINCE: git('rev-parse', `${currentTag}^{commit}`) },
      stdio: 'inherit',
    })
  } else {
    // Let the preset update the headings and links without interpreting the authored Markdown.
    placeholder = `release-notes-${randomUUID()}`
    lines.splice(start, end - start, '', placeholder, '')
    writeFileSync('CHANGELOG.md', lines.join('\n'))
  }

  execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'], {
    stdio: 'inherit',
  })
  execFileSync(process.execPath, [presetScript, 'republish-changelog'], { stdio: 'inherit' })
  let changelog = readFileSync('CHANGELOG.md', 'utf8')
  if (placeholder) {
    const parts = changelog.split(placeholder)
    if (parts.length !== 2) throw new Error('The changelog preset did not preserve the notes marker.')
    changelog = parts.join(notes)
    writeFileSync('CHANGELOG.md', changelog)
  }

  if (git('rev-parse', 'HEAD') !== base) throw new Error('Release preparation created a commit.')
  const preparedLines = changelog.split('\n')
  if (currentVersion() !== version ||
    !versionHeadings(preparedLines).some((index) => versionHeading(version).test(preparedLines[index]))) {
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
