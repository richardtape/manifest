import { afterAll, beforeAll, expect, it } from 'vitest'
import { describeDocker } from '../../docker/docker-tier.js'
import { KEY, linesOf, ORDERS } from '../contract.js'
import { containerOf, type Part } from './names.js'
import { docker, roomsForTests, type RoomsForTests } from './testing.js'

/**
 * WHAT A ROOM CANNOT REACH (S8's table). Every refusal stands beside the SAME probe, of the same target, that succeeded from
 * somewhere that may: without it a refusal may be a wrong address, or a probe that does not work. What can have no such
 * twin is in a test of its own that says so.
 */
type Target = [host: string, port: number]
/** Tries each by a connection alone: `open`, or the code it failed with. */
const PROBE = `const net=require('net');const all=JSON.parse(process.argv[1]);Promise.all(all.map(([h,p])=>new Promise(ok=>{const s=net.connect({host:h,port:p});const end=w=>{s.destroy();ok(w)};s.setTimeout(3000,()=>end('TIMEOUT'));s.on('connect',()=>end('open'));s.on('error',e=>end(e.code))}))).then(r=>console.log(JSON.stringify(r)))`
/** Every file that this user may read where a room keeps any, and what each program was started with. */
const SEARCH = `const fs=require('fs');const w=Buffer.from(process.argv[1],'base64');const got=[];const look=f=>{try{if(fs.readFileSync(f).includes(w))got.push(f)}catch{}};const walk=d=>{let all=[];try{all=fs.readdirSync(d,{withFileTypes:true})}catch{}for(const e of all){const f=d+'/'+e.name;if(e.isDirectory())walk(f);else if(e.isFile())look(f)}};['/workspace','/sessions','/job','/home','/tmp','/opt','/etc','/run'].forEach(walk);for(const p of fs.readdirSync('/proc'))if(/^[0-9]+$/.test(p))for(const f of ['environ','cmdline'])look('/proc/'+p+'/'+f);console.log(got.join('\\n')||'nowhere')`
const LAPTOP = 'host.docker.internal'
const PLATFORM: Target[] = [
  ['manifest-postgres', 5432],
  ['manifest-caddy', 443],
  ['manifest-idp', 80],
  ['manifest-registry', 5000],
]

