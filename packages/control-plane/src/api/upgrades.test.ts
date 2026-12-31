import { once } from 'node:events'
import { connect, type AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetDatabase } from '../db/testing.js'
import { buildServer } from './server.js'
import { testDeps } from './testing.js'

/**
 * A CLIENT THAT GOES WHILE ITS UPGRADE IS CONSIDERED. Node takes its own listener off a socket as it hands it to `upgrade`, and
 * an `error` nobody listens for ends the process: anybody at all, signed in or not, could have ended the platform so.
 */
describe('an upgrade whose client resets the connection', () => {
  const uncaught: unknown[] = []
  const note = (error: unknown) => void uncaught.push(error)
  let others: NodeJS.UncaughtExceptionListener[] = []
  beforeEach(async () => {
    await resetDatabase()
    uncaught.length = 0
    others = process.listeners('uncaughtException')
    process.removeAllListeners('uncaughtException')
    process.on('uncaughtException', note)
  })
  afterEach(() => {
    process.removeAllListeners('uncaughtException')
    for (const one of others) process.on('uncaughtException', one)
  })

  it.each([
    ['/v1/projects/11111111-1111-4111-8111-111111111111/events'],
    ['/v1/agent-rooms/11111111-1111-4111-8111-111111111111/run'],
    ['/v1/nothing-here'],
  ])('ends nothing: %s', async (path) => {
    const app = await buildServer(await testDeps())
    await app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = app.server.address() as AddressInfo
    let upgrades = 0
    app.server.on('upgrade', () => upgrades++)
    try {
      const asked = Array.from({ length: 40 }, async (_, n) => {
        const socket = connect(port, '127.0.0.1')
        socket.on('error', () => {})
        await once(socket, 'connect')
        socket.write(
          `GET ${path} HTTP/1.1\r\nhost: x\r\nconnection: upgrade\r\nupgrade: websocket\r\n` +
            'authorization: Bearer nobody\r\nsec-websocket-version: 13\r\nsec-websocket-key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n',
        )
        // At another moment each: before it is looked at, as it is, and as it is answered.
        await new Promise((resolve) => setTimeout(resolve, n % 10))
        socket.resetAndDestroy()
      })
      await Promise.all(asked)
      await expect.poll(() => upgrades).toBe(40)
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(uncaught).toEqual([])
      expect((await fetch(`http://127.0.0.1:${port}/v1/me`)).status).toBe(401)
    } finally {
      await app.close()
    }
  })
})
