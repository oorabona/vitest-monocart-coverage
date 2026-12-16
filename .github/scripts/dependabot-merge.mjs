import { pathToFileURL } from 'node:url'

const botId = 49699333
const botLogin = 'dependabot[bot]'
const branchPrefix = 'dependabot/npm_and_yarn/monocart-compatible-'
const actionsApp = 15368
const requiredJobs = [
  'Build',
  'Dependency Age',
  'Validate (Lint, Test)',
  'Validate packed coverage on Vitest 5',
]
const allowedFiles = new Set(['package.json', 'pnpm-lock.yaml'])
const botSignoff = 'Signed-off-by: dependabot[bot] <support@github.com>'
const releaseTool = /(?:@oorabona\/release-it-preset|\brelease-it|\bmagicast)(?:[\s'":@(/]|$)/
const shaPattern = /^[a-f0-9]{40}$/

export function eligiblePull(pull, repository) {
  return (
    pull.state === 'open' &&
    pull.draft === false &&
    pull.user?.id === botId &&
    pull.user?.login === botLogin &&
    pull.base?.repo?.full_name === repository &&
    pull.base.ref === 'main' &&
    shaPattern.test(pull.base.sha) &&
    pull.head?.repo?.full_name === repository &&
    typeof pull.head.ref === 'string' &&
    pull.head.ref.startsWith(branchPrefix) &&
    shaPattern.test(pull.head.sha)
  )
}

export function activeRules(rules) {
  return rules.some((rule) => {
    if (rule.type !== 'required_status_checks') return false
    const parameters = rule.parameters
    const checks = parameters?.required_status_checks
    if (!parameters?.strict_required_status_checks_policy || !Array.isArray(checks)) return false
    const sameRule = rules.filter((item) => item.ruleset_id === rule.ruleset_id)
    return (
      Number.isInteger(rule.ruleset_id) &&
      checks.length === requiredJobs.length &&
      requiredJobs.every((name) =>
        checks.some((check) => check.context === name && check.integration_id === actionsApp),
      ) &&
      sameRule.some((item) => item.type === 'deletion') &&
      sameRule.some((item) => item.type === 'non_fast_forward')
    )
  })
}

export function allowedDependencyFiles(files) {
  return (
    files.some((file) => file.filename === 'pnpm-lock.yaml') &&
    files.every(
      (file) =>
        allowedFiles.has(file.filename) &&
        file.status === 'modified' &&
        typeof file.patch === 'string' &&
        !file.patch.split('\n').some((line) => /^[+-]/.test(line) && releaseTool.test(line)),
    )
  )
}

export function passedChecks(checks, statuses, sha) {
  const required = [
    ...requiredJobs,
    'Dependency CodeQL (actions)',
    'Dependency CodeQL (javascript-typescript)',
  ]
  const acceptable = new Set(['success', 'skipped', 'neutral'])
  return (
    checks.every((check) => check.head_sha === sha && acceptable.has(check.conclusion)) &&
    required.every((name) =>
      checks.some(
        (check) =>
          check.name === name && check.app?.id === actionsApp && check.conclusion === 'success',
      ),
    ) &&
    statuses.every((status) => status.state === 'success')
  )
}

export async function reconcile({ api, repository, dryRun, log = console.log }) {
  const prefix = `/repos/${repository}`
  const rules = await api(`${prefix}/rules/branches/main`)
  if (!activeRules(rules)) {
    log('The required strict checks on main are missing. Merge automation is paused.')
    return
  }
  const pulls = await api(`${prefix}/pulls?state=open&base=main`, { paginate: true })
  for (const pull of pulls) {
    if (!eligiblePull(pull, repository)) continue
    const prPath = `${prefix}/pulls/${pull.number}`
    const sha = pull.head.sha
    try {
      const current = await api(prPath)
      if (!eligiblePull(current, repository) || current.head.sha !== sha) continue
      const base = current.base.sha
      const comparison = await api(`${prefix}/compare/${base}...${sha}`)
      if (
        comparison.status !== 'ahead' ||
        comparison.merge_base_commit.sha !== base ||
        comparison.files.length !== current.changed_files ||
        !allowedDependencyFiles(comparison.files)
      ) {
        continue
      }
      const checks = await api(`${prefix}/commits/${sha}/check-runs?filter=latest`, {
        paginate: true,
        field: 'check_runs',
      })
      const statuses = await api(`${prefix}/commits/${sha}/status`, {
        paginate: true,
        field: 'statuses',
      })
      if (!passedChecks(checks, statuses, sha)) continue
      const commits = comparison.commits
      if (
        commits.length === 0 ||
        commits.length !== comparison.total_commits ||
        commits.at(-1).sha !== sha ||
        !commits.every(
          (commit) =>
            commit.author?.id === botId &&
            commit.commit.verification.verified &&
            commit.commit.message.split('\n').includes(botSignoff),
        )
      ) {
        continue
      }
      if (dryRun) {
        log(`#${pull.number} is eligible at ${sha}. Dry run: no merge requested.`)
        continue
      }
      const result = await api(`${prPath}/merge`, {
        method: 'PUT',
        body: {
          sha,
          merge_method: 'squash',
          commit_title: `chore(deps): update compatible dependencies (#${pull.number})`,
          commit_message: botSignoff,
        },
      })
      log(result.merged ? `Merged #${pull.number} at ${sha}.` : `Deferred #${pull.number}.`)
    } catch (error) {
      log(`Deferred #${pull.number}: ${error.message}`)
    }
  }
}

async function githubApi(route, { method = 'GET', body, paginate = false, field } = {}) {
  const url = new URL(route, process.env.GITHUB_API_URL)
  if (paginate) url.searchParams.set('per_page', '100')
  const items = []
  for (let page = 1; ; page += 1) {
    if (paginate) url.searchParams.set('page', String(page))
    const response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`)
    const data = await response.json()
    if (!paginate) return data
    const batch = field ? data[field] : data
    items.push(...batch)
    if (!response.headers.get('link')?.includes('rel="next"')) return items
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await reconcile({
    api: githubApi,
    repository: process.env.GITHUB_REPOSITORY,
    dryRun: process.env.DRY_RUN === 'true',
  })
}
