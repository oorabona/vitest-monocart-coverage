import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'

const releaseTools = ['release-it', '@oorabona/release-it-preset', 'magicast']

function snapshotKey(lock, name, reference) {
  if (typeof reference !== 'string') throw new Error(`Missing lockfile reference for ${name}.`)
  const key = `${name}@${reference}`
  if (Object.hasOwn(lock.snapshots, key)) return key
  if (Object.hasOwn(lock.snapshots, reference)) return reference
  throw new Error(`Missing lockfile snapshot for ${name}.`)
}

export function verifyReleaseDependencies(before, after) {
  if (before.lockfileVersion !== '9.0' || after.lockfileVersion !== '9.0') {
    throw new Error('Unsupported pnpm lockfile version for release dependency checks.')
  }
  const visited = new Map()
  function compare(name, oldReference, newReference) {
    const oldKey = snapshotKey(before, name, oldReference)
    const newKey = snapshotKey(after, name, newReference)
    const packageId = oldKey.split('(')[0]
    if (packageId !== newKey.split('(')[0] || !before.packages[packageId]?.resolution ||
        !isDeepStrictEqual(before.packages[packageId], after.packages[packageId])) {
      throw new Error(`The locked release dependency ${name} changed.`)
    }
    const compared = visited.get(oldKey) ?? new Set()
    if (compared.has(newKey)) return
    compared.add(newKey)
    visited.set(oldKey, compared)
    if (Boolean(before.snapshots[oldKey].optional) !== Boolean(after.snapshots[newKey].optional)) {
      throw new Error(`The installation requirements for release dependency ${name} changed.`)
    }
    for (const kind of ['dependencies', 'optionalDependencies']) {
      const oldEdges = before.snapshots[oldKey][kind] ?? {}
      const newEdges = after.snapshots[newKey][kind] ?? {}
      if (!isDeepStrictEqual(Object.keys(oldEdges).sort(), Object.keys(newEdges).sort())) {
        throw new Error(`The locked release dependency edges for ${name} changed.`)
      }
      for (const [dependency, reference] of Object.entries(oldEdges)) {
        compare(dependency, reference, newEdges[dependency])
      }
    }
  }

  const beforeTools = before.importers['.'].devDependencies
  const afterTools = after.importers['.'].devDependencies
  for (const tool of releaseTools) {
    if (beforeTools[tool]?.specifier !== afterTools[tool]?.specifier) {
      throw new Error(`The requested release dependency ${tool} changed.`)
    }
    compare(tool, beforeTools[tool]?.version, afterTools[tool]?.version)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  function readLock(sha) {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Expected a complete source commit SHA.')
    const input = execFileSync('git', ['show', `${sha}:pnpm-lock.yaml`])
    return JSON.parse(execFileSync('yq', ['-o=json', '.'], { input, encoding: 'utf8' }))
  }
  verifyReleaseDependencies(readLock(process.argv[2]), readLock(process.argv[3]))
  console.log('The locked release dependencies are unchanged.')
}
