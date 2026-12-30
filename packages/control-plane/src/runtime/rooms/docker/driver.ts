import type { Socket } from 'node:net'
import { assertCreated, EngineError, type EngineClient } from '../../docker/engine.js'
import { createKeyedMutex } from '../../docker/keyed-mutex.js'
import {
  RoomError,
  type DoorOrders,
  type RoomDriver,
  type RoomSpec,
  type RoomState,
  type RoomWall,
} from '../room-driver.js'
import { freeFor, usedBy, withoutPackages } from './disk.js'
import { DoorLines, missingSoFar, startDoor } from './door-lines.js'
import { execute } from './execute.js'
import { putFiles } from './files.js'
import {
  A_ROOM,
  containerOf,
  labelled,
  labelsOf,
  networkOf,
  PROJECT,
  ROOM,
  VOLUMES,
  volumeOf,
  wholeOf,
  type Part,
} from './names.js'
import { DOORS, doorsNetwork, makeNetwork, type DoorsNetwork } from './network.js'
import { agentOf, databaseOf, doorOf, type Addresses, type Images } from './specs.js'
import { talk } from './talk.js'

const PARTS: Part[] = ['agent', 'door', 'database']
type Labelled = { Labels?: Record<string, string> | null }
interface Pieces {
  containers: (Labelled & { Names: string[]; State: string; ImageID: string })[]
  volumes: (Labelled & { Name: string })[]
  networks: (Labelled & {
    Name: string
    IPAM?: { Config?: { Subnet?: string }[] | null }
  })[]
}

export interface DockerRoomsOptions {
  engine: EngineClient
  /** The wall that is asked for. One that Docker cannot give is refused here, and never weakened. */
  wall: RoomWall
  images: Images
  doors?: DoorsNetwork
}

