import remarkParse from 'remark-parse'
import { readSync } from 'to-vfile'
import { unified } from 'unified'
import { test, expect } from 'vitest'

import remarkAdmonitionToBlockquoteCallout from '../src/index.js'

function stripPositions(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripPositions(item))
  }

  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'position')
        .map(([key, child]) => [key, stripPositions(child)])
    )
  }

  return value
}

function run(name: string) {
  const processor = unified()
    .use(remarkParse)
    .use(remarkAdmonitionToBlockquoteCallout)

  const inputFile = readSync(`./test/fixtures/${name}/input.md`)
  const inputTree = processor.runSync(processor.parse(inputFile), inputFile)

  const outputTree = unified()
    .use(remarkParse)
    .parse(readSync(`./test/fixtures/${name}/output.md`))

  test(name, () => {
    expect(stripPositions(inputTree)).toStrictEqual(stripPositions(outputTree))
  })
}

run('basic')
run('customTitle')
run('emptyTitle')
run('collapsibleClosed')
run('collapsibleOpen')
run('nested')
run('codeFence')
run('superfences')
run('tabsAndIndent')
run('additionalCssClass')
run('unsupportedInlineBlock')
run('unsupportedInlineBlockStart')
run('multipleBlocks')
run('complexMixed')
run('listItemAdmonition')
run('admonitionBoundaries')
run('listAdmonitionBoundaries')
