import type { Nodes, Root } from 'mdast'
import type { Plugin, Processor } from 'unified'

const lineEndingRegex = /\r\n?|\n/g
const openingMarkerRegex =
  /^(?<indent>[ \t]*)(?<marker>!{3}|\?{3})(?<open>\+?) ?(?<classes>[\w-]+(?: +[\w-]+)*)(?: +"(?<title>.*?)")? *$/
const fenceRegex = /^[ \t]{0,3}(?<marker>`{3,}|~{3,})/

interface Line {
  value: string
  ending: string
  line: number
  separator?: Separator
}

interface Separator {
  openingLine: number
  depth: number
  prefix: string
  needed?: boolean
}

interface Opening {
  indent: string
  marker: string
  open: string
  type: string
  title: string | undefined
}

interface FileLike {
  value?: unknown
  toString(): string
}

interface PositionedNode {
  type?: unknown
  position?: {
    start?: { line?: unknown }
    end?: { line?: unknown }
  }
  children?: unknown
}

interface ListItemPositionedNode extends PositionedNode {
  type: 'listItem'
  position: {
    start: { line: number }
    end: { line: number }
  }
}

/** Checks whether a file input is an object with a callable `toString`. */
function isFileLike(value: unknown): value is FileLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'toString' in value &&
    typeof value.toString === 'function'
  )
}

/** Checks whether an unknown value is a non-null object before reading node fields. */
function isPositionedNode(value: unknown): value is PositionedNode {
  return typeof value === 'object' && value !== null
}

/** Checks whether a node is a list item with numeric start and end line numbers. */
function isListItemPositionedNode(
  value: PositionedNode
): value is ListItemPositionedNode {
  return (
    value.type === 'listItem' &&
    typeof value.position?.start?.line === 'number' &&
    typeof value.position?.end?.line === 'number'
  )
}

/**
 * Reads the original Markdown for the line-based scan.
 * Uses a string or UTF-8 byte value when available and falls back to `toString`.
 *
 * @returns Source text, or `undefined` for unsupported input or an empty fallback.
 */
function getFileText(file: unknown): string | undefined {
  if (!isFileLike(file)) return undefined
  if (typeof file.value === 'string') return file.value
  if (file.value instanceof Uint8Array) {
    return new TextDecoder().decode(file.value)
  }

  const content = file.toString()
  return content.length > 0 ? content : undefined
}

/**
 * Splits Markdown into records with their original endings and one-based line
 * numbers so conversion can preserve endings and match AST positions.
 *
 * @returns One record per source line, including blank lines.
 */
function splitLines(value: string): Line[] {
  const lines: Line[] = []
  let start = 0
  let line = 1

  for (const match of value.matchAll(lineEndingRegex)) {
    const { index } = match
    lines.push({
      value: value.slice(start, index),
      ending: match[0],
      line,
    })
    start = index + match[0].length
    line += 1
  }

  if (start < value.length) {
    lines.push({ value: value.slice(start), ending: '', line })
  }

  return lines
}

/** Returns the leading spaces and tabs of a line for indentation checks. */
function leadingWhitespace(value: string): string {
  return /^[ \t]*/.exec(value)?.[0] ?? ''
}

/** Measures an indentation prefix for comparison, counting tabs as four spaces. */
function indentationSize(value: string): number {
  let size = 0
  for (const character of value) {
    size += character === '\t' ? 4 : 1
  }

  return size
}

/** Tests whether a line is empty or contains only spaces and tabs. */
function isBlank(value: string): boolean {
  return /^[ \t]*$/.test(value)
}

/** Removes the opener's indentation from a body line when the prefix matches. */
function stripContainerIndent(value: string, indent: string): string {
  return indent.length > 0 && value.startsWith(indent)
    ? value.slice(indent.length)
    : value
}

/** Returns the exact prefix shared by two indentation strings. */
function sharedWhitespacePrefix(left: string, right: string): string {
  let index = 0
  while (
    index < left.length &&
    index < right.length &&
    left[index] === right[index]
  ) {
    index += 1
  }

  return left.slice(0, index)
}

/**
 * Finds the indentation shared by all nonblank body lines so it can be
 * removed without changing their relative indentation.
 *
 * @returns The shared prefix, or an empty string when none exists.
 */
function getBodyIndent(lines: Line[]): string {
  let indent: string | undefined

  for (const line of lines) {
    if (isBlank(line.value)) continue

    const whitespace = leadingWhitespace(line.value)
    indent =
      indent === undefined
        ? whitespace
        : sharedWhitespacePrefix(indent, whitespace)

    if (indent.length === 0) break
  }

  return indent ?? ''
}

/** Removes the shared body indent from a line when the prefix matches. */
function stripBodyIndent(value: string, indent: string): string {
  return indent.length > 0 && value.startsWith(indent)
    ? value.slice(indent.length)
    : value
}

/**
 * Parses a source line as an admonition opener.
 *
 * @returns Its indent, marker, fold flag, first class as type, and optional
 * title, or `undefined` if the line does not match.
 */
function parseOpening(value: string): Opening | undefined {
  const match = openingMarkerRegex.exec(value)
  if (!match?.groups) return undefined

  const [type] = match.groups.classes.toLowerCase().split(' ')
  const { title } = match.groups

  return {
    indent: match.groups.indent,
    marker: match.groups.marker,
    open: match.groups.open,
    type,
    title: title === undefined || title === '' ? undefined : title,
  }
}

/** Formats a parsed opener as a callout header with its fold state and title. */
function getCalloutOpening(opening: Opening): string {
  const collapsible =
    opening.marker === '!!!' ? '' : opening.open === '+' ? '+' : '-'
  const title = opening.title === undefined ? '' : ` ${opening.title}`

  return `> [!${opening.type}]${collapsible}${title}`
}

/** Quotes one line of text, using a bare `>` for empty content. */
function toBlockquoteLine(value: string): string {
  return value.length > 0 ? `> ${value}` : '>'
}

/** Checks whether a one-based source line falls within a list item. */
function isListItemLine(line: number, listItemLines: ReadonlySet<number>) {
  return listItemLines.has(line)
}

/**
 * Returns the opener's indent inside a list item to keep the callout within it.
 * Returns an empty string elsewhere.
 */
function getOutputIndent(
  line: Line,
  opening: Opening,
  listItemLines: ReadonlySet<number>
): string {
  return isListItemLine(line.line, listItemLines) ? opening.indent : ''
}

/**
 * Scans past the opener and its more deeply indented body, skipping blank lines.
 *
 * @param lines - Lines in the current container.
 * @param start - Zero-based index of the opening line.
 * @param opening - Parsed opener whose indentation defines the boundary.
 * @returns The first nonblank index at or below the opener's indentation,
 * or `lines.length` at the end of the container.
 */
function findAdmonitionEnd(lines: Line[], start: number, opening: Opening) {
  const openingIndentSize = indentationSize(opening.indent)
  let end = start + 1

  for (; end < lines.length; end += 1) {
    const { value } = lines[end]
    if (isBlank(value)) continue

    const indent = leadingWhitespace(value)
    const indentSize = indentationSize(indent)
    if (indentSize <= openingIndentSize) break
  }

  return end
}

/**
 * Replaces one admonition in place with quoted lines, converting nested
 * admonitions along the way. Records a possible separator when outside content
 * follows immediately so the parsed tree can confirm whether one is needed.
 *
 * @param lines - Lines in the current container.
 * @param start - Zero-based index of the opening line.
 * @param opening - Parsed opener for the replacement.
 * @param listItemLines - Original source line numbers inside list items.
 * @returns The index immediately after the replacement in the updated array.
 */
function transformAdmonition(
  lines: Line[],
  start: number,
  opening: Opening,
  listItemLines: ReadonlySet<number>
): number {
  const end = findAdmonitionEnd(lines, start, opening)

  let bodyEnd = end
  while (bodyEnd > start + 1 && isBlank(lines[bodyEnd - 1].value)) {
    bodyEnd -= 1
  }

  const body = lines.slice(start + 1, bodyEnd).map((line) => ({
    value: stripContainerIndent(line.value, opening.indent),
    ending: line.ending,
    line: line.line,
  }))

  const bodyIndent = getBodyIndent(body)
  const normalizedBody = body.map((line) => ({
    value: stripBodyIndent(line.value, bodyIndent),
    ending: line.ending,
    line: line.line,
  }))

  const transformedBody = transformLines(normalizedBody, listItemLines)
  const outputIndent = getOutputIndent(lines[start], opening, listItemLines)

  const output: Line[] = [
    {
      ...lines[start],
      value: `${outputIndent}${getCalloutOpening(opening)}`,
    },
    ...transformedBody.map((line) => {
      const { separator } = line
      if (separator) {
        separator.depth += 1
        separator.prefix = `${outputIndent}${toBlockquoteLine(separator.prefix)}`
      }

      return {
        ...line,
        value: `${outputIndent}${toBlockquoteLine(line.value)}`,
      }
    }),
  ]

  if (bodyEnd === end && end < lines.length) {
    const lastLine = output.length - 1
    output[lastLine].separator = {
      openingLine: lines[start].line,
      depth: 1,
      prefix: '',
    }
  }

  lines.splice(start, bodyEnd - start, ...output)
  return start + output.length
}

/**
 * Reassembles line records as Markdown, using the saved line endings and
 * writing separators confirmed by the parser.
 */
function linesToMarkdown(lines: Line[]): string {
  return lines
    .map(({ value, ending, separator }) =>
      separator?.needed
        ? value + ending + separator.prefix + ending
        : value + ending
    )
    .join('')
}

/**
 * Converts admonitions in the current container in place while tracking code
 * fences to skip their contents. Uses list-item line numbers to preserve indent.
 *
 * @returns The updated input array.
 */
function transformLines(
  lines: Line[],
  listItemLines: ReadonlySet<number>
): Line[] {
  let fence: string | undefined

  for (let index = 0; index < lines.length;) {
    const fenceMatch = fenceRegex.exec(lines[index].value)
    if (fence) {
      if (fenceMatch?.groups?.marker.startsWith(fence)) {
        fence = undefined
      }

      index += 1
      continue
    }

    if (fenceMatch?.groups) {
      fence = fenceMatch.groups.marker[0]
      index += 1
      continue
    }

    const opening = parseOpening(lines[index].value)
    if (!opening) {
      index += 1
      continue
    }

    index = transformAdmonition(lines, index, opening, listItemLines)
  }

  return lines
}

/**
 * Walks the original AST for source lines covered by list items so their
 * admonitions keep the required indentation.
 *
 * @param node - AST node or subtree to scan.
 * @param lines - Set to add the list-item ranges to.
 * @returns The populated set of one-based source line numbers.
 */
function collectListItemLines(node: unknown, lines = new Set<number>()) {
  if (!isPositionedNode(node)) return lines

  if (isListItemPositionedNode(node)) {
    const {
      position: {
        start: { line: startLine },
        end: { line: endLine },
      },
    } = node

    for (let line = startLine; line <= endLine; line += 1) {
      lines.add(line)
    }
  }

  if (Array.isArray(node.children)) {
    for (const child of node.children) collectListItemLines(child, lines)
  }

  return lines
}

/**
 * Marks candidate separators where a parsed blockquote crosses the original
 * boundary at the same nesting depth. Already separate blocks need no edit.
 *
 * @param lines - Converted lines carrying candidate separators.
 * @param tree - AST parsed from the current Markdown, including prior separators.
 * @returns Whether any separator was marked, so the caller can reparse.
 */
function addMissingSeparators(lines: Line[], tree: Root): boolean {
  const outputLineNumbers = new Map<number, number>()
  // Keyed by the parsed line immediately before each possible separator.
  const pending = new Map<
    number,
    { separator: Separator; openingLine: number; nextIsQuote: boolean }
  >()
  let outputLine = 0

  for (const [index, line] of lines.entries()) {
    outputLine += 1
    outputLineNumbers.set(line.line, outputLine)
    const { separator } = line
    if (!separator) continue
    if (separator.needed) {
      outputLine += 1
      continue
    }

    const openingLine = outputLineNumbers.get(separator.openingLine)
    if (openingLine === undefined) continue

    const next = lines[index + 1].value.slice(separator.prefix.length)
    pending.set(outputLine, {
      separator,
      openingLine,
      nextIsQuote: next[leadingWhitespace(next).length] === '>',
    })
  }

  if (pending.size === 0) return false

  const joinedQuotes = new Set<Separator>()
  const continuations = new Set<Separator>()

  /** Collects crossed boundaries in this subtree, given its ancestor quote depth. */
  function visit(node: Nodes, parentDepth: number): void {
    const depth = node.type === 'blockquote' ? parentDepth + 1 : parentDepth
    if (node.type === 'blockquote' && node.position) {
      const { start, end } = node.position
      const { line: firstLine } = start
      for (let line = firstLine; line < end.line; line += 1) {
        const candidate = pending.get(line)
        if (
          candidate?.separator.depth !== depth ||
          candidate.openingLine < firstLine
        ) {
          continue
        }

        const { separator, nextIsQuote } = candidate
        const needed = nextIsQuote ? joinedQuotes : continuations
        needed.add(separator)
      }
    }

    if ('children' in node) {
      for (const child of node.children) visit(child, depth)
    }
  }

  visit(tree, 0)

  // Split joined quotes first. Their contents determine whether a later line
  // can lazily continue a paragraph.
  const needed = joinedQuotes.size > 0 ? joinedQuotes : continuations
  for (const separator of needed) separator.needed = true
  return needed.size > 0
}

/** Copies the reparsed children and position into the existing root in place. */
function replaceRoot(tree: Root, nextTree: Root): void {
  tree.children = nextTree.children
  tree.position = nextTree.position
}

/** Checks whether a parser result is a root node with a children array. */
function isRoot(value: unknown): value is Root {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'root' &&
    'children' in value &&
    Array.isArray(value.children)
  )
}

/**
 * Convert Python-Markdown and MkDocs Material admonitions to blockquote callouts.
 *
 * @returns A transformer that scans the original file, reparses the converted
 * Markdown, and updates the current mdast root in place.
 *
 * @see https://github.com/lin-stephanie/remark-admonition-to-blockquote-callout
 */
const remarkAdmonitionToBlockquoteCallout: Plugin<[], Root> = function (
  this: Processor
) {
  return (tree, file) => {
    const markdown = getFileText(file)
    if (!markdown) return

    const lines = transformLines(
      splitLines(markdown),
      collectListItemLines(tree)
    )
    const nextMarkdown = linesToMarkdown(lines)
    if (nextMarkdown === markdown) return

    let nextTree = this.parse(nextMarkdown)
    while (isRoot(nextTree) && addMissingSeparators(lines, nextTree)) {
      nextTree = this.parse(linesToMarkdown(lines))
    }

    if (isRoot(nextTree)) replaceRoot(tree, nextTree)
  }
}

export default remarkAdmonitionToBlockquoteCallout