describeDocker('a room’s walls', () => {
  let its: RoomsForTests
  let addressOf: (container: string, network: string) => Promise<string>
  const open = (id: string) =>
    its.rooms.open({ id, projectId: 'p1', image: its.image }, ORDERS)
  beforeAll(async () => {
    its = await roomsForTests('walls', '10.99.251.0/24')
    await Promise.all([open('wall-a'), open('wall-b')])
    addressOf = (container, network) =>
      docker([
        'inspect',
        container,
        '--format',
        `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
      ])
  })
  afterAll(async () => {
    await Promise.all(['wall-a', 'wall-b'].map((id) => its?.rooms.remove(id)))
    await its?.close()
  })
  const inPart = async (
    part: Part,
    targets: Target[],
    id = 'wall-a',
  ): Promise<string[]> =>
    JSON.parse(
      await docker([
        'exec',
        containerOf(id, part),
        'node',
        '-e',
        PROBE,
        JSON.stringify(targets),
      ]),
    )
  const from = async (network: string, targets: Target[]): Promise<string[]> =>
    JSON.parse(
      await docker(
        [
          'run',
          '--rm',
          '--pull',
          'never',
          '--network',
          network,
          '--label',
          'manifest.room.test=walls',
        ]
          .concat(['--add-host', `${LAPTOP}:host-gateway`, its.image])
          .concat(['node', '-e', PROBE, JSON.stringify(targets)]),
      ),
    )
  /** From the room and from its door alike, but for what the door is for. */
  async function refused(targets: Target[]) {
    const parts = ['agent', 'door'] as const
    const results = await Promise.all(parts.map((part) => inPart(part, targets)))
    expect(results.map((its) => its.length)).toEqual([targets.length, targets.length])
    const reached = parts.flatMap((part, p) =>
      targets
        .filter((_, n) => results[p]![n] === 'open')
        .map((one) => `${part} ${one.join(':')}`),
    )
    expect(reached).toEqual([])
  }
  const allOpen = (results: string[], targets: Target[]) =>
    expect(results.map((one, n) => `${targets[n]!.join(':')} ${one}`)).toEqual(
      targets.map((one) => `${one.join(':')} open`),
    )

  it('the probe works from in there: the door’s three ports answer it', async () => {
    const door: Target[] = [
      ['door', 4100],
      ['door', 4101],
      ['door', 4102],
    ]
    allOpen(await inPart('agent', door), door)
    expect(
      (await linesOf(its.rooms.run('wall-a', ['ip', 'route']))).join(),
    ).not.toContain('default')
  })
  it('this machine: the platform and our own server, by name and by address', async () => {
    const gateway = await docker([
      'network',
      'inspect',
      'bridge',
      '--format',
      '{{(index .IPAM.Config 0).Gateway}}',
    ])
    const named: Target[] = [7100, 7105, 7106, 7108, 7103].map((port) => [LAPTOP, port])
    const from_bridge = await from('bridge', named)
    // Whichever of ours are up: one that is not is no evidence, and the platform's gateway must be.
    const up = named.filter((_, n) => from_bridge[n] === 'open')
    expect(up.length).toBeGreaterThanOrEqual(2)
    const host = (
      await docker([
        'run',
        '--rm',
        '--pull',
        'never',
        '--add-host',
        `${LAPTOP}:host-gateway`,
        its.image,
        'getent',
        'ahostsv4',
        LAPTOP,
      ])
    ).split(/\s+/)[0]!
    const numbered = up.map(([, port]): Target => [host, port])
    allOpen(await from('bridge', numbered), numbered)
    await refused([...up, ...numbered, [gateway, 7100], [gateway, 7106]])
  })
  it('the platform’s database, edge, sign-in and registry, by name and by address', async () => {
    const targets = await Promise.all(
      PLATFORM.map(async ([name, port]): Promise<Target> => [
        await addressOf(name, 'manifest-platform'),
        port,
      ]),
    )
    allOpen(await from('manifest-platform', PLATFORM), PLATFORM)
    allOpen(await from('manifest-platform', targets), targets)
    await refused([...PLATFORM, ...targets])
  })
  it('another room: its agent, its door and its database', async () => {
    await its.rooms.run('wall-b', [
      'sh',
      '-c',
      'node -e "require(\'http\').createServer((q,r)=>r.end()).listen(3000)" >/dev/null 2>&1 & sleep 1',
    ]).closed
    const network = 'mf-room-wall-b'
    const theirs: Target[] = [
      [await addressOf(containerOf('wall-b', 'agent'), network), 3000],
      [await addressOf(containerOf('wall-b', 'door'), network), 4100],
      [await addressOf(containerOf('wall-b', 'database'), network), 27017],
    ]
    allOpen(await inPart('agent', theirs, 'wall-b'), theirs)
    // And by what the other door has on the network that the two doors share.
    const shared: Target = [
      await addressOf(containerOf('wall-b', 'door'), its.doors.name),
      4100,
    ]
    await refused([...theirs, shared, [containerOf('wall-b', 'agent'), 3000]])
  })
  it('the internet, by name and by address', async () => {
    const named: Target[] = [['registry.npmjs.org', 443]]
    const address = (
      await docker([
        'run',
        '--rm',
        '--pull',
        'never',
        its.image,
        'node',
        '-e',
        "require('dns').lookup('registry.npmjs.org',{family:4},(e,a)=>console.log(a))",
      ])
    ).trim()
    const all: Target[] = [...named, [address, 443]]
    allOpen(await from('bridge', all), all)
    await refused(all)
  })
  it('what can have no twin here: the bridge address, cloud metadata, a neighbour on `bridge`', async () => {
    const base = (
      await addressOf(containerOf('wall-a', 'agent'), 'mf-room-wall-a')
    ).replace(/\d+$/, '')
    const ports = [22, 53, 80, 111, 443, 2375, 2376, 5432, 7100, 7106]
    await refused([
      ...ports.map((port): Target => [`${base}1`, port]),
      ...ports.map((port): Target => ['10.99.251.1', port]),
      ['169.254.169.254', 80],
    ])
  })
  it('the door reaches the gateway and the mirror, and the agent reaches neither but through it', async () => {
    const two: Target[] = [
      [await addressOf(its.doors.model.container, its.doors.name), 4000],
      [await addressOf(its.doors.mirror.container, its.doors.name), 4873],
    ]
    allOpen(await inPart('door', two), two)
    expect(await inPart('agent', two)).not.toContain('open')
  })
  it('a name asked in there is not passed on', async () => {
    const ask = (name: string) =>
      `require('dns').resolve4('${name}',(e,a)=>console.log(e?e.code:'answered'))`
    const inside = await linesOf(
      its.rooms.run('wall-a', ['node', '-e', ask('registry.npmjs.org')]),
    )
    expect(
      await docker([
        'run',
        '--rm',
        '--pull',
        'never',
        its.image,
        'node',
        '-e',
        ask('registry.npmjs.org'),
      ]),
    ).toBe('answered')
    expect(inside.at(-1)).not.toBe('answered')
  })
  it('has the settings that were asked for, read from inside', async () => {
    const said = await linesOf(
      its.rooms.run('wall-a', [
        'sh',
        '-c',
        'id -u; grep -E "^(CapBnd|CapEff|NoNewPrivs|Seccomp):" /proc/self/status | tr -s "\\t " " "; touch /x 2>/dev/null || echo root is read-only; ls /var/run/docker.sock 2>/dev/null || echo no socket',
      ]),
    )
    expect(said.slice(0, 4)).toEqual([
      '1001',
      'CapEff: 0000000000000000',
      'CapBnd: 0000000000000000',
      'NoNewPrivs: 1',
    ])
    if (its.wall === 'container') expect(said[4]).toBe('Seccomp: 2')
    expect(said.slice(-2)).toEqual(['root is read-only', 'no socket'])
  })
  it('holds the key nowhere but in the door’s memory, though the same search finds words that are there', async () => {
    const [inFile, inEnvironment] = ['A-WORD-IN-A-FILE', 'A-WORD-IN-AN-ENVIRONMENT']
    // Given in base64: a search with its word on a command line finds itself.
    const search = (word: string) => [
      ...['node', '-e', SEARCH, Buffer.from(word).toString('base64')],
    ]
    const inAgent = (word: string) => linesOf(its.rooms.run('wall-a', search(word)))
    const inDoor = async (word: string) =>
      (await docker(['exec', containerOf('wall-a', 'door'), ...search(word)])).split('\n')
    await its.rooms.put('wall-a', 'workspace', [
      { path: 'word.txt', bytes: Buffer.from(inFile) },
    ])
    const decoy = its.rooms.run('wall-a', ['env', `W=${inEnvironment}`, 'sleep', '60'])
    await expect
      .poll(() => inAgent(inEnvironment))
      .toEqual([expect.stringMatching(/environ/)])
    expect(await inAgent(inFile)).toEqual(['/workspace/word.txt'])
    expect(await inDoor('MODEL_AT=')).toEqual(
      expect.arrayContaining([expect.stringMatching(/environ/)]),
    )
    expect(await inAgent(KEY)).toEqual(['nowhere'])
    expect(await inDoor(KEY)).toEqual(['nowhere'])
    decoy.drop()
    for (const part of ['agent', 'door', 'database'] as const) {
      const name = containerOf('wall-a', part)
      const [about, logs] = await Promise.all([
        docker(['inspect', name]),
        docker(['logs', name]),
      ])
      expect(about).toContain('mf-room-wall-a')
      expect(about + logs).not.toContain(KEY)
    }
  })
  it('uses up its own share and nobody else’s', async () => {
    const one = its.rooms.run('wall-a', [
      'sh',
      '-c',
      'i=0; while [ $i -lt 1200 ]; do sleep 20 & i=$((i+1)); done; echo made $i',
    ])
    const lines = linesOf(one)
    expect(await linesOf(its.rooms.run('wall-b', ['echo', 'well']))).toEqual(['well'])
    expect((await lines).at(-1)).not.toBe('made 1200')
    expect(await linesOf(its.rooms.run('wall-b', ['echo', 'well']))).toEqual(['well'])
  })
  // 4 GB are really used: where that fits, which scripts/rooms-gvisor.sh sees to.
  it.runIf(process.env['MANIFEST_ROOM_TEST_MEMORY'] === '1')(
    'past its memory it ends, by itself or whole, and nobody else does',
    async () => {
      // Afresh: the test before left it full of programs.
      await its.rooms.rest('wall-a')
      expect(await open('wall-a')).toBe('as-it-was')
      // Really filled, and it says how far it came: a program that gives up by itself shows nothing.
      const fill = `const all=[];for(;;){all.push(Buffer.alloc(64*1024*1024,1));console.log(all.length*64)}`
      const one = its.rooms.run('wall-a', ['node', '-e', fill])
      const reached: number[] = []
      const code = await (async () => {
        for await (const line of one.lines) reached.push(Number(line))
        return one.closed
      })().catch(() => null)
      expect(reached.at(-1)).toBeGreaterThan(3_000)
      expect(reached.at(-1)).toBeLessThanOrEqual(4_096)
      // An ordinary container loses the program alone. Under gVisor the whole room may go with it.
      if (its.wall === 'container') {
        expect(code).toBe(137)
        expect(await its.rooms.state('wall-a')).toBe('running')
      } else expect(code).not.toBe(0)
      expect(await linesOf(its.rooms.run('wall-b', ['echo', 'well']))).toEqual(['well'])
      expect(await open('wall-a')).toBe('as-it-was')
      expect(await linesOf(its.rooms.run('wall-a', ['cat', 'word.txt']))).toEqual([
        'A-WORD-IN-A-FILE',
      ])
    },
  )
})
