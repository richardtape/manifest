import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DoorOrders, RoomDriver, RoomSpec, Talk } from './room-driver.js'

export const KEY = 'sk-a-key-of-the-test-0123456789'
export const ORDERS: DoorOrders = { key: KEY, agentModel: 'big', appModels: ['small'] }
export const linesOf = async (one: Talk) => {
  const got: string[] = []
  for await (const line of one.lines) got.push(line)
  return got
}
export const read = async (rooms: RoomDriver, id: string, path: string) => {
  const one = rooms.run(id, ['cat', path])
  const lines = await linesOf(one)
  return (await one.closed) === 0 ? lines.join('\n') : null
}

/** WHAT EVERY DRIVER OF ROOMS DOES. The fake is held to it, and whoever writes one for another runtime. */
export function roomContract(
  name: string,
  given: () => Promise<{ rooms: RoomDriver; image: string }>,
) {
  describe(`${name}: what a room does`, () => {
    let rooms: RoomDriver
    let spec: RoomSpec
    const id = `contract-${Date.now().toString(36)}`
    const file = (path: string, text: string) => ({ path, bytes: Buffer.from(text) })
    beforeAll(async () => {
      const it = await given()
      rooms = it.rooms
      spec = { id, projectId: 'p1', image: it.image }
    })
    afterAll(() => rooms?.remove(id))

    it('opens once, and is found', async () => {
      expect(await rooms.state(id)).toBe('gone')
      expect(await rooms.open(spec, ORDERS)).toBe('new')
      expect(await rooms.state(id)).toBe('running')
      expect(await rooms.open(spec, ORDERS)).toBe('as-it-was')
      expect(await rooms.all()).toContainEqual({ id, projectId: 'p1', state: 'running' })
    })
    it('talks both ways with a program', async () => {
      const one = rooms.run(id, ['sh', '-c', 'while read -r l; do echo "got $l"; done'])
      const lines = one.lines[Symbol.asyncIterator]()
      one.write('one')
      expect((await lines.next()).value).toBe('got one')
      one.end()
      expect(await one.closed).toBe(0)
    })
    it('takes files, in folders that were not there, and of a long name', async () => {
      const long = `${'folder-of-a-long-name/'.repeat(8)}é.txt`
      await rooms.put(id, 'workspace', [file('a/b.txt', 'one'), file(long, 'two')])
      await rooms.put(id, 'job', [file('brief.md', 'the job')])
      await rooms.put(id, 'home', [file('.settings', 'three')])
      expect(await read(rooms, id, '/workspace/a/b.txt')).toBe('one')
      expect(await read(rooms, id, `/workspace/${long}`)).toBe('two')
      expect(await read(rooms, id, '/job/brief.md')).toBe('the job')
      expect(await read(rooms, id, '/home/agent/.settings')).toBe('three')
    })
    it.each(['../x', '/etc/x', 'a/../../x', 'a//b', './a', '', 'a\0b', 'a\nb'])(
      'refuses the path %j',
      async (path) => {
        await expect(rooms.put(id, 'workspace', [file(path, 'x')])).rejects.toMatchObject(
          {
            code: 'ROOM_PATH_REFUSED',
          },
        )
      },
    )
    it('rests, and wakes with what it kept', async () => {
      await rooms.rest(id)
      await rooms.rest(id)
      expect(await rooms.state(id)).toBe('stopped')
      await expect(rooms.put(id, 'job', [file('x', 'x')])).rejects.toMatchObject({
        code: 'ROOM_NOT_RUNNING',
      })
      await expect(rooms.run(id, ['cat', '/job/brief.md']).closed).rejects.toMatchObject({
        code: 'ROOM_NOT_RUNNING',
      })
      expect(await rooms.open(spec, ORDERS)).toBe('as-it-was')
      expect(await read(rooms, id, '/workspace/a/b.txt')).toBe('one')
      expect(await read(rooms, id, '/job/brief.md')).toBe('the job')
      expect(await read(rooms, id, '/home/agent/.settings')).toBeNull()
    })
    it('is refused to another project, which changes nothing of it', async () => {
      await expect(
        rooms.open({ ...spec, projectId: 'p2' }, ORDERS),
      ).rejects.toMatchObject({
        code: 'ROOM_OF_ANOTHER',
      })
      expect(await rooms.state(id)).toBe('running')
      expect(await read(rooms, id, '/workspace/a/b.txt')).toBe('one')
    })
    it('goes, with all it kept', async () => {
      await rooms.remove(id)
      await rooms.remove(id)
      expect(await rooms.state(id)).toBe('gone')
      expect((await rooms.all()).map((one) => one.id)).not.toContain(id)
      expect(await rooms.open(spec, ORDERS)).toBe('new')
      expect(await read(rooms, id, '/workspace/a/b.txt')).toBeNull()
    })
  })
}
