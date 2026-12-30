import { describe, expect, it } from 'vitest'
import { agentOf, databaseOf, doorOf } from './specs.js'

const spec = {
  id: 'r1',
  projectId: 'p1',
  owner: 'o1',
  image: 'sha256:agent',
}
const at = { agent: '10.98.1.2', door: '10.98.1.3', database: '10.98.1.4' }
const outside = { network: 'doors', model: '10.99.0.2:4000', mirror: '10.99.0.3:4873' }
const MB = 1024 * 1024
type Host = Record<string, unknown>
const three = (wall: 'container' | 'gvisor') => ({
  agent: agentOf(spec, at, wall),
  door: doorOf(spec, at, wall, { image: 'door', outside, missing: 3 }),
  database: databaseOf(spec, at, wall, { image: 'mongo' }),
})
const host = (one: { body: Record<string, unknown> }) => one.body['HostConfig'] as Host

describe('what Docker is asked for', () => {
  it.each(Object.entries(three('container')))(
    '%s: closed in, whichever it is',
    (_name, one) => {
      expect(host(one)).toMatchObject({
        CapDrop: ['ALL'],
        CapAdd: [],
        SecurityOpt: ['no-new-privileges'],
        Privileged: false,
        ReadonlyRootfs: true,
        Init: true,
        RestartPolicy: { Name: 'no' },
      })
      expect(host(one)['MemorySwap']).toBe(host(one)['Memory'])
      // No name server: with one, Docker passes a question on, even out of a closed network.
      for (const never of [
        'Dns',
        'Binds',
        'PortBindings',
        'Runtime',
        'PidMode',
        'Devices',
      ])
        expect(host(one)).not.toHaveProperty(never)
      for (const { Type } of (host(one)['Mounts'] ?? []) as { Type: string }[])
        expect(Type).toBe('volume')
      expect(one.body['Labels']).toMatchObject({
        'manifest.room': 'r1',
        'manifest.room.project': 'p1',
      })
    },
  )
  it('has a user of ours in the agent’s, whatever its image says', () => {
    expect(three('container').agent.body['User']).toBe('1001:1001')
  })
  it('holds each to its limits', () => {
    const { agent, door, database } = three('container')
    expect(host(agent)).toMatchObject({
      Memory: 4096 * MB,
      NanoCpus: 2e9,
      PidsLimit: 1024,
    })
    expect(host(door)).toMatchObject({ Memory: 512 * MB, PidsLimit: 64 })
    expect(host(database)).toMatchObject({ Memory: 512 * MB })
  })
  it('puts gVisor round all three when it is the wall', () => {
    for (const one of Object.values(three('gvisor')))
      expect(host(one)['Runtime']).toBe('runsc')
  })
  it('puts the agent and the database on the room’s network alone, and the door on the doors’', () => {
    const { agent, door, database } = three('container')
    expect(host(agent)['NetworkMode']).toBe('mf-room-r1')
    expect(host(database)['NetworkMode']).toBe('mf-room-r1')
    expect(host(door)['NetworkMode']).toBe('doors')
  })
})
