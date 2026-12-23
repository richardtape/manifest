// A page, for live.mongo.test.ts: `follow` as it ships, on Node's own EventSource (its flag is
// --experimental-eventsource). It sends the test each count it reads.
import { follow } from './browser.js'

const [at, channel, reads] = process.argv.slice(2)
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
follow(`${at}/news/${channel}`, async () => {
  const answer = await fetch(`${reads}/count/${channel}`)
  if (!answer.ok) throw new Error(`the count: ${answer.status}`)
  process.send(await answer.json())
})
