import { assertCreated, type EngineClient } from '../../docker/engine.js'
import { frames } from './frames.js'
import { labelsOf, VOLUMES, volumeOf } from './names.js'
import { AGENT } from './specs.js'

/**
 * By Docker's own count of the files there are. One that was deleted while a program still writes to it is in no count:
 * only `freeFor` sees it.
 */
export async function usedBy(engine: EngineClient, id: string): Promise<number> {
  const all = await engine.get<{
    Volumes: { Name: string; UsageData?: { Size: number } | null }[] | null
  }>('/system/df?type=volume')
  const its = new Set<string>(VOLUMES.map((kept) => volumeOf(id, kept)))
  let sum = 0
  for (const { Name, UsageData } of all?.Volumes ?? []) {
    if (!its.has(Name)) continue
    if (UsageData == null || UsageData.Size < 0)
      throw new Error('Docker did not say what a volume of the room holds')
    sum += UsageData.Size
  }
  return sum
}

/** A folder that may not be written to is given back first. What still stays is for whoever measures again. */
const LIGHTER = [
  'cd /workspace',
  'if [ -d node_modules ] && [ ! -L node_modules ]; then find node_modules -type d -exec chmod u+rwx {} +; fi',
  'rm -rf node_modules',
  'exit 0',
].join('\n')

/** One small container of ours, with no network, to its end: what it printed. */
async function once(
  engine: EngineClient,
  image: string,
  command: string[],
  {
    user,
    volume,
    labels = {},
  }: { user?: string; volume?: string; labels?: Record<string, string> } = {},
): Promise<string> {
  const made = await engine.post<{ Id: string }>('/containers/create', {
    ...{ Image: image, Entrypoint: [], Cmd: command },
    Labels: { 'manifest.room.helper': '1', ...labels },
    ...(user === undefined ? {} : { User: user }),
    HostConfig: {
      ...{ NetworkMode: 'none', CapDrop: ['ALL'], ReadonlyRootfs: true, PidsLimit: 32 },
      ...{ SecurityOpt: ['no-new-privileges'], Memory: 128 * 1024 * 1024 },
      LogConfig: { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '1' } },
      Mounts:
        volume === undefined
          ? []
          : [{ Type: 'volume', Source: volume, Target: '/workspace' }],
    },
  })
  assertCreated(made, image, 'ROOM_IMAGE_MISSING', '`make seed` builds the door’s image.')
  const { Id } = made as { Id: string }
  try {
    await engine.post(`/containers/${Id}/start`)
    const ended = await engine.post<{ StatusCode: number }>(`/containers/${Id}/wait`)
    let said = ''
    const take = frames({
      line: (bytes) => (said += bytes.toString('utf8')),
      aside: () => {},
    })
    for await (const bytes of await engine.stream(`/containers/${Id}/logs?stdout=1`))
      take(bytes as Buffer)
    if (ended?.StatusCode !== 0)
      throw new Error(`${command[0]} ended with ${ended?.StatusCode}`)
    return said
  } finally {
    await engine.del(`/containers/${Id}?force=true&v=true`)
  }
}

/** Where Docker keeps its volumes, which on a Mac is a disk of its own. */
export async function freeFor(
  engine: EngineClient,
  image: string,
): Promise<{ bytes: number; files: number }> {
  const said = await once(engine, image, [
    ...['sh', '-c', 'df -Pk / | tail -n 1; df -Pi / | tail -n 1'],
  ])
  const [blocks, files] = said
    .trim()
    .split('\n')
    .map((line) => Number(line.trim().split(/\s+/)[3]))
  if (!Number.isFinite(blocks) || !Number.isFinite(files))
    throw new Error('what is free could not be read')
  return { bytes: blocks! * 1024, files: files! }
}

/** The installed packages, for a room that is stopped. As the agent: `rm` takes a link away and never follows one. */
export async function withoutPackages(
  engine: EngineClient,
  image: string,
  spec: { id: string; projectId: string; owner: string },
): Promise<void> {
  await once(engine, image, ['sh', '-c', LIGHTER], {
    ...{ user: String(AGENT), volume: volumeOf(spec.id, 'work'), labels: labelsOf(spec) },
  })
}
