import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { verifySarif } from './dependency-codeql.mjs'

function report(score) {
  return {
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'CodeQL', rules: [{ id: 'check', properties: { tags: ['security'], 'security-severity': score } }] } },
      results: [{ ruleId: 'check', level: 'warning', message: { text: 'Example finding.' } }],
    }],
  }
}

test('requires a valid CodeQL run and rejects absent rule metadata', () => {
  assert.throws(() => verifySarif({ runs: [] }), /no analysis runs/)
  assert.throws(() => verifySarif({ ...report('4.0'), version: '2.0' }), /unsupported SARIF version/)
  const wrongTool = report('4.0')
  wrongTool.runs[0].tool.driver.name = 'Another tool'
  assert.throws(() => verifySarif(wrongTool), /did not complete/)
  const invalid = report('9')
  invalid.runs[0].results[0].ruleId = 'unknown'
  assert.throws(() => verifySarif(invalid), /missing its rule metadata/)
})

test('blocks invalid severity and high or critical findings', () => {
  const medium = report('6.1')
  medium.runs[0].results[0].level = 'error'
  assert.doesNotThrow(() => verifySarif(medium))
  const quality = report(undefined)
  quality.runs[0].tool.driver.rules[0].properties.tags = ['maintainability']
  assert.doesNotThrow(() => verifySarif(quality))
  for (const severity of [undefined, 'unknown', '4.0 unverified', null, '0', '7.0', '9.5', '20.0']) {
    assert.throws(() => verifySarif(report(severity)), /high-severity finding/)
  }
})

test('rejects malformed result metadata', () => {
  for (const result of [
    { ruleId: 'check', level: 'invalid', message: { text: 'Example finding.' } },
    { ruleId: 'check' },
    { ruleId: 'check', message: 'Example finding.' },
    { ruleId: 'check', rule: { id: 'mismatched' }, message: { text: 'Example finding.' } },
    { ruleId: 'check', rule: { toolComponent: { index: '0' } }, message: { text: 'Example finding.' } },
    { ruleId: 'check', rule: { toolComponent: { index: null } }, message: { text: 'Example finding.' } },
    { ruleId: 'check', rule: { toolComponent: { index: -1 } }, message: { text: 'Example finding.' } },
    { ruleId: 'check', message: { markdown: 'Example **finding**.' } },
    { ruleId: 'check', message: { text: 'Example finding.', markdown: 42 } },
  ]) {
    const analysis = report('4.0')
    analysis.runs[0].results = [result]
    assert.throws(() => verifySarif(analysis), /invalid result metadata/)
  }
  const analysis = report('4.0')
  analysis.runs[0].results[0].message = { text: 'Example finding.', markdown: 'Example **finding**.' }
  assert.doesNotThrow(() => verifySarif(analysis))
})

test('reads rule metadata from CodeQL query-pack extensions', () => {
  const analysis = report('4.0')
  const run = analysis.runs[0]
  run.tool.extensions = [{ name: 'codeql/actions-queries', rules: run.tool.driver.rules }]
  delete run.tool.driver.rules
  run.results[0].rule = { id: 'check', index: 0, toolComponent: { index: 0 } }
  assert.doesNotThrow(() => verifySarif(analysis))
  run.tool.extensions[0].rules[0].properties['security-severity'] = '9.5'
  assert.throws(() => verifySarif(analysis), /high-severity finding/)
})

test('the CLI rejects missing or invalid reports and incomplete runs', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dependency-codeql-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('./dependency-codeql.mjs', import.meta.url))
  const reportPath = join(directory, 'analysis.sarif')
  const malformedResults = report('4.0')
  malformedResults.runs[0].results = null
  const missingResults = report('4.0')
  delete missingResults.runs[0].results
  const unsuccessful = report('4.0')
  unsuccessful.runs[0].invocations = [{ executionSuccessful: false }]
  for (const [contents, message] of [
    [null, 'did not produce a SARIF report'],
    ['not JSON', 'SyntaxError'],
    [JSON.stringify(missingResults), 'invalid results'],
    [JSON.stringify(malformedResults), 'invalid results'],
    [JSON.stringify(unsuccessful), 'did not complete successfully'],
  ]) {
    if (contents !== null) writeFileSync(reportPath, contents)
    const result = spawnSync(process.execPath, [script, directory], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.ok(result.stderr.includes(message))
  }
  missingResults.runs[0].results = []
  writeFileSync(reportPath, JSON.stringify(missingResults))
  assert.equal(spawnSync(process.execPath, [script, directory], { encoding: 'utf8' }).status, 0)
})
