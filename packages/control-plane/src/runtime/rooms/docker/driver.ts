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
  type Owned,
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
  /** Whose rooms these are. It sees and touches no other's, on a Docker that several share. */
  owner: string
  doors?: DoorsNetwork
}

export async function createDockerRooms(
  options: DockerRoomsOptions,
): Promise<RoomDriver> {
  const { engine, wall, images, owner, doors = DOORS } = options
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
  /** The names a room had used up, for as long as it has no door that says so. */
  const counted = new Map<string, number>()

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
      engine.get<Pieces['containers']>(`/containers/json?all=1&${labelled(owner, id)}`),
      engine.get<{ Volumes: Pieces['volumes'] | null }>(
        `/volumes?${labelled(owner, id)}`,
      ),
      engine.get<Pieces['networks']>(`/networks?${labelled(owner, id)}`),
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
    // The door first: with it the key is gone, whatever else takes its time.
    const door = partOf(its, id, 'door')
    if (door?.State === 'running')
      await engine.post(`/containers/${containerOf(id, 'door')}/stop?t=2`)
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
        .filter((one) => one !== door)
        .filter(({ State }) => State === 'running' || State === 'paused')
        .map(({ Names }) => engine.post(`/containers/${Names[0]!.slice(1)}/stop?t=5`)),
    )
  }
  /** `kept`: its volumes stay, and its door, whose log says how many names the room has used up. */
  async function without(its: Pieces, kept: { id: string } | null) {
    const stays = kept === null ? null : `/${containerOf(kept.id, 'door')}`
    await Promise.all(
      its.containers
        .filter(({ Names }) => stays === null || !Names.includes(stays))
        .map(({ Names }) =>
          engine.del(`/containers/${Names[0]!.slice(1)}?force=true&v=true`),
        ),
    )
    for (const { Name } of its.networks) await engine.del(`/networks/${Name}`)
    if (kept === null)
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
  /** In place of the last one, and it goes on counting names from there. */
  async function makeDoor(spec: Owned, at: Addresses, orders: DoorOrders) {
    const outside = await doorsNetwork(engine, doors)
    const door = containerOf(spec.id, 'door')
    reaches.get(spec.id)?.destroy()
    // Stopped before it is read, or it would let more names out after.
    await engine.post(`/containers/${door}/stop?t=2`)
    const missing = Math.max(await missingSoFar(engine, door), counted.get(spec.id) ?? 0)
    counted.set(spec.id, missing)
    await engine.del(`/containers/${door}?force=true&v=true`)
    await make(doorOf(spec, at, wall, { image: images.door, outside, missing }))
    // From here its own container has the count.
    counted.delete(spec.id)
    await engine.post(`/networks/${networkOf(spec.id)}/connect`, {
      Container: door,
      EndpointConfig: { IPAMConfig: { IPv4Address: at.door } },
    })
    const { key, agentModel, appModels } = orders
    const lines = linesOf(spec.id)
    const given = { key, agentModel, appModels, missingSoFar: missing }
    reaches.set(spec.id, await startDoor(engine, door, given, (line) => lines.say(line)))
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

  const anothers = (its: Pieces, { projectId }: RoomSpec) =>
    [...its.containers, ...its.volumes, ...its.networks].some(
      ({ Labels }) => Labels?.[PROJECT] !== projectId,
    )

  async function open(
    spec: Owned,
    orders: DoorOrders,
    was: Pieces,
  ): Promise<'new' | 'as-it-was'> {
    const at = addressesOf(was)
    if (stateOf(was, spec.id) === 'running' && at !== undefined) {
      await makeDoor(spec, at, orders)
      // Looked at again: one that ran out of memory is said to run for a moment longer, and would be answered as open
      // with nobody in it. Then it is woken as any other that stopped.
      was = await pieces(spec.id)
      if (stateOf(was, spec.id) === 'running') return 'as-it-was'
    }
    const state = stateOf(was, spec.id)
    if (state !== 'part') await halt(spec.id, was)
    await without(was, state === 'part' ? null : spec)
    for (const kept of VOLUMES)
      await engine.post('/volumes/create', {
        Name: volumeOf(spec.id, kept),
        Labels: labelsOf(spec),
      })
    const addresses = await makeNetwork(engine, spec)
    await make(agentOf(spec, addresses, wall))
    await make(databaseOf(spec, addresses, wall, { image: images.database }))
    // Every one to its end: whoever clears up after a failure must find nothing still at work.
    const ended = await Promise.allSettled([
      engine.post(`/containers/${containerOf(spec.id, 'agent')}/start`),
      engine
        .post(`/containers/${containerOf(spec.id, 'database')}/start`)
        .then(() => databaseAnswers(spec.id)),
      makeDoor(spec, addresses, orders),
    ])
    for (const one of ended) if (one.status === 'rejected') throw one.reason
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
    if (code === 'ROOM_IMAGE_MISSING')
      return new RoomError('ROOM_IMAGE_MISSING', plain(message), plain(hint))
    return new RoomError(
      'ROOM_ENGINE',
      plain(message),
      plain(hint) || 'Docker’s own words. `make doctor` checks it.',
    )
  }
  const thrown = (error: unknown): never => {
    throw fault(error)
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
        const was = await pieces(spec.id).catch(thrown)
        // Before anything is touched, and outside what clears up: it is somebody else's.
        if (anothers(was, spec))
          throw new RoomError(
            'ROOM_OF_ANOTHER',
            'a room of this id is another project’s',
            'Each piece of work has a room of its own.',
          )
        try {
          return await open({ ...spec, owner }, orders, was)
        } catch (error) {
          // One that ran goes on running, without a door: only that was being made again.
          if (stateOf(was, spec.id) !== 'running') {
            // What it kept stays, when it was whole once. The rest goes, or the next look finds it.
            const its = await pieces(spec.id).catch(() => null)
            if (its !== null) {
              const whole = stateOf(its, spec.id) !== 'part'
              await halt(spec.id, its).catch(() => {})
              await without(its, whole ? spec : null).catch(() => {})
            }
          }
          throw fault(error, orders.key)
        }
      }),
    order: (id, { appModels }) =>
      alone(known(id), async () => {
        await mustRun(id)
        const door = reaches.get(id)
        const far = () =>
          new RoomError(
            'ROOM_NOT_RUNNING',
            'this room’s door is out of reach',
            'Open it again.',
          )
        if (door === undefined || door.destroyed) throw far()
        const wanted = JSON.stringify(appModels)
        await new Promise<void>((resolve, reject) => {
          const late = setTimeout(() => {
            stop()
            reject(far())
          }, 5_000)
          // Only what it says from now on.
          const stop = linesOf(id).listen(Number.MAX_SAFE_INTEGER, ({ line }) => {
            if (line['event'] !== 'app models') return
            if (JSON.stringify(line['appModels']) !== wanted) return
            clearTimeout(late)
            stop()
            resolve()
          })
          door.write(`${JSON.stringify({ appModels })}\n`)
        })
      }).catch(thrown),
    state: async (id) => stateOf(await pieces(known(id)).catch(thrown), id),
    async put(id, where, files) {
      await mustRun(id).catch(thrown)
      if (files.length > 0) await putFiles(engine, agent(id), where, files).catch(thrown)
    },
    run: (id, command) => talk(engine, agent(id), command, { cwd: '/workspace' }),
    door: (id, after, on) => said.get(known(id))?.listen(after, on) ?? (() => {}),
    used: (id) => usedBy(engine, known(id)).catch(thrown),
    free: () => freeFor(engine, images.door).catch(thrown),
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
        await withoutPackages(engine, images.door, { id, projectId, owner })
      }).catch(thrown),
    rest: (id) => alone(known(id), async () => halt(id, await pieces(id))).catch(thrown),
    remove: (id) =>
      alone(known(id), async () => {
        const its = await pieces(id)
        reaches.get(id)?.destroy()
        reaches.delete(id)
        await without(its, null)
        said.delete(id)
        counted.delete(id)
      }).catch(thrown),
    async all() {
      const its = await pieces().catch(thrown)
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
