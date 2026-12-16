import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function verifySarif(document) {
  if (!Array.isArray(document?.runs) || document.runs.length === 0) {
    throw new Error('CodeQL returned no analysis runs.')
  }
  for (const run of document.runs) {
    if (run.tool?.driver?.name !== 'CodeQL' || run.invocations?.some((entry) => entry.executionSuccessful === false)) {
      throw new Error('The CodeQL analysis did not complete successfully.')
    }
    if (run.results !== undefined && !Array.isArray(run.results)) {
      throw new Error('The CodeQL report contains invalid results.')
    }
    for (const result of run.results ?? []) {
      const componentIndex = result.rule?.toolComponent?.index
      const component = componentIndex === undefined ? run.tool.driver : run.tool.extensions?.[componentIndex]
      const rule = component?.rules?.find((item) => item.id === (result.ruleId ?? result.rule?.id))
      if (!rule) throw new Error('A CodeQL result was missing its rule metadata.')
      const securitySeverity = rule.properties?.['security-severity']
      const score = securitySeverity === undefined ? '0' : String(securitySeverity)
      if (!/^\d+(?:\.\d+)?$/.test(score) || Number(score) >= 7 || (result.level ?? rule.defaultConfiguration?.level) === 'error') {
        throw new Error('CodeQL reported a high-severity finding or could not verify its severity.')
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.argv[2]
  const reports = readdirSync(directory).filter((file) => file.endsWith('.sarif'))
  if (reports.length === 0) throw new Error('CodeQL did not produce a SARIF report.')
  for (const report of reports) verifySarif(JSON.parse(readFileSync(join(directory, report), 'utf8')))
  console.log('CodeQL reports completed without high-severity findings.')
}
