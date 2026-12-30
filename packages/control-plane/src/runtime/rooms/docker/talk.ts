import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import { EngineError, type EngineClient } from '../../docker/engine.js'
import type { Talk } from '../room-driver.js'
import { Lines } from '../talk-lines.js'
import { frames } from './frames.js'

/** The last of what a program says beside its lines: for our log, and never whole. */
const MOST_ASIDE = 64 * 1024
/** In the program's environment, so that it is found again when its talk has gone. */
const MARK = 'MANIFEST_TALK'

/**
 * Ends the program of a talk that was dropped. One that reads its input ends with it; another goes on, and nobody would
 * know (S8). It is the one with our mark that was started from outside (its parent is 0): what IT started has the mark
 * too, and is left to whoever runs the room, who may want the app it is trying to go on.
 */
const ENDS = `for p in /proc/[0-9]*; do
  grep -qs "^PPid:[[:space:]]*0$" "$p/status" || continue
  tr '\\0' '\\n' 2>/dev/null < "$p/environ" | grep -qxF "$1" && kill -KILL "\${p#/proc/}"
done; exit 0`

/**
 * Two-way talk with a program in a container, through the Engine's own API. A talk that is dropped, or that fails, ends
 * its program.
 */
export function talk(
  engine: EngineClient,
  containerId: string,
  command: string[],
  options: { user?: string; cwd?: string; env?: Record<string, string> } = {},
): Talk {
  const mark = `${MARK}=${randomUUID()}`
  let socket: Socket | undefined
  let over = false
  let ending = false
  let aside = Buffer.alloc(0)
  const waiting: Buffer[] = []
  let settle!: { resolve(code: number | null): void; reject(error: Error): void }
  const closed = new Promise<number | null>((resolve, reject) => {
    settle = { resolve, reject }
  })
  // Whoever reads the lines hears of it there: nobody need wait for this one.
  closed.catch(() => {})
  const lines = new Lines({
    pause: () => socket?.pause(),
    resume: () => socket?.resume(),
  })

  const make = (cmd: string[], more: Record<string, unknown>) =>
    engine.post<{ Id: string }>(`/containers/${containerId}/exec`, {
      ...(options.user === undefined ? {} : { User: options.user }),
      Cmd: cmd,
      ...more,
    })
  async function endProgram() {
    const made = await make(['sh', '-c', ENDS, 'sh', mark], {})
    if (made !== undefined) await engine.post(`/exec/${made.Id}/start`, { Detach: true })
  }
  function stop(failure?: Error) {
    if (over) return
    over = true
    socket?.destroy()
    lines.end(failure)
    if (failure === undefined) settle.resolve(null)
    else settle.reject(failure)
    // The container may have gone, and its program with it.
    endProgram().catch(() => {})
  }
  const take = frames({
    line: (bytes) => lines.take(bytes),
    aside: (bytes) => {
      aside = Buffer.concat([aside, bytes]).subarray(-MOST_ASIDE)
    },
  })
  const data = (bytes: Buffer) => {
    if (over) return
    try {
      take(bytes)
    } catch (error) {
      stop(error as Error)
    }
  }

  async function start() {
    const env = Object.entries(options.env ?? {}).map(
      ([name, value]) => `${name}=${value}`,
    )
    const made = await make(command, {
      ...{ AttachStdin: true, AttachStdout: true, AttachStderr: true },
      ...(options.cwd === undefined ? {} : { WorkingDir: options.cwd }),
      Env: [...env, mark],
    })
    if (made === undefined)
      throw new EngineError(
        'EXEC_TARGET_NOT_FOUND',
        'there is no such container',
        'The room was removed, or never made.',
      )
    const handed = await engine.hijack(`/exec/${made.Id}/start`, {
      Detach: false,
      Tty: false,
    })
    socket = handed.socket
    if (over) {
      socket.destroy()
      await endProgram()
      return
    }
    socket.on('data', data)
    socket.on('error', (error) => stop(error))
    socket.on('close', () => {
      if (over) return
      engine
        .get<{ Running: boolean; ExitCode: number | null }>(`/exec/${made.Id}/json`)
        .catch(() => undefined)
        .then((about) => {
          if (over) return
          // Docker let go of it and it still runs: that is a talk broken off.
          if (about === undefined || about.Running) return stop()
          over = true
          lines.end()
          settle.resolve(about.ExitCode)
        })
    })
    if (handed.head.length > 0) data(handed.head)
    for (const bytes of waiting.splice(0)) socket.write(bytes)
    if (ending) socket.end()
  }
  start().catch((error: Error) => stop(error))

  return {
    write(line) {
      if (over || ending) return
      const bytes = Buffer.from(`${line}\n`)
      if (socket === undefined) waiting.push(bytes)
      else socket.write(bytes)
    },
    lines,
    closed,
    end() {
      ending = true
      socket?.end()
    },
    drop: () => stop(),
    aside: () => aside.toString('utf8'),
    held: () => lines.held,
  }
}
