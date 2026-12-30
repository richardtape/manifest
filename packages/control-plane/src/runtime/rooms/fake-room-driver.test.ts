import { expect, it } from 'vitest'
import { ORDERS, roomContract } from './contract.js'
import { createFakeRooms } from './fake-room-driver.js'

roomContract('the pretend rooms', async () => ({
  rooms: createFakeRooms(),
  image: 'any',
}))

it('gives a door’s lines again from where the listener was, and the new ones', async () => {
  const rooms = createFakeRooms()
  await rooms.open({ id: 'a', projectId: 'p', image: 'i' }, ORDERS)
  const heard: { n: number; line: Record<string, unknown> }[] = []
  const stop = rooms.door('a', 0, (line) => heard.push(line))
  rooms.say('a', { status: 200 })
  rooms.say('a', { status: 429 })
  stop()
  rooms.say('a', { status: 401 })
  const later: number[] = []
  rooms.door('a', heard[1]!.n, ({ line }) => later.push(line['status'] as number))
  rooms.say('a', { status: 500 })
  expect(heard.map(({ line }) => line['status'])).toEqual([200, 429])
  expect(later).toEqual([401, 500])
})
