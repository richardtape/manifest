import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  createEngineClient,
  resolveSocketPath,
  type EngineClient,
} from '../../docker/engine.js'
import type { RoomDriver, RoomWall } from '../room-driver.js'
import { createDockerRooms } from './driver.js'
import { ROOM_DOOR_IMAGE } from './names.js'
import type { DoorsNetwork, Neighbour } from './network.js'

const run = promisify(execFile)
export const DATABASE = 'mongodb/mongodb-community-server:7.0.28-ubi8'
const AGENT = 'manifest-room-test-agent:local'
const DOOR = ROOM_DOOR_IMAGE
const OURS = 'manifest.room.test'

/** Everything an image of a room must have, and no more: the folders, the user 1001, a shell and tar. */
const DOCKERFILE = `FROM node:24-alpine
RUN adduser -D -u 1001 agent && mkdir -p /workspace /sessions /job /home/agent && chown 1001:1001 /workspace /sessions /home/agent
USER 1001:1001
WORKDIR /workspace
CMD ["sleep", "infinity"]
`

export const docker = async (args: string[], input?: string): Promise<string> => {
  const running = run('docker', args, { maxBuffer: 64 * 1024 * 1024, timeout: 100_000 })
  if (input !== undefined) running.child.stdin?.end(input)
  return (await running).stdout.trim()
}

/** Answers `hello` to whoever asks, on that port: what stands for the gateway and the mirror. */
const ANSWERS = (port: number) =>
  `require('http').createServer((q,r)=>{q.resume();q.on('end',()=>{console.log(q.method+' '+q.url+' '+(q.headers.authorization??''));r.setHeader('content-type','application/json');r.end('{"hello":1}')})}).listen(${port},'0.0.0.0')`

export interface RoomsForTests {
  rooms: RoomDriver
  engine: EngineClient
  image: string
  wall: RoomWall
  doors: DoorsNetwork
  /** Whose rooms these are. */
  owner: string
  /** A driver of its own over the same Docker, as after a restart of the control plane. */
  again(): Promise<RoomDriver>
  close(): Promise<void>
}

/**
 * Rooms on a doors' network of the test's own, whose gateway and mirror are pretend. The platform's stay as they are.
 * `given`: a container that runs already, in the place of either. It is put on that network, and taken off it at the end.
 */
export async function roomsForTests(
  tag: string,
  subnet: string,
  given: { model?: Neighbour | undefined; mirror?: Neighbour | undefined } = {},
): Promise<RoomsForTests> {
  const wall: RoomWall =
    process.env['MANIFEST_ROOM_TEST_WALL'] === 'gvisor' ? 'gvisor' : 'container'
  await docker(['build', '-q', '-t', AGENT, '-'], DOCKERFILE)
  const door = fileURLToPath(new URL('../../../../../door', import.meta.url))
  await docker(['build', '-q', '-t', DOOR, door])
  const neighbour = async (what: string, port: number) => {
    const container = `mf-room-test-${tag}-${what}`
    await docker(['rm', '-f', container]).catch(() => {})
    await docker(
      [
        'run',
        '-d',
        '--pull',
        'never',
        '--name',
        container,
        '--label',
        `${OURS}=${tag}`,
      ].concat(['node:24-alpine', 'node', '-e', ANSWERS(port)]),
    )
    return { container, port }
  }
  const doors: DoorsNetwork = {
    name: `mf-room-test-${tag}-doors`,
    subnet,
    model: given.model ?? (await neighbour('model', 4000)),
    mirror: given.mirror ?? (await neighbour('mirror', 4873)),
  }
  const engine = createEngineClient({ socketPath: resolveSocketPath() })
  // Its own rooms alone: what the platform beside it has is not this test's to stop or remove.
  const owner = `test-${tag}-${randomUUID().slice(0, 8)}`
  const images = { door: DOOR, database: DATABASE }
  const again = () => createDockerRooms({ engine, wall, owner, images, doors })
  const rooms = await again()
  return {
    ...{ rooms, engine, wall, doors, owner, again, image: AGENT },
    async close() {
      for (const what of ['model', 'mirror'] as const) {
        const { container } = doors[what]
        await (given[what] === undefined
          ? docker(['rm', '-f', '-v', container])
          : docker(['network', 'disconnect', '-f', doors.name, container]).catch(
              () => {},
            ))
      }
      await docker(['network', 'rm', doors.name]).catch(() => {})
    },
  }
}

/** Names of whatever Docker still has of a room, by its label. */
export async function leftOf(id: string): Promise<string[]> {
  const filter = ['--filter', `label=manifest.room=${id}`]
  const all = await Promise.all([
    docker(['ps', '-a', ...filter, '--format', '{{.Names}}']),
    docker(['volume', 'ls', '-q', ...filter]),
    docker(['network', 'ls', ...filter, '--format', '{{.Name}}']),
  ])
  return all.flatMap((text) => text.split('\n').filter(Boolean))
}
