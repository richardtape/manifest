import { afterAll, beforeAll, expect, it } from 'vitest'
import { describeDocker } from '../../docker/docker-tier.js'
import { KEY, linesOf, ORDERS, read, roomContract } from '../contract.js'
import type { DoorLine, RoomSpec } from '../room-driver.js'
import { putFiles } from './files.js'
import { containerOf, ROOM_DOOR_IMAGE } from './names.js'
import { createDockerRooms } from './driver.js'
import { DATABASE, docker, leftOf, roomsForTests, type RoomsForTests } from './testing.js'

describeDocker('rooms in Docker', () => {
  let its: RoomsForTests
  beforeAll(async () => {
    its = await roomsForTests('driver', '10.99.250.0/24')
  })
  afterAll(async () => {
    for (const id of ['one', 'two', 'half']) await its?.rooms.remove(id)
    await its?.close()
  })
  const spec = (id: string): RoomSpec => ({ id, projectId: 'p1', image: its.image })
  const sh = async (id: string, script: string) => {
    const one = its.rooms.run(id, ['sh', '-c', script])
    const lines = await linesOf(one)
    return { lines, code: await one.closed, aside: one.aside() }
  }
  const mongo = (id: string, script: string) =>
    docker(['exec', containerOf(id, 'database'), 'mongosh', '--quiet', '--eval', script])

  roomContract('Docker', async () => its)

  it('makes one room for two who open it at once', async () => {
    const both = await Promise.all([
      its.rooms.open(spec('one'), ORDERS),
      its.rooms.open(spec('one'), ORDERS),
    ])
    expect(both.sort()).toEqual(['as-it-was', 'new'])
    expect((await leftOf('one')).length).toBe(3 + 6 + 1)
  })
  it('sees its own rooms alone: another platform on this Docker keeps its own', async () => {
    const other = await createDockerRooms({
      ...{ engine: its.engine, wall: its.wall, doors: its.doors },
      ...{ owner: 'another', images: { door: ROOM_DOOR_IMAGE, database: DATABASE } },
    })
    expect((await its.rooms.all()).map(({ id }) => id)).toContain('one')
    expect(await other.all()).toEqual([])
    expect(await other.state('one')).toBe('gone')
    await other.remove('one')
    expect(await its.rooms.state('one')).toBe('running')
  })
  it('leads out by the door alone: the agent’s model, the app’s, and the mirror', async () => {
    const heard: DoorLine[] = []
    const stop = its.rooms.door('one', 0, (line) => heard.push(line))
    const ask = (port: number, model: string) =>
      `node -e "fetch('http://door:${port}/v1/chat/completions',{method:'POST',body:JSON.stringify({model:'${model}',messages:[{role:'user',content:'WORDS'}]})}).then(r=>console.log(r.status))"`
    const status = async (script: string) => (await sh('one', script)).lines.at(-1)
    expect(await status(ask(4100, 'big'))).toBe('200')
    expect(await status(ask(4100, 'small'))).toBe('403')
    expect(await status(ask(4101, 'small'))).toBe('200')
    expect(await status(ask(4101, 'other'))).toBe('403')
    await its.rooms.order('one', { appModels: ['other'] })
    await expect.poll(() => status(ask(4101, 'other'))).toBe('200')
    expect(await status(ask(4101, 'small'))).toBe('403')
    expect(
      await status(
        `node -e "fetch('http://door:4102/qrcode').then(r=>console.log(r.status))"`,
      ),
    ).toBe('200')
    stop()
    expect(heard.map(({ line }) => line['status'])).toEqual(
      expect.arrayContaining([200, 403]),
    )
    expect(JSON.stringify(heard)).not.toContain('WORDS')
    expect(await docker(['logs', its.doors.model.container])).toContain(`Bearer ${KEY}`)
  })
  it('keeps a record that was written just before it rested, in the database', async () => {
    for (let i = 0; i < 3; i++) {
      await mongo('one', `db.a.insertOne({i:${i}})`)
      await its.rooms.rest('one')
      await its.rooms.open(spec('one'), ORDERS)
      expect(await mongo('one', 'db.a.countDocuments()')).toBe(String(i + 1))
    }
  })
  it('is found, and woken, by another control plane after its containers were stopped from outside', async () => {
    await its.rooms.put('one', 'workspace', [
      { path: 'kept.txt', bytes: Buffer.from('kept') },
    ])
    const names = (['agent', 'door', 'database'] as const).map((part) =>
      containerOf('one', part),
    )
    await docker(['stop', '-t', '1', ...names])
    const next = await its.again()
    expect(await next.state('one')).toBe('stopped')
    expect(await next.open(spec('one'), ORDERS)).toBe('as-it-was')
    expect(await read(next, 'one', '/workspace/kept.txt')).toBe('kept')
    // This test's own driver has lost its hold of the door, and takes it up as anybody does.
    expect(await its.rooms.open(spec('one'), ORDERS)).toBe('as-it-was')
  })
  it('goes on counting the names that do not exist, by a new door', async () => {
    const heard: DoorLine[] = []
    const stop = its.rooms.door('one', 0, (line) => heard.push(line))
    await docker(['exec', its.doors.mirror.container, 'true'])
    await docker(['stop', '-t', '0', its.doors.mirror.container])
    await sh(
      'one',
      `node -e "fetch('http://door:4102/not-there').then(r=>console.log(r.status))"`,
    )
    await docker(['start', its.doors.mirror.container])
    stop()
    expect(heard.some(({ line }) => line['missing'] === 1)).toBe(true)
    await its.rooms.rest('one')
    await its.rooms.open(spec('one'), ORDERS)
    expect(await docker(['logs', containerOf('one', 'door')])).toContain('"missing":1')
  })
  it('leaves nothing of a room whose making failed, and the next try makes it', async () => {
    const none = { ...spec('half'), image: 'manifest-no-such-image:local' }
    await expect(its.rooms.open(none, ORDERS)).rejects.toMatchObject({
      code: 'ROOM_IMAGE_MISSING',
    })
    expect(await leftOf('half')).toEqual([])
    // The control plane died half-way: a part of it is there, and nobody knows.
    await docker([
      'volume',
      'create',
      '--label',
      'manifest.room=half',
      '--label',
      'manifest.room.project=p1',
      '--label',
      `manifest.room.owner=${its.owner}`,
      'mf-room-half-work',
    ])
    expect(await its.rooms.state('half')).toBe('part')
    expect(await its.rooms.all()).toContainEqual({
      id: 'half',
      projectId: 'p1',
      state: 'part',
    })
    expect(await its.rooms.open(spec('half'), ORDERS)).toBe('new')
    await its.rooms.remove('half')
    expect(await leftOf('half')).toEqual([])
  })
  it('keeps what a room held when waking it fails', async () => {
    await its.rooms.rest('one')
    const none = { ...spec('one'), image: 'manifest-no-such-image:local' }
    await expect(its.rooms.open(none, ORDERS)).rejects.toMatchObject({
      code: 'ROOM_IMAGE_MISSING',
    })
    expect(await its.rooms.open(spec('one'), ORDERS)).toBe('as-it-was')
    expect(await read(its.rooms, 'one', '/workspace/kept.txt')).toBe('kept')
  })
  it('is not led out of the workspace by a link that the agent left', async () => {
    await its.rooms.put('one', 'job', [{ path: 'brief.md', bytes: Buffer.from('ours') }])
    await sh('one', 'ln -s /job /workspace/out; ln -s /job/brief.md /workspace/brief')
    await its.rooms
      .put('one', 'workspace', [{ path: 'out/brief.md', bytes: Buffer.from('theirs') }])
      .catch(() => {})
    await its.rooms
      .put('one', 'workspace', [{ path: 'brief', bytes: Buffer.from('theirs') }])
      .catch(() => {})
    expect(await read(its.rooms, 'one', '/job/brief.md')).toBe('ours')
    expect((await sh('one', 'echo x > /job/brief.md')).code).not.toBe(0)
  })
  it('ends a program that reads nothing when its talk is dropped, and leaves what that started', async () => {
    const one = its.rooms.run('one', [
      'sh',
      '-c',
      'sleep 4321 & echo on; exec sleep 1234',
    ])
    await one.lines[Symbol.asyncIterator]().next()
    const runs = async (what: string) =>
      (await sh('one', `pgrep -xf 'sleep ${what}' | wc -l`)).lines[0]?.trim()
    expect(await runs('1234')).toBe('1')
    one.drop()
    await expect.poll(() => runs('1234'), { timeout: 10_000 }).toBe('0')
    expect(await runs('4321')).toBe('1')
    await sh('one', 'pkill -xf "sleep 4321"')
  })
  it('knows what it holds, and can be made lighter', async () => {
    await sh(
      'one',
      'mkdir -p node_modules/a && dd if=/dev/zero of=node_modules/a/big bs=1M count=80 2>/dev/null; chmod 500 node_modules/a',
    )
    const heavy = await its.rooms.used('one')
    expect(heavy).toBeGreaterThan(80 * 1024 * 1024)
    expect((await its.rooms.free()).bytes).toBeGreaterThan(1024 ** 3)
    expect((await its.rooms.free()).files).toBeGreaterThan(1_000)
    await its.rooms.lighten('one')
    expect(await its.rooms.state('one')).toBe('stopped')
    expect(await its.rooms.open(spec('one'), ORDERS)).toBe('as-it-was')
    expect(await its.rooms.used('one')).toBeLessThan(heavy - 80 * 1024 * 1024)
    expect(await read(its.rooms, 'one', '/workspace/kept.txt')).toBe('kept')
    expect(await mongo('one', 'db.a.countDocuments()')).toBe('0')
  })
  it('gives up on files that a room will not take, and says so', async () => {
    const one = its.rooms.run('one', [
      ...['sh', '-c', 'echo on; while true; do pkill -STOP tar; sleep 0.01; done'],
    ])
    await one.lines[Symbol.asyncIterator]().next()
    const large = [{ path: 'large.bin', bytes: Buffer.alloc(20 * 1024 * 1024) }]
    const container = containerOf('one', 'agent')
    await expect(
      putFiles(its.engine, container, 'workspace', large, 3_000),
    ).rejects.toThrow('in time')
    one.drop()
    await sh('one', 'pkill -KILL tar')
  })
  it('keeps the count of names through a failed waking, and through a door that ended by itself', async () => {
    const ask = `node -e "fetch('http://door:4102/not-there-either').then(r=>console.log(r.status))"`
    await docker(['stop', '-t', '0', its.doors.mirror.container])
    await sh('one', ask)
    await docker(['start', its.doors.mirror.container])
    await its.rooms.rest('one')
    const none = { ...spec('one'), image: 'manifest-no-such-image:local' }
    await expect(its.rooms.open(none, ORDERS)).rejects.toThrow()
    await its.rooms.open(spec('one'), ORDERS)
    expect(await docker(['logs', containerOf('one', 'door')])).toMatch(
      /"event":"listening","missing":2/,
    )
  })
  it('leaves an agent at work alone when only its door could not be made again', async () => {
    await docker(['stop', '-t', '0', its.doors.model.container])
    const one = its.rooms.run('one', ['sh', '-c', 'echo on; exec sleep 300'])
    await one.lines[Symbol.asyncIterator]().next()
    await docker([
      'network',
      'disconnect',
      '-f',
      its.doors.name,
      its.doors.model.container,
    ])
    await expect(its.rooms.open(spec('one'), ORDERS)).rejects.toMatchObject({
      code: 'ROOM_ENGINE',
    })
    expect((await sh('one', "pgrep -xf 'sleep 300' | wc -l")).lines[0]?.trim()).toBe('1')
    await docker(['start', its.doors.model.container])
    expect(await its.rooms.open(spec('one'), ORDERS)).toBe('as-it-was')
    one.drop()
  })
})