export async function createDockerRooms(
  options: DockerRoomsOptions,
): Promise<RoomDriver> {
  const { engine, wall, images, doors = DOORS } = options
  if (wall === 'gvisor') {
    const info = await engine.get<{ Runtimes?: Record<string, unknown> }>('/info')
    if (info?.Runtimes?.['runsc'] === undefined)
      throw new RoomError(
        'ROOM_WALL_TOO_WEAK',
        'gVisor is asked for, and Docker has no runtime named runsc',
        'Install gVisor on this machine, or accept `container` where only test accounts are.',
      )
  }
  const alone = createKeyedMutex()
  const said = new Map<string, DoorLines>()
  const reaches = new Map<string, Socket>()

  const linesOf = (id: string) => {
    if (!said.has(id)) said.set(id, new DoorLines())
    return said.get(id)!
  }
  const known = (id: string) => {
    if (!A_ROOM.test(id)) throw new Error('not the id of a room')
    return id
  }
  async function pieces(id?: string): Promise<Pieces> {
    const [containers, volumes, networks] = await Promise.all([
      engine.get<Pieces['containers']>(`/containers/json?all=1&${labelled(id)}`),
      engine.get<{ Volumes: Pieces['volumes'] | null }>(`/volumes?${labelled(id)}`),
      engine.get<Pieces['networks']>(`/networks?${labelled(id)}`),
    ])
    return {
      containers: containers ?? [],
      volumes: volumes?.Volumes ?? [],
      networks: networks ?? [],
    }
  }
  const partOf = (its: Pieces, id: string, part: Part) =>
    its.containers.find(({ Names }) => Names.includes(`/${containerOf(id, part)}`))
  function stateOf(its: Pieces, id: string): RoomState {
    if (its.containers.length + its.volumes.length + its.networks.length === 0)
      return 'gone'
    if (!its.volumes.some(({ Name }) => Name === wholeOf(id))) return 'part'
    return PARTS.every((part) => partOf(its, id, part)?.State === 'running')
      ? 'running'
      : 'stopped'
  }

  /** Stops what runs. The database is shut down first, by itself: cut off, it lost its last record 6 times in 15 (S8). */
  async function halt(id: string, its: Pieces) {
    reaches.get(id)?.destroy()
    reaches.delete(id)
    const database = containerOf(id, 'database')
    if (partOf(its, id, 'database')?.State === 'running')
      // It takes its own container with it, so how that command ends tells nothing.
      await execute(engine, database, [
        'mongod',
        '--shutdown',
        '--dbpath',
        '/data/db',
      ]).catch(() => {})
    await Promise.all(
      its.containers
        .filter(({ State }) => State === 'running' || State === 'paused')
        .map(({ Names }) => engine.post(`/containers/${Names[0]!.slice(1)}/stop?t=5`)),
    )
  }
  async function without(its: Pieces, volumes: boolean) {
    await Promise.all(
      its.containers.map(({ Names }) =>
        engine.del(`/containers/${Names[0]!.slice(1)}?force=true&v=true`),
      ),
    )
    for (const { Name } of its.networks) await engine.del(`/networks/${Name}`)
    if (volumes)
      for (const { Name } of its.volumes) await engine.del(`/volumes/${Name}?force=true`)
  }

  async function make(asked: { name: string; body: Record<string, unknown> }) {
    const image = String(asked.body['Image'])
    assertCreated(
      await engine.post(`/containers/create?name=${asked.name}`, asked.body),
      image,
      'ROOM_IMAGE_MISSING',
      'It must be on this machine: nothing is fetched as a room opens.',
    )
  }
  async function makeDoor(
    spec: RoomSpec,
    at: Addresses,
    orders: DoorOrders,
    missing: number,
  ) {
    const outside = await doorsNetwork(engine, doors)
    const door = containerOf(spec.id, 'door')
    await engine.del(`/containers/${door}?force=true&v=true`)
    await make(doorOf(spec, at, wall, { image: images.door, outside }))
    await engine.post(`/networks/${networkOf(spec.id)}/connect`, {
      Container: door,
      EndpointConfig: { IPAMConfig: { IPv4Address: at.door } },
    })
    const { key, agentModel, appModels } = orders
    const lines = linesOf(spec.id)
    reaches.get(spec.id)?.destroy()
    reaches.set(
      spec.id,
      await startDoor(
        engine,
        door,
        { key, agentModel, appModels, missingSoFar: missing },
        (line) => lines.say(line),
      ),
    )
  }
  async function databaseAnswers(id: string) {
    const ask = ['mongosh', '--quiet', '--eval', 'db.runCommand({ping:1}).ok']
    for (let i = 0; i < 60; i++) {
      const { lines } = await execute(engine, containerOf(id, 'database'), ask).catch(
        () => ({
          lines: [] as string[],
        }),
      )
      if (lines.at(-1) === '1') return
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw new Error('the database did not answer')
  }

  const addressesOf = (its: Pieces): Addresses | undefined => {
    const base = its.networks[0]?.IPAM?.Config?.[0]?.Subnet?.replace(/\.\d+\/\d+$/, '')
    return base === undefined
      ? undefined
      : { agent: `${base}.2`, door: `${base}.3`, database: `${base}.4` }
  }

  async function open(spec: RoomSpec, orders: DoorOrders): Promise<'new' | 'as-it-was'> {
    let its = await pieces(spec.id)
    let state = stateOf(its, spec.id)
    if (its.volumes.some(({ Labels }) => Labels?.[PROJECT] !== spec.projectId))
      throw new Error('a room of this id is another project’s')
    if (state === 'part') {
      await without(its, true)
      its = await pieces(spec.id)
      state = 'gone'
    }
    const missing = await missingSoFar(engine, containerOf(spec.id, 'door'))
    const at = addressesOf(its)
    if (state === 'running' && at !== undefined) {
      await makeDoor(spec, at, orders, missing)
      return 'as-it-was'
    }
    await halt(spec.id, its)
    await without(its, false)
    for (const kept of VOLUMES)
      await engine.post('/volumes/create', {
        Name: volumeOf(spec.id, kept),
        Labels: labelsOf(spec),
      })
    const addresses = await makeNetwork(engine, spec)
    await make(agentOf(spec, addresses, wall))
    await make(databaseOf(spec, addresses, wall, { image: images.database }))
    await Promise.all([
      engine.post(`/containers/${containerOf(spec.id, 'agent')}/start`),
      engine
        .post(`/containers/${containerOf(spec.id, 'database')}/start`)
        .then(() => databaseAnswers(spec.id)),
      makeDoor(spec, addresses, orders, missing),
    ])
    if (state === 'stopped') return 'as-it-was'
    await engine.post('/volumes/create', {
      Name: wholeOf(spec.id),
      Labels: labelsOf(spec),
    })
    return 'new'
  }

  /** Nothing that is thrown on holds what Docker was asked: the key is not in it, and need not be looked for. */
  const fault = (error: unknown, key?: string): Error => {
    if (error instanceof RoomError) return error
    const { message, hint, code } = error as Partial<EngineError>
    const plain = (text = '') => (key ? text.replaceAll(key, '[key]') : text)
    return new RoomError(
      code === 'ROOM_IMAGE_MISSING' ? 'ROOM_IMAGE_MISSING' : 'ROOM_ENGINE',
      plain(message),
      plain(hint) || 'Docker’s own words. `make doctor` checks it.',
    )
  }
  const agent = (id: string) => containerOf(known(id), 'agent')
  async function mustRun(id: string) {
    if (stateOf(await pieces(known(id)), id) !== 'running')
      throw new RoomError(
        'ROOM_NOT_RUNNING',
        'this room does not run',
        'Open it first: one is stopped when nobody has used it for a while.',
      )
  }

  return {
    wall,
    open: (spec, orders) =>
      alone(known(spec.id), async () => {
        try {
          return await open(spec, orders)
        } catch (error) {
          // What it kept stays, when it was whole once. The rest goes, or the next look finds it.
          const its = await pieces(spec.id).catch(() => null)
          if (its !== null) {
            const whole = stateOf(its, spec.id) !== 'part'
            await halt(spec.id, its).catch(() => {})
            await without(its, !whole).catch(() => {})
          }
          throw fault(error, orders.key)
        }
      }),
    order: (id, { appModels }) =>
      alone(known(id), async () => {
        await mustRun(id)
        const door = reaches.get(id)
        if (door === undefined || door.destroyed)
          throw new RoomError(
            'ROOM_NOT_RUNNING',
            'this room’s door is out of reach',
            'Open it again.',
          )
        door.write(`${JSON.stringify({ appModels })}\n`)
      }),
    state: async (id) => stateOf(await pieces(known(id)), id),
    async put(id, where, files) {
      await mustRun(id)
      if (files.length > 0) await putFiles(engine, agent(id), where, files)
    },
    run: (id, command) => talk(engine, agent(id), command, { cwd: '/workspace' }),
    door: (id, after, on) => linesOf(known(id)).listen(after, on),
    used: (id) => usedBy(engine, known(id)),
    free: () => freeFor(engine, images.door),
    lighten: (id) =>
      alone(known(id), async () => {
        const its = await pieces(id)
        if (stateOf(its, id) === 'gone') return
        await halt(id, its)
        const projectId = its.volumes[0]?.Labels?.[PROJECT] ?? ''
        // Its containers hold its volumes: they are made again as it opens. The door's stays, for what it counted.
        for (const part of ['agent', 'database'] as const)
          await engine.del(`/containers/${containerOf(id, part)}?force=true&v=true`)
        for (const kept of ['db', 'dbconf'] as const)
          await engine.del(`/volumes/${volumeOf(id, kept)}?force=true`)
        await withoutPackages(engine, images.door, { id, projectId })
      }),
    rest: (id) => alone(known(id), async () => halt(id, await pieces(id))),
    remove: (id) =>
      alone(known(id), async () => {
        const its = await pieces(id)
        reaches.get(id)?.destroy()
        reaches.delete(id)
        await without(its, true)
        said.delete(id)
      }),
    async all() {
      const its = await pieces()
      const every = [...its.containers, ...its.volumes, ...its.networks]
      const ids = new Map(
        every.map(({ Labels }) => [Labels?.[ROOM] ?? '', Labels?.[PROJECT] ?? '']),
      )
      const mine = (id: string) => (one: Labelled) => one.Labels?.[ROOM] === id
      return [...ids].map(([id, projectId]) => ({
        id,
        projectId,
        state: stateOf(
          {
            containers: its.containers.filter(mine(id)),
            volumes: its.volumes.filter(mine(id)),
            networks: its.networks.filter(mine(id)),
          },
          id,
        ),
      }))
    },
  }
}
