import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifiedDeployment } from '../../infra/github/verify-main.mjs'
import { activeRules, allowedDependencyFiles, eligiblePull, reconcile } from './dependabot-merge.mjs'

const repository = 'oorabona/vitest-monocart-coverage'
const base = '1'.repeat(40)
const sha = '2'.repeat(40)
const signoff = 'Signed-off-by: dependabot[bot] <support@github.com>'
const pull = {
  number: 53,
  state: 'open',
  draft: false,
  changed_files: 1,
  user: { id: 49699333, login: 'dependabot[bot]' },
  base: { ref: 'main', sha: base, repo: { full_name: repository } },
  head: {
    ref: 'dependabot/npm_and_yarn/monocart-compatible-abc123',
    sha,
    repo: { full_name: repository },
  },
}
const contexts = [
  'Build',
  'Dependency Age',
  'Validate (Lint, Test)',
  'Validate packed coverage on Vitest 5',
]
const rules = [
  {
    ruleset_id: 7,
    type: 'required_status_checks',
    parameters: {
      strict_required_status_checks_policy: true,
      required_status_checks: contexts.map((context) => ({ context, integration_id: 15368 })),
    },
  },
  { ruleset_id: 7, type: 'deletion' },
  { ruleset_id: 7, type: 'non_fast_forward' },
]
const files = [{ filename: 'pnpm-lock.yaml', status: 'modified', patch: '+  version: 1.2.3' }]
const comparison = {
  status: 'ahead',
  merge_base_commit: { sha: base },
  files,
  total_commits: 1,
  commits: [
    {
      sha,
      author: { id: 49699333 },
      commit: { verification: { verified: true }, message: `chore(deps): bump package\n${signoff}` },
    },
  ],
}
const checks = [
  ...contexts.map((name) => ({ name, app: { id: 15368 } })),
  { name: 'Dependency CodeQL (actions)', app: { id: 15368 } },
  { name: 'Dependency CodeQL (javascript-typescript)', app: { id: 15368 } },
].map((check) => ({ ...check, head_sha: sha, conclusion: 'success' })).concat({
  name: 'CodeQL', app: { id: 57789 }, head_sha: sha, conclusion: 'neutral',
})

function fixture() {
  const entries = new Map([
    ['/rules/branches/main', rules],
    ['/pulls?state=open&base=main', [pull]],
    ['/pulls/53', pull],
    [`/compare/${base}...${sha}`, comparison],
    [`/commits/${sha}/check-runs?filter=latest`, checks],
    [`/commits/${sha}/status`, []],
  ])
  const writes = []
  const api = async (path, request) => {
    assert.ok(path.startsWith(`/repos/${repository}/`))
    const key = path.slice(`/repos/${repository}`.length)
    if (request?.method === 'PUT') {
      writes.push({ key, body: request.body })
      return { merged: true }
    }
    assert.ok(entries.has(key), `Unexpected read ${key}`)
    const value = entries.get(key)
    if (value instanceof Error) throw value
    return value
  }
  const run = (dryRun = false) => reconcile({ api, repository, dryRun, log: () => {} })
  return { entries, writes, run }
}

test('only the canonical compatible Dependabot pull request is eligible', () => {
  assert.equal(eligiblePull(pull, repository), true)
  for (const candidate of [
    { ...pull, draft: true },
    { ...pull, user: { ...pull.user, id: 42 } },
    { ...pull, head: { ...pull.head, ref: 'dependabot/npm_and_yarn/major-8' } },
    { ...pull, head: { ...pull.head, repo: { full_name: 'fork/project' } } },
    { ...pull, base: { ...pull.base, ref: 'develop' } },
  ]) {
    assert.equal(eligiblePull(candidate, repository), false)
  }
})

