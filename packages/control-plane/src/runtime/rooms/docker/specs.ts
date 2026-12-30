import type { RoomSpec, RoomWall } from '../room-driver.js'
import {
  containerOf,
  labelsOf,
  MISSING,
  networkOf,
  volumeOf,
  type Kept,
  type Part,
} from './names.js'

const MB = 1024 * 1024
/** As S8 measured them; a door under a flood reached 233 MB, and the agent of a large app 414 processes. */
const MOST: Record<Part, { memory: number; cpus: number; processes: number }> = {
  agent: { memory: 4096 * MB, cpus: 2, processes: 1024 },
  door: { memory: 512 * MB, cpus: 1, processes: 64 },
  database: { memory: 512 * MB, cpus: 1, processes: 256 },
}

/** Fixed, and given by number: under gVisor no name is answered in a room, and nothing here should differ by the wall. */
export interface Addresses {
  agent: string
  door: string
  database: string
}
export interface Outside {
  /** The doors' own network, where nothing is but the gateway, the mirror and the doors. */
  network: string
  /** Each an address and a port. */
  model: string
  mirror: string
}
export interface Images {
  door: string
  database: string
}

const mount = (id: string, kept: Kept, target: string, readOnly = false) => ({
  ...{ Type: 'volume', Source: volumeOf(id, kept), Target: target, ReadOnly: readOnly },
  // An image's own files are never copied into a volume that is a room's.
  VolumeOptions: { NoCopy: kept === 'job' },
})
const memory = (mb: number, more = '') => `rw,nosuid,nodev,size=${mb}m${more}`
/** The agent's user, as every room's image has it. */
export const AGENT = 1001
const agents = `,exec,uid=${AGENT},gid=${AGENT},mode=0700`

function container(
  spec: RoomSpec,
  part: Part,
  wall: RoomWall,
  body: Record<string, unknown>,
  host: Record<string, unknown>,
): { name: string; body: Record<string, unknown> } {
  const most = MOST[part]
  return {
    name: containerOf(spec.id, part),
    body: {
      Labels: labelsOf(spec),
      ...body,
      HostConfig: {
        ...(wall === 'gvisor' ? { Runtime: 'runsc' } : {}),
        CapDrop: ['ALL'],
        CapAdd: [],
        SecurityOpt: ['no-new-privileges'],
        Privileged: false,
        ReadonlyRootfs: true,
        Init: true,
        RestartPolicy: { Name: 'no' },
        PidsLimit: most.processes,
        Memory: most.memory,
        // The same number: no swap beside it.
        MemorySwap: most.memory,
        NanoCpus: most.cpus * 1_000_000_000,
        LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '2' } },
        ...host,
      },
    },
  }
}
const inRoom = (id: string, address: string) => ({
  NetworkingConfig: {
    EndpointsConfig: { [networkOf(id)]: { IPAMConfig: { IPv4Address: address } } },
  },
})

/**
 * The agent's: its image's own command keeps it up. What it may write is `/workspace`, `/sessions`, and two folders in
 * memory. `/job` it can only read, whoever it becomes.
 */
export const agentOf = (spec: RoomSpec, at: Addresses, wall: RoomWall) =>
  container(
    spec,
    'agent',
    wall,
    { Image: spec.image, User: `${AGENT}:${AGENT}`, ...inRoom(spec.id, at.agent) },
    {
      NetworkMode: networkOf(spec.id),
      ExtraHosts: [`door:${at.door}`, `mongo:${at.database}`],
      ShmSize: 256 * MB,
      Mounts: [
        mount(spec.id, 'work', '/workspace'),
        mount(spec.id, 'sessions', '/sessions'),
        mount(spec.id, 'job', '/job'),
      ],
      Tmpfs: { '/tmp': memory(1024, agents), '/home/agent': memory(1024, agents) },
    },
  )

/** On the doors' network first: the room's is joined before it starts. No key is in here. */
export const doorOf = (
  spec: RoomSpec,
  at: Addresses,
  wall: RoomWall,
  { image, outside, missing }: { image: string; outside: Outside; missing: number },
) =>
  container(
    spec,
    'door',
    wall,
    {
      Image: image,
      Labels: { ...labelsOf(spec), [MISSING]: String(missing) },
      Env: [
        `LISTEN=${at.door}`,
        `MODEL_AT=${outside.model}`,
        `MIRROR_AT=${outside.mirror}`,
      ],
      OpenStdin: true,
      StdinOnce: false,
    },
    // It is on two networks, and is a way between them for nobody.
    { NetworkMode: outside.network, Sysctls: { 'net.ipv4.ip_forward': '0' } },
  )

/** Empty but for what the app that is tried puts there, and reached from its own room alone. */
export const databaseOf = (
  spec: RoomSpec,
  at: Addresses,
  wall: RoomWall,
  { image }: { image: string },
) =>
  container(
    spec,
    'database',
    wall,
    {
      Image: image,
      Cmd: ['mongod', '--bind_ip', '0.0.0.0', '--wiredTigerCacheSizeGB', '0.25'],
      ...inRoom(spec.id, at.database),
    },
    {
      NetworkMode: networkOf(spec.id),
      Mounts: [
        mount(spec.id, 'db', '/data/db'),
        mount(spec.id, 'dbconf', '/data/configdb'),
      ],
      Tmpfs: { '/tmp': memory(64) },
    },
  )
