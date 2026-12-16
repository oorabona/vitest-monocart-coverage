import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const levels = new Set(['none', 'note', 'warning', 'error'])

export function verifySarif(document) {
  if (!Array.isArray(document?.runs) || document.runs.length === 0) {
    throw new Error('CodeQL returned no analysis runs.')
  }
  if (document.version !== '2.1.0') throw new Error('CodeQL returned an unsupported SARIF version.')
  for (const run of document.runs) {
    if (
      run.tool?.driver?.name !== 'CodeQL' ||
      (run.invocations !== undefined &&
        (!Array.isArray(run.invocations) || run.invocations.some((entry) => entry?.executionSuccessful !== true)))
    ) {
      throw new Error('The CodeQL analysis did not complete successfully.')
    }
    if (!Array.isArray(run.results)) {
      throw new Error('The CodeQL report contains invalid results.')
    }
    for (const result of run.results) {
      const { ruleId, rule: reference, message, level } = result ?? {}
      const id = ruleId ?? reference?.id
      const { index: componentIndex = -1 } = reference?.toolComponent ?? {}
      if (
        typeof id !== 'string' || !id ||
        (ruleId !== undefined && reference?.id !== undefined && ruleId !== reference.id) ||
        !Number.isInteger(componentIndex) || componentIndex < -1 ||
        (level !== undefined && !levels.has(level)) ||
        (!message?.text?.length && !message?.markdown?.length) ||
        (message?.text !== undefined && typeof message.text !== 'string') ||
        (message?.markdown !== undefined && typeof message.markdown !== 'string')
      ) {
        throw new Error('The CodeQL report contains invalid result metadata.')
      }
      const component = componentIndex === -1 ? run.tool.driver : run.tool.extensions?.[componentIndex]
      const rule = component?.rules?.find((item) => item.id === id)
      if (!rule) throw new Error('A CodeQL result was missing its rule metadata.')
      const securitySeverity = rule.properties?.['security-severity']
      if (securitySeverity === undefined && !rule.properties?.tags?.includes('security')) continue
      const score = Number(securitySeverity)
      if (!/^\d+(?:\.\d+)?$/.test(String(securitySeverity)) || score <= 0 || score >= 7) {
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
