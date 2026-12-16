function visibleLine(line, state) {
  const beganInComment = state.comment
  let sawComment = beganInComment
  let visible = ''
  let offset = 0
  while (offset < line.length) {
    if (state.comment) {
      const end = line.indexOf('-->', offset)
      if (end === -1) return sawComment ? '' : visible
      state.comment = false
      offset = end + 3
      continue
    }
    const start = line.indexOf('<!--', offset)
    if (start === -1) return sawComment ? (beganInComment ? '' : visible) : visible + line.slice(offset)
    visible += line.slice(offset, start)
    sawComment = true
    state.comment = true
    offset = start + 4
  }
  return beganInComment ? '' : visible
}

function markdownLines(lines) {
  const parsed = []
  const state = { comment: false }
  let fence
  for (const [index, source] of lines.entries()) {
    const line = fence ? source : visibleLine(source, state)
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    const insideFence = Boolean(fence)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined
      }
    } else if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1]
    }
    parsed.push({ index, line, insideFence: insideFence || Boolean(marker), boundary: Boolean(marker) })
  }
  return parsed
}

export function versionHeadings(lines) {
  const headings = []
  for (const { index, line, insideFence } of markdownLines(lines)) {
    if (insideFence) continue
    const heading = /^ {0,3}##[ \t]+(.*)$/.exec(line)
    if (heading) headings.push({ index, text: heading[1].replace(/[ \t]+#+[ \t]*$/, '').trim() })
  }
  return headings
}

function normalizeLabel(label) {
  return label.replace(/[\t\n\r ]+/g, ' ').trim().toLowerCase()
}

function destinationEnd(value) {
  if (value.startsWith('<')) {
    const end = value.indexOf('>')
    return end > 0 ? end + 1 : -1
  }
  let depth = 0
  let escaped = false
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]
    if (escaped) escaped = false
    else if (character === '\\') escaped = true
    else if (character === '(') depth += 1
    else if (character === ')') {
      if (depth === 0) return -1
      depth -= 1
    } else if (/\s/.test(character) && depth === 0) return index
  }
  return depth === 0 && value.length ? value.length : -1
}

function title(value) {
  const trimmed = value.trim()
  if (!trimmed) return true
  const pairs = { '"': '"', "'": "'", '(': ')' }
  return pairs[trimmed[0]] === trimmed.at(-1) && trimmed.length > 1
}

function definitions(lines) {
  const parsed = markdownLines(lines)
  const found = []
  let blockStart = true
  for (let index = 0; index < parsed.length; index += 1) {
    const current = parsed[index]
    if (current.insideFence || !current.line.trim()) {
      blockStart = current.boundary || !current.line.trim()
      continue
    }
    const match = blockStart && /^ {0,3}\[([^\]]+)\]:[ \t]*(.*)$/.exec(current.line)
    if (!match) {
      blockStart = /^ {0,3}(?:#{1,6}[ \t]|>|[-+*][ \t]|\d+[.)][ \t]|(?:-{3,}|_{3,}|\*{3,})[ \t]*$)/.test(current.line)
      continue
    }

    let end = index
    let remainder = match[2]
    if (!remainder) {
      const continuation = parsed[index + 1]
      if (!continuation || continuation.insideFence || !/^ {0,3}\S/.test(continuation.line)) {
        blockStart = false
        continue
      }
      end += 1
      remainder = continuation.line.trimStart()
    }
    const destinationLength = destinationEnd(remainder)
    if (destinationLength === -1 || !title(remainder.slice(destinationLength))) {
      blockStart = false
      continue
    }
    if (!remainder.slice(destinationLength).trim()) {
      const continuation = parsed[end + 1]
      if (continuation && !continuation.insideFence && /^ {1,3}\S/.test(continuation.line) && title(continuation.line)) {
        end += 1
      }
    }
    found.push({
      index: current.index,
      end: parsed[end].index,
      label: normalizeLabel(match[1]),
      text: lines.slice(current.index, parsed[end].index + 1).join('\n'),
    })
    index = end
    blockStart = true
  }
  return found
}

function referencedLabels(lines) {
  const labels = new Set()
  for (const { line, insideFence } of markdownLines(lines)) {
    if (insideFence) continue
    const references = /!?\[([^\[\]]+)\](?:\[([^\]]*)\])?(?!\()/g
    for (const match of line.matchAll(references)) {
      labels.add(normalizeLabel(match[2] || match[1]))
    }
  }
  return labels
}

export function releaseNotes(changelog, version) {
  const lines = changelog.split('\n')
  const headings = versionHeadings(lines)
  const matcher = new RegExp(`^\\[?v?${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?(?=[\\s(]|$)`)
  const start = headings.findIndex(({ text }) => matcher.test(text))
  if (start === -1) return ''
  const first = headings[start].index + 1
  const end = headings[start + 1]?.index ?? lines.length
  const section = lines.slice(first, end)
  const firstContent = section.findIndex((line) => line.trim())
  if (firstContent === -1) return ''
  const lastContent = section.findLastIndex((line) => line.trim())
  const body = section.slice(firstContent, lastContent + 1).join('\n')

  const references = referencedLabels(section)
  const selected = new Map()
  for (const definition of definitions(lines)) {
    if (references.has(definition.label) && !selected.has(definition.label)) selected.set(definition.label, definition)
  }
  const before = []
  const after = []
  for (const definition of selected.values()) {
    if (definition.index < first) before.push(definition.text)
    else if (definition.index >= end) after.push(definition.text)
  }
  return [...before, body, ...after].join('\n\n')
}
