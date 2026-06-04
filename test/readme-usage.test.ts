import { remark } from 'remark'
import { read } from 'to-vfile'
import { expect, test } from 'vitest'

import remarkAdmonitionToBlockquoteCallout from '../src/index.js'

function run(name: string) {
  test(name, async () => {
    const input = String(
      await remark()
        .use(remarkAdmonitionToBlockquoteCallout)
        .process(await read(`./test/fixtures/${name}/input.md`))
    )

    const output = String(
      await remark().process(await read(`./test/fixtures/${name}/output.md`))
    )

    expect(input).toBe(output)
  })
}

run('readmeUsageExample')
