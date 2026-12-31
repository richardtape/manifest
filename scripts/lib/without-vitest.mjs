// The platform's test helpers share files with test contracts, which import `vitest`, and it will not load outside a run of its
// own. A server made of those helpers (scripts/rooms-test-server.sh) calls none of it: so here it is, empty.
import { registerHooks } from 'node:module'

const NAMES = [
  ...['describe', 'it', 'test', 'expect', 'vi', 'inject'],
  ...['beforeAll', 'beforeEach', 'afterAll', 'afterEach', 'onTestFinished'],
]
const never = `() => { throw new Error('there is no test run here') }`
const EMPTY = `data:text/javascript,${encodeURIComponent(
  NAMES.map(
    (name) =>
      `export const ${name} = Object.assign(${never}, { skip: ${never}, skipIf: () => () => {}, runIf: () => () => {} })`,
  ).join('\n'),
)}`
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'vitest'
      ? { url: EMPTY, shortCircuit: true }
      : next(specifier, context),
})
