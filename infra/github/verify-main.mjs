import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { activeRules } from '../../.github/scripts/dependabot-merge.mjs'

export function verifiedDeployment(metadata, rules) {
  return (
    metadata?.name === 'Checked main' &&
    metadata.enforcement === 'active' &&
    metadata.target === 'branch' &&
    metadata.conditions?.ref_name?.include?.length === 1 &&
    metadata.conditions.ref_name.include[0] === 'refs/heads/main' &&
    Array.isArray(metadata.bypass_actors) &&
    metadata.bypass_actors.length === 0 &&
    activeRules(rules.filter((rule) => rule.ruleset_id === metadata.id))
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repository = '/repos/oorabona/vitest-monocart-coverage'
  const api = (path) => JSON.parse(execFileSync('gh', ['api', '--method', 'GET', `${repository}${path}`], { encoding: 'utf8' }))
  const rule = api('/rulesets').find((entry) => entry.name === 'Checked main')
  if (!rule || !verifiedDeployment(api(`/rulesets/${rule.id}`), api('/rules/branches/main'))) {
    throw new Error('The active main ruleset does not have the required checks and empty bypass list.')
  }
  console.log('Verified strict main checks, required GitHub Actions app, ref protections, and no bypass actors.')
}