test('requires strict checks from the Actions app on a non-rewritable main', () => {
  assert.equal(activeRules(rules), true)
  assert.equal(activeRules(rules.slice(0, 2)), false)
  assert.equal(activeRules(rules.filter((rule) => rule.type !== 'deletion')), false)
  const missingContext = structuredClone(rules)
  missingContext[0].parameters.required_status_checks.pop()
  assert.equal(activeRules(missingContext), false)
  const extraContext = structuredClone(rules)
  extraContext[0].parameters.required_status_checks.push({ context: 'Other', integration_id: 15368 })
  assert.equal(activeRules(extraContext), false)
  const loose = structuredClone(rules)
  loose[0].parameters.strict_required_status_checks_policy = false
  assert.equal(activeRules(loose), false)
  const wrongApp = structuredClone(rules)
  wrongApp[0].parameters.required_status_checks[0].integration_id = 42
  assert.equal(activeRules(wrongApp), false)
})

test('deployment verification requires the active rule and an explicitly empty bypass list', () => {
  const metadata = {
    id: 7,
    name: 'Checked main',
    enforcement: 'active',
    target: 'branch',
    conditions: { ref_name: { include: ['refs/heads/main'] } },
    bypass_actors: [],
  }
  assert.equal(verifiedDeployment(metadata, rules), true)
  assert.equal(verifiedDeployment({ ...metadata, bypass_actors: [{ actor_type: 'Integration' }] }, rules), false)
  assert.equal(verifiedDeployment({ ...metadata, bypass_actors: undefined }, rules), false)
  assert.equal(verifiedDeployment({ ...metadata, enforcement: 'disabled' }, rules), false)
  assert.equal(verifiedDeployment({ ...metadata, id: 8 }, rules), false)
})

test('defers workflow changes, uninspectable changes, and release dependencies', () => {
  assert.equal(allowedDependencyFiles(files), true)
  assert.equal(allowedDependencyFiles([...files, { filename: '.github/workflows/publish.yml' }]), false)
  assert.equal(allowedDependencyFiles([{ ...files[0], patch: undefined }]), false)
  assert.equal(
    allowedDependencyFiles([{ ...files[0], patch: '+  release-it@20.2.0:' }]),
    false,
  )
})

test('merges with the checked SHA and preserves the verified author sign-off', async () => {
  const { run, writes } = fixture()
  await run(true)
  assert.deepEqual(writes, [])
  await run()
  assert.deepEqual(writes, [
    {
      key: '/pulls/53/merge',
      body: {
        sha,
        merge_method: 'squash',
        commit_title: 'chore(deps): update compatible dependencies (#53)',
        commit_message: signoff,
      },
    },
  ])
})

test('never merges on a changed head, untested base, or incomplete or unsuccessful evidence', async () => {
  const checkPath = `/commits/${sha}/check-runs?filter=latest`
  const withoutAge = checks.filter((check) => check.name !== 'Dependency Age')
  const neutralCodeQL = checks.map((check) =>
    check.name === 'Dependency CodeQL (actions)' ? { ...check, conclusion: 'neutral' } : check,
  )
  const agePending = checks.map((check) =>
    check.name === 'Dependency Age' ? { ...check, conclusion: null } : check,
  )
  for (const [path, value] of [
    ['/pulls/53', { ...pull, head: { ...pull.head, sha: '3'.repeat(40) } }],
    [`/compare/${base}...${sha}`, { ...comparison, status: 'diverged' }],
    ['/rules/branches/main', []],
    [checkPath, withoutAge],
    [checkPath, neutralCodeQL],
    [checkPath, agePending],
    [checkPath, [...checks, { name: 'Another required pipeline', head_sha: sha, conclusion: 'failure' }]],
    [checkPath, [...checks, { name: 'Another required pipeline', head_sha: sha, conclusion: null }]],
    [`/commits/${sha}/status`, [{ state: 'failure' }]],
    [checkPath, new Error('Temporary service failure')],
  ]) {
    const { entries, run, writes } = fixture()
    entries.set(path, value)
    await run()
    assert.deepEqual(writes, [], path)
  }
})

test('a later reconciliation can merge after CI or GitHub recovers', async () => {
  const { entries, run, writes } = fixture()
  const checkPath = `/commits/${sha}/check-runs?filter=latest`
  entries.set(checkPath, new Error('Temporary service failure'))
  await run()
  assert.deepEqual(writes, [])
  entries.set(checkPath, checks)
  await run()
  assert.equal(writes.length, 1)
})
