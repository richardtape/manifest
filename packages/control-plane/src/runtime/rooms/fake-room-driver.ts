import { DoorLines } from './docker/door-lines.js'
import { pathWithin } from './docker/files.js'
import {
  RoomError,
  type DoorOrders,
  type RoomDriver,
  type RoomFolder,
  type RoomSpec,
  type RoomState,
  type Talk,
} from './room-driver.js'

interface Room {
  spec: RoomSpec
  orders: DoorOrders | null
  files: Record<RoomFolder, Map<string, Buffer>>
  lines: DoorLines
  talks: Set<Talk>
}
/** What a pretend program does: lines in, and lines and a code out. */
export type Pretend = (
  command: string[],
  room: { files: Record<RoomFolder, Map<string, Buffer>> },
  io: { say(line: string): void; heard: AsyncIterable<string>; exit(code: number): void },
) => void | Promise<void>

/** `cat <path>` and `echo-lines`, which the contract runs on both drivers. */
const small: Pretend = async ([name, path], { files }, { say, heard, exit }) => {
  if (name === 'cat') {
    const folder = (['workspace', 'job', 'home'] as const).find((one) =>
      path!.startsWith(one === 'home' ? '/home/agent/' : `/${one}/`),
    )
    const within = path!.replace(/^\/(home\/agent|workspace|job)\//, '')
    const bytes = folder && files[folder].get(within)
    if (bytes) for (const line of bytes.toString().split('\n')) say(line)
    return exit(bytes ? 0 : 1)
  }
  if (name === 'sh') for await (const line of heard) say(`got ${line}`)
  exit(0)
}

function pretendTalk(
  begin: (io: Parameters<Pretend>[2]) => void | Promise<void>,
  left: () => void,
): Talk {
  const queue = (): {
    push(line: string): void
    end(): void
    all: AsyncIterable<string>
  } => {
    const ready: string[] = []
    let over = false
    let wake = () => {}
    return {
      push: (line) => {
        if (!over) ready.push(line)
        wake()
      },
      end: () => {
        over = true
        wake()
      },
      all: {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            if (ready.length > 0) yield ready.shift()!
            else if (over) return
            else await new Promise<void>((resolve) => (wake = resolve))
          }
        },
      },
    }
  }
  const [into, out] = [queue(), queue()]
  let ends!: (code: number | null) => void
  const closed = new Promise<number | null>((resolve) => (ends = resolve))
  const over = (code: number | null) => {
    into.end()
    out.end()
    ends(code)
    left()
  }
  void begin({ say: out.push, heard: into.all, exit: over })
  return {
    ...{ write: into.push, end: into.end, lines: out.all, closed },
    ...{ drop: () => over(null), aside: () => '', held: () => 0, unsent: () => 0 },
  }
}

/** Rooms in memory, for the tests of whatever uses them. Its wall is none, and it says `container`. */
export function createFakeRooms(program: Pretend = small): RoomDriver & {
  /** As if a door had said it. */
  say(id: string, line: Record<string, unknown>): void
  orders(id: string): DoorOrders | null
  holds: Map<string, number>
} {
  const rooms = new Map<string, Room>()
  const holds = new Map<string, number>()
  const running = (id: string) => {
    const room = rooms.get(id)
    if (room === undefined || room.orders === null)
      throw new RoomError('ROOM_NOT_RUNNING', 'this room does not run', 'Open it first.')
    return room
  }
  const state = (id: string): RoomState => {
    const room = rooms.get(id)
    return room === undefined ? 'gone' : room.orders === null ? 'stopped' : 'running'
  }
  const rest = async (id: string) => {
    const room = rooms.get(id)
    if (room === undefined) return
    for (const one of [...room.talks]) one.drop()
    room.orders = null
  }
  return {
    wall: 'container',
    holds,
    async open(spec, orders) {
      const was = rooms.get(spec.id)
      if (was !== undefined && was.spec.projectId !== spec.projectId)
        throw new RoomError(
          'ROOM_OF_ANOTHER',
          'it is another project’s',
          'Use another id.',
        )
      const files = was?.files ?? {
        workspace: new Map(),
        job: new Map(),
        home: new Map(),
      }
      if (was?.orders === null) files.home = new Map()
      const lines = was?.lines ?? new DoorLines()
      rooms.set(spec.id, {
        spec,
        orders: { ...orders },
        files,
        lines,
        talks: was?.talks ?? new Set(),
      })
      return was === undefined ? 'new' : 'as-it-was'
    },
    async order(id, { appModels }) {
      running(id).orders!.appModels = appModels
    },
    state: async (id) => state(id),
    async put(id, where, files) {
      const room = running(id)
      for (const { path } of files) pathWithin(path)
      for (const { path, bytes } of files) room.files[where].set(path, bytes)
    },
    run(id, command) {
      const room = rooms.get(id)
      if (room === undefined || room.orders === null) {
        const gone = Promise.reject(
          new RoomError('ROOM_NOT_RUNNING', 'it does not run', 'Open it.'),
        )
        gone.catch(() => {})
        const lines = { [Symbol.asyncIterator]: () => ({ next: () => gone }) }
        const nothing = () => {}
        return {
          lines,
          closed: gone,
          write: nothing,
          end: nothing,
          drop: nothing,
          aside: () => '',
          held: () => 0,
          unsent: () => 0,
        }
      }
      const one: Talk = pretendTalk(
        (io) => program(command, room, io),
        () => queueMicrotask(() => room.talks.delete(one)),
      )
      room.talks.add(one)
      return one
    },
    door: (id, after, on) => rooms.get(id)?.lines.listen(after, on) ?? (() => {}),
    used: async (id) => holds.get(id) ?? 0,
    free: async () => ({ bytes: 100 * 1024 ** 3, files: 1_000_000 }),
    async lighten(id) {
      await rest(id)
      holds.delete(id)
    },
    rest,
    async remove(id) {
      await rest(id)
      rooms.delete(id)
    },
    all: async () =>
      [...rooms].map(([id, { spec }]) => ({
        id,
        projectId: spec.projectId,
        state: state(id),
      })),
    say: (id, line) => rooms.get(id)?.lines.say(line),
    orders: (id) => rooms.get(id)?.orders ?? null,
  }
}
