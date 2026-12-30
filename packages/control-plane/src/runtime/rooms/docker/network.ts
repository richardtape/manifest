import type { EngineClient } from '../../docker/engine.js'
import type { RoomSpec } from '../room-driver.js'
import { labelsOf, networkOf } from './names.js'
import type { Addresses, Outside } from './specs.js'

/**
 * `Internal` has no way out, and `isolated` takes away the address that the machine itself keeps on such a network: without
 * it S8 reached the machine's own port 111, and its SSH on Linux.
 */
export const CLOSED = {
  Driver: 'bridge',
  Internal: true,
  Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
}
const at = (base: string): Addresses => ({
  agent: `${base}.2`,
  door: `${base}.3`,
  database: `${base}.4`,
})
const TAKEN = /overlap|already (exists|in use)|not available/i

interface Network {
  Name: string
  IPAM?: { Config?: { Subnet?: string }[] | null }
}

/**
 * The room's own network, on a subnet we name: Docker shares out few by itself, and this machine has used most of them.
 * Another room may take the same one between our look and our asking, so a refusal of it is asked again with the next.
 */
export async function makeNetwork(
  engine: EngineClient,
  spec: RoomSpec,
): Promise<Addresses> {
  for (let tries = 0; ; tries++) {
    const all = (await engine.get<Network[]>('/networks')) ?? []
    const used = new Set(
      all.flatMap(({ IPAM }) => (IPAM?.Config ?? []).map(({ Subnet }) => Subnet ?? '')),
    )
    const unused = Array.from({ length: 250 }, (_, n) => `10.98.${n + 1}`).filter(
      (base) => ![...used].some((subnet) => subnet.startsWith(`${base}.`)),
    )
    // Any of them, and not the first: rooms that open together would all ask for the same one.
    const free = unused[Math.floor(Math.random() * unused.length)]
    if (free === undefined) throw new Error('no subnet is free for a room')
    try {
      await engine.post('/networks/create', {
        Name: networkOf(spec.id),
        ...CLOSED,
        IPAM: { Config: [{ Subnet: `${free}.0/28` }] },
        Labels: labelsOf(spec),
      })
      return at(free)
    } catch (error) {
      if (tries >= 5 || !TAKEN.test((error as Error).message)) throw error
    }
  }
}

export interface Neighbour {
  /** A container's name, and the port it answers on. */
  container: string
  port: number
}
export interface DoorsNetwork {
  name: string
  subnet: string
  model: Neighbour
  mirror: Neighbour
}
export const DOORS: DoorsNetwork = {
  name: 'manifest-doors',
  subnet: '10.99.0.0/24',
  model: { container: 'manifest-litellm', port: 4000 },
  mirror: { container: 'manifest-verdaccio', port: 4873 },
}

/**
 * THE DOORS STAND WHERE NOTHING ELSE IS. From `bridge` or `manifest-platform` a door that was taken over would reach the
 * platform's database; from here, the gateway and the mirror. Asked at every opening: either may have been made again.
 */
export async function doorsNetwork(
  engine: EngineClient,
  doors: DoorsNetwork,
): Promise<Outside> {
  if ((await engine.get(`/networks/${doors.name}`)) === undefined)
    await engine
      .post('/networks/create', {
        Name: doors.name,
        ...CLOSED,
        IPAM: { Config: [{ Subnet: doors.subnet }] },
        Labels: { 'manifest.doors': '1' },
      })
      .catch(async (error: Error) => {
        // Another opening made it meanwhile.
        if ((await engine.get(`/networks/${doors.name}`)) === undefined) throw error
      })
  const is = await engine.get<{
    Internal: boolean
    Options?: Record<string, string> | null
  }>(`/networks/${doors.name}`)
  const [option, value] = Object.entries(CLOSED.Options)[0]!
  if (is?.Internal !== true || is.Options?.[option] !== value)
    throw new Error(`the network ${doors.name} is not a closed one`)
  // Always the same two, so that a room that is open finds them again after either was started afresh.
  const fixed = (last: number) => doors.subnet.replace(/\.\d+\/\d+$/, `.${last}`)
  const address = async ({ container, port }: Neighbour, ip: string) => {
    const its = async () => {
      const about = await engine.get<{
        NetworkSettings: { Networks: Record<string, { IPAddress?: string }> }
      }>(`/containers/${container}/json`)
      return about?.NetworkSettings.Networks[doors.name]?.IPAddress
    }
    if (!(await its()))
      await engine
        .post(`/networks/${doors.name}/connect`, {
          Container: container,
          EndpointConfig: { IPAMConfig: { IPv4Address: ip } },
        })
        .catch((error: Error) => {
          if (!/already exists in network/.test(error.message)) throw error
        })
    const now = await its()
    if (!now) throw new Error(`${container} is not on the doors' network: is it running?`)
    return `${now}:${port}`
  }
  return {
    network: doors.name,
    model: await address(doors.model, fixed(250)),
    mirror: await address(doors.mirror, fixed(251)),
  }
}
