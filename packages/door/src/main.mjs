import { createInterface } from 'node:readline'
import { createDoor } from './door.mjs'

// THE PROGRAM. Its first line on standard input is { key, agentModel, appModels, missingSoFar }, and any later one
// { appModels } or { missingSoFar }. The key is nowhere else: not in an argument, the environment or a line of the log.
const at = (address) => {
  const [host, port] = address.split(':')
  return { host, port: Number(port) }
}
const { LISTEN, MODEL_AT, MIRROR_AT } = process.env
const log = (line) => process.stdout.write(JSON.stringify(line) + '\n')
// Never its message, which may hold what was asked.
process.on('uncaughtException', (error) => {
  log({ fault: error.name, code: error.code })
  process.exit(1)
})

let door
createInterface({ input: process.stdin }).on('line', (line) => {
  const said = JSON.parse(line)
  if (door === undefined) {
    const missing = said.missingSoFar ?? 0
    door = createDoor({
      ...{ key: said.key, agentModel: said.agentModel, appModels: said.appModels },
      ...{
        host: LISTEN,
        names: ['door', LISTEN],
        ports: { agent: 4100, app: 4101, mirror: 4102 },
      },
      ...{ model: at(MODEL_AT), mirror: at(MIRROR_AT), log, missingSoFar: missing },
    })
    door.listening.then(() => log({ event: 'listening', missing }))
    return
  }
  if (Number.isInteger(said.missingSoFar)) door.setMissing(said.missingSoFar)
  if (said.appModels) {
    door.setAppModels(said.appModels)
    log({ event: 'app models', appModels: said.appModels })
  }
})
