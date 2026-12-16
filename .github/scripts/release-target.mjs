import { execFileSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const packageName = '@oorabona/vitest-monocart-coverage'
const shaPattern = /^[a-f0-9]{40}$/
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
const npmRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()
const semver = createRequire(join(npmRoot, 'npm', 'package.json'))('semver')

export function versionInfo(version) {
  const parsed = versionPattern.exec(version)
  if (!parsed) throw new Error('Expected a valid semantic version.')
  const prerelease = parsed[4]
  if (prerelease?.split('.').some((part) => /^0\d+$/.test(part))) throw new Error('Invalid numeric prerelease identifier.')
  const identifier = prerelease?.split('.')[0]
  const namedChannel = typeof identifier === 'string' &&
    /^[0-9A-Za-z]/.test(identifier) &&
    identifier.toLowerCase() !== 'latest' && !semver.validRange(identifier)
  const distTag = !prerelease ? 'latest' : namedChannel ? identifier : 'next'
  return { version, tag: `v${version}`, prerelease: Boolean(prerelease), distTag }
}

export async function planRelease({ mode, ref, sha, workflowSha, requestedTag, repository, git, api, isPublished, distTags }) {
  if (ref !== 'refs/heads/main') throw new Error('Dispatch this workflow from main.')
  if (!['new', 'retry', 'github-only', 'exceptional'].includes(mode)) throw new Error('Invalid release operation.')
  if (mode !== 'new') {
    if (!requestedTag?.startsWith('v')) throw new Error('Specify an existing version tag.')
    versionInfo(requestedTag.slice(1))
  }
  const tagRef = `refs/tags/${requestedTag}`
  const existingObject = mode === 'new' ? null : git('rev-parse', '--verify', tagRef)
  const existingCommit = mode === 'new' ? null : git('rev-parse', '--verify', `${tagRef}^{commit}`)
  if (mode === 'retry' || mode === 'github-only') {
    if (sha && sha !== existingCommit) throw new Error('The tag does not point to the requested commit.')
    sha = existingCommit
  }
  if (!shaPattern.test(sha ?? '')) throw new Error('Specify the complete release commit SHA.')

  const manifest = JSON.parse(git('show', `${sha}:package.json`))
  if (manifest.name !== packageName || manifest.private === true) throw new Error('Unexpected release package.')
  const plan = versionInfo(manifest.version)
  if (mode !== 'new' && plan.tag !== requestedTag) throw new Error('The tag version does not match the release package.')

  if (mode !== 'github-only') {
    if (!git('rev-list', '--first-parent', 'origin/main').split('\n').includes(sha)) {
      throw new Error('The release commit must be in the first-parent history of main.')
    }
    const runs = await api(`/repos/${repository}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}`)
    const run = runs.workflow_runs.find((run) =>
      run.head_sha === sha && run.head_branch === 'main' && run.event === 'push' &&
      run.path === '.github/workflows/ci.yml' && run.conclusion === 'success',
    )
    if (!Number.isInteger(run?.id)) {
      throw new Error('The release commit has no successful main CI run.')
    }
    const jobs = await api(`/repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)
    if (!jobs.jobs.some((job) => job.name === 'Build' && job.conclusion === 'success')) {
      throw new Error('The successful main CI run did not build this release commit.')
    }
  }

  if (mode === 'new') {
    const previous = JSON.parse(git('show', `${sha}^:package.json`))
    if (previous.name !== manifest.name || previous.version === manifest.version) {
      throw new Error('Select the commit that introduces the release version.')
    }
    const existing = git('tag', '--list', plan.tag)
    if (existing) {
      const target = git('rev-parse', '--verify', `refs/tags/${plan.tag}^{commit}`)
      throw new Error(target === sha ? 'Tag already exists at this commit. Use retry.' : 'Tag already points elsewhere.')
    }
  }

  if ((mode === 'new' || mode === 'retry') && await isPublished(plan.version)) {
    throw new Error('This package version is already on npm. Use GitHub-only recovery if needed.')
  }
  if (mode === 'new' || mode === 'retry') {
    const tags = await distTags()
    const current = Object.hasOwn(tags, plan.distTag) ? tags[plan.distTag] : undefined
    if (current && semver.lt(plan.version, current)) {
      if (mode === 'new') throw new Error(`The release version is older than npm ${plan.distTag}.`)
      plan.distTag = tags.recovered && semver.lt(plan.version, tags.recovered)
        ? `recovered-v${plan.version}`
        : 'recovered'
    }
  }
  return { ...plan, sha, existingObject, provenance: sha === workflowSha }
}

export function releaseNotes(changelog, version) {
  const lines = changelog.split('\n')
  const headings = []
  const definitions = []
  let fence
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined
      }
    } else if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1]
    } else if (/^ {0,3}##[ \t]+/.test(line)) {
      headings.push(index)
    } else if (/^ {0,3}\[[^\]]+\]:\s+\S/.test(line)) {
      definitions.push(index)
    }
  }
  const start = headings.findIndex((index) => {
    const heading = lines[index].trimStart().slice(2).trimStart()
    return heading.startsWith(`[${version}]`) || heading.startsWith(`[v${version}]`)
  })
  if (start === -1) return ''
  const end = headings[start + 1] ?? lines.length
  const body = lines.slice(headings[start] + 1, end).join('\n').trim()
  if (!body) return ''
  const linkedDefinitions = definitions.filter((index) =>
    (index < headings[start] || index >= end) &&
    body.toLowerCase().includes(lines[index].trim().split(']:')[0].toLowerCase() + ']'),
  )
  return [body, ...linkedDefinitions.map((index) => lines[index])].join('\n\n')
}

async function githubApi(route) {
  const response = await fetch(new URL(route, process.env.GITHUB_API_URL), {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`)
  return response.json()
}

async function isPublished(version) {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/${version}`, {
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status === 404) return false
  if (!response.ok) throw new Error(`The npm registry returned HTTP ${response.status}`)
  const metadata = await response.json()
  if (metadata.name !== packageName || metadata.version !== version) throw new Error('Unrecognized npm registry response.')
  return true
}

async function distTags() {
  const response = await fetch(`https://registry.npmjs.org/-/package/${encodeURIComponent(packageName)}/dist-tags`, {
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`The npm registry returned HTTP ${response.status} for dist-tags`)
  const tags = await response.json()
  if (!tags || typeof tags !== 'object' || Array.isArray(tags) || Object.values(tags).some((version) => !semver.valid(version))) {
    throw new Error('Unrecognized npm dist-tags.')
  }
  return tags
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  const plan = await planRelease({
    mode: process.env.RELEASE_MODE,
    ref: process.env.GITHUB_REF,
    sha: process.env.RELEASE_SHA,
    workflowSha: process.env.GITHUB_SHA,
    requestedTag: process.env.RELEASE_TAG,
    repository: process.env.GITHUB_REPOSITORY,
    git,
    api: githubApi,
    isPublished,
    distTags,
  })
  const changelog = execFileSync('git', ['ls-tree', '--name-only', plan.sha, '--', 'CHANGELOG.md'], { encoding: 'utf8' }).trim()
  const notes = changelog ? releaseNotes(git('show', `${plan.sha}:CHANGELOG.md`), plan.version) : ''
  if (!notes && process.env.RELEASE_MODE === 'new') throw new Error('The new version has no changelog notes.')
  writeFileSync(join(process.env.RUNNER_TEMP, 'release-notes.md'), `${notes || `Release ${plan.tag}`}\n`)
  const outputs = Object.entries(plan).filter(([, value]) => value !== null)
  outputs.push(['hasNotes', Boolean(notes)])
  appendFileSync(process.env.GITHUB_OUTPUT, outputs.map(([key, value]) => `${key}=${value}\n`).join(''))
}
