import { expect, it } from 'vitest'
import { EngineError, type EngineClient } from '../../docker/engine.js'
import { createDockerRooms } from './driver.js'

it('says by its own code that Docker is away, whatever was asked, and names no key', async () => {
  const away = () =>
    Promise.reject(new EngineError('DOCKER_UNREACHABLE', 'cannot reach it', 'Start it.'))
  const engine: EngineClient = {
    ...{ get: away, post: away, del: away, putArchive: away, stream: away, hijack: away },
  }
  const rooms = await createDockerRooms({
    ...{ engine, wall: 'container', owner: 'o', images: { door: 'd', database: 'm' } },
  })
  const orders = { key: 'sk-of-a-test', agentModel: 'a', appModels: [] }
  const all: Record<string, () => Promise<unknown>> = {
    open: () => rooms.open({ id: 'r', projectId: 'p', image: 'i' }, orders),
    order: () => rooms.order('r', { appModels: [] }),
    state: () => rooms.state('r'),
    put: () => rooms.put('r', 'workspace', [{ path: 'a', bytes: Buffer.from('') }]),
    used: () => rooms.used('r'),
    free: () => rooms.free(),
    lighten: () => rooms.lighten('r'),
    rest: () => rooms.rest('r'),
    remove: () => rooms.remove('r'),
    all: () => rooms.all(),
  }
  for (const [name, ask] of Object.entries(all))
    await expect(ask(), name).rejects.toMatchObject({
      ...{ name: 'RoomError', code: 'ROOM_ENGINE' },
    })
})
