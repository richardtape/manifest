import type { EngineClient } from '../../docker/engine.js'
import { RoomError, type RoomFile, type RoomFolder } from '../room-driver.js'
import { AGENT } from './specs.js'

const FOLDERS: Record<RoomFolder, { path: string; user: string }> = {
  // As the agent, so that a link it left leads to nowhere it could not write itself.
  workspace: { path: '/workspace', user: String(AGENT) },
  home: { path: '/home/agent', user: String(AGENT) },
  // Root's, where the agent can have left no link.
  job: { path: '/job', user: '0' },
}

/** Within its folder, whole and plain. Never put right: a path that is not one says that something is wrong. */
export function pathWithin(path: string): string {
  const parts = path.split('/')
  const plain =
    path.length > 0 &&
    Buffer.byteLength(path) <= 4_000 &&
    !/[\x00-\x1f\x7f]/.test(path) &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..')
  if (!plain)
    throw new RoomError(
      'ROOM_PATH_REFUSED',
      'a path that is not within its folder',
      'Give it from the folder down, without `..`, a first `/` or a control character.',
    )
  return path
}

const BLOCK = 512
const padded = (body: Buffer) =>
  Buffer.concat([body, Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK)])
function header(name: Buffer, size: number, type: string, mode = 0o644): Buffer {
  const block = Buffer.alloc(BLOCK)
  name.copy(block, 0, 0, 100)
  const octal = (value: number, at: number, length: number) =>
    block.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at)
  octal(mode, 100, 8)
  octal(0, 108, 8)
  octal(0, 116, 8)
  octal(size, 124, 12)
  octal(0, 136, 12)
  block.write('        ', 148)
  block.write(type, 156)
  block.write('ustar  \0', 257)
  const sum = block.reduce((all, byte) => all + byte, 0)
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return block
}
/** A tar of files alone, with GNU's way to say a name of over 100 bytes. */
export function tarOf(files: RoomFile[]): Buffer {
  const parts = files.flatMap(({ path, bytes }) => {
    const name = Buffer.from(pathWithin(path))
    const long =
      name.length <= 100
        ? []
        : [
            header(Buffer.from('././@LongLink'), name.length + 1, 'L'),
            padded(Buffer.concat([name, Buffer.alloc(1)])),
          ]
    return [...long, header(name, bytes.length, '0'), padded(bytes)]
  })
  return Buffer.concat([...parts, Buffer.alloc(BLOCK * 2)])
}

/** Unpacks them in there with the room's own `tar`, which its image has and nobody in there can change. */
export async function putFiles(
  engine: EngineClient,
  container: string,
  where: RoomFolder,
  files: RoomFile[],
  within = 60_000,
): Promise<void> {
  const { path, user } = FOLDERS[where]
  const tar = tarOf(files)
  const made = await engine.post<{ Id: string }>(`/containers/${container}/exec`, {
    ...{ AttachStdin: true, AttachStdout: true, AttachStderr: true, User: user },
    Cmd: ['/bin/sh', '-c', 'umask 022; exec tar -x -o -f - -C "$1"', 'sh', path],
  })
  if (made === undefined)
    throw new RoomError('ROOM_NOT_RUNNING', 'the room has gone', 'Open it again.')
  const { socket } = await engine.hijack(`/exec/${made.Id}/start`, {
    Detach: false,
    Tty: false,
  })
  await new Promise<void>((resolve, reject) => {
    // It runs as the agent, which may stop it where it stands.
    const late = setTimeout(() => {
      reject(new Error('the room did not take the files in time'))
      socket.destroy()
    }, within)
    socket.on('error', reject)
    socket.on('close', () => {
      clearTimeout(late)
      resolve()
    })
    socket.resume()
    socket.end(tar)
  })
  const about = await engine.get<{ ExitCode: number | null }>(`/exec/${made.Id}/json`)
  // Ended from outside, or gone: the room stopped as it took them.
  if (typeof about?.ExitCode !== 'number' || about.ExitCode === 137)
    throw new RoomError(
      'ROOM_NOT_RUNNING',
      'the room stopped as it took the files',
      'Open it, and send them again.',
    )
  if (about.ExitCode !== 0)
    throw new RoomError(
      'ROOM_PATH_REFUSED',
      'the room did not take the files',
      'Something in there is in their way: a link, or a folder where a file should go.',
    )
}
