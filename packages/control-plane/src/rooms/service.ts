import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { projects, type Db } from '../db/index.js'
import {
  actingContext,
  makeRedactor,
  publishEvent,
  type EventBus,
  type EventInput,
} from '../observability/index.js'
import { personName } from '../projects/index.js'
import { RoomError, type RoomDriver, type RoomWall } from '../runtime/index.js'
import { endsOf } from './ends.js'
import { createKeeper, LIMITS, type Keeper, type RoomEnd } from './keeper.js'
import { databaseRooms, type RoomRow, type RoomStore } from './store.js'

const LOOK_MS = 30_000
/** One hour of looks. */
const LOOKS_PER_TIDY = 120

const ENDS: Record<RoomEnd, string> = {
  asked: 'as was asked',
  idle: 'because nobody had used it for 45 minutes',
  'too-large': 'because it held more than a room may',
  'disk-full': 'because the platform’s disk was nearly full',
  restart: 'because the platform restarted',
  'by-itself': 'because it had ended by itself',
  'kept-long-enough': 'because nobody had opened it for as long as one is kept',
  'credential-gone': 'because its agent session had ended',
  'project-ended': 'because its project was switched off',
  'member-removed': 'because the person it worked for was taken off the project',
}

/** Whose rooms a platform's are, on a Docker it may share: by the database that has their rows, and no secret of it. */
export function roomsOwner(databaseUrl: string): string {
  const { host, pathname } = new URL(databaseUrl)
  return createHash('sha256').update(`${host}${pathname}`).digest('hex').slice(0, 12)
}

/** What rooms are made with, once there is a wall and a Docker that gives it. */
export interface RoomsAtWork {
  driver: RoomDriver
  keeper: Keeper
}
export interface RoomsService {
  store: RoomStore
  /** The images an administrator has allowed, by name. */
  images: Record<string, string>
  /** Throws a `RoomError` that says why there are none. */
  atWork(): RoomsAtWork
  /** The wall that is really given; null while there is none. */
  wall(): RoomWall | null
  /** `on` is told when that room stops or goes. Answers how to stop listening. */
  whenEnded(roomId: string, on: () => void): () => void
  /** BEFORE THE FIRST REQUEST: what still ran is stopped. Then a look every 30 seconds. Never fails: it says so and tries again. */
  start(): Promise<'ready' | 'no-wall' | 'failed'>
  /** One look, as the clock would have it. */
  look(): Promise<void>
  stop(): Promise<void>
  /** Every event that was to be published has been. */
  idle(): Promise<void>
}

/**
 * AGENTS' ROOMS, AS THIS PROCESS HAS THEM: the driver when there is one, the keeper, the clock that has it look, and an event
 * for each opening, stop and removal. ONE for each process, like the bus.
 */
export function createRooms({
  db,
  bus,
  wall,
  images,
  atOnce,
  driver: makeDriver,
  store = databaseRooms(db),
  log = (line) => console.error(line),
  everyMs = LOOK_MS,
  startsWithinMs = 30_000,
}: {
  db: Db
  bus: EventBus
  /** The least that is accepted. Undefined: none opens. */
  wall: RoomWall | undefined
  images: Record<string, string>
  atOnce: number
  driver: (wall: RoomWall) => Promise<RoomDriver>
  store?: RoomStore
  log?: (line: string) => void
  everyMs?: number
  /** How long `start` waits: the platform serves its apps whatever Docker does. */
  startsWithinMs?: number
}): RoomsService {
  let its: RoomsAtWork | undefined
  let why =
    wall === undefined
      ? new RoomError(
          'ROOMS_NOT_OFFERED',
          'this platform offers no rooms for agents',
          'An administrator chooses a wall with MANIFEST_ROOM_WALL. `make doctor` says what is missing.',
        )
      : notYet()
  let looks = 0
  let said = ''
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  let now: Promise<void> = Promise.resolve()
  const publishing = new Set<Promise<void>>()
  const listening = new Map<string, Set<() => void>>()

  async function publish(
    row: RoomRow,
    type: 'agent_room.opened' | 'agent_room.stopped' | 'agent_room.removed',
    detail: Record<string, unknown>,
    words: string,
  ) {
    // Whoever asked for it; the person it works for when nobody did.
    const by = actingContext.getStore()
    if (type === 'agent_room.removed') {
      const [project] = await db
        .select({ state: projects.state })
        .from(projects)
        .where(eq(projects.id, row.projectId))
      // Its last event is its own end, and nobody can read another.
      if (project?.state === 'deleted') return
    }
    const input: EventInput = {
      ...{ projectId: row.projectId, subject: `agent_room:${row.id}`, type },
      machineDetail: {
        ...{ roomId: row.id, ...detail },
        via: by?.token ? 'token' : 'session',
        ...{ userId: by?.userId ?? row.userId, tokenId: by?.token?.id ?? null },
      },
      humanMessage: `The room where ${await personName(db, row.userId)}'s agent works was ${words}.`,
    }
    await publishEvent(db, bus, input, makeRedactor([]))
  }
  function tell(...of: Parameters<typeof publish>) {
    const one: Promise<void> = publish(...of)
      .catch((error: Error) =>
        log(`[rooms] ${of[0].id}: its ${of[1]} was not recorded: ${error.message}`),
      )
      .finally(() => publishing.delete(one))
    publishing.add(one)
  }

  /** Once at a time, whoever asks. */
  let beginning: Promise<void> | undefined
  const begin = () => (beginning ??= beginOnce().finally(() => (beginning = undefined)))
  async function beginOnce(): Promise<void> {
    if (its !== undefined || wall === undefined) return
    const driver = await makeDriver(wall)
    const keeper = createKeeper({
      ...{ driver, store, log, limits: { ...LIMITS, atOnce } },
      endsOf: (rows) => endsOf(db, rows),
      opened: (row, state) =>
        tell(
          row,
          'agent_room.opened',
          { state, image: row.image },
          state === 'new' ? 'opened' : 'opened again, as it was left',
        ),
      ended(row, how, reason) {
        tell(row, `agent_room.${how}`, { reason }, `${how} ${ENDS[reason]}`)
        for (const on of [...(listening.get(row.id) ?? [])]) on()
      },
    })
    // Before anything opens: what ran has doors with keys. One that will not stop keeps its place, and is asked again.
    await keeper.boot()
    its = { driver, keeper }
  }
  function fails(error: Error) {
    why = error instanceof RoomError ? error : notYet()
    // Once, and not at each look: Docker may be away for days.
    if (error.message !== said) log(`[rooms] ${error.message}`)
    said = error.message
  }
  async function look(): Promise<void> {
    if (wall === undefined) return
    try {
      await begin()
      await its!.keeper.look()
      if (looks++ % LOOKS_PER_TIDY === 0) await its!.keeper.tidy()
    } catch (error) {
      fails(error as Error)
    }
  }
  /** One after another, whoever asks: the clock, or a test. */
  const inTurn = () => (now = now.then(look))
  const soon = () => {
    if (stopped) return
    timer = setTimeout(() => void inTurn().then(soon), everyMs)
    timer.unref()
  }

  return {
    store,
    images,
    atWork() {
      if (its === undefined) throw why
      return its
    },
    wall: () => its?.driver.wall ?? null,
    whenEnded(roomId, on) {
      const all = listening.get(roomId) ?? new Set()
      listening.set(roomId, all.add(on))
      return () => {
        all.delete(on)
        if (all.size === 0 && listening.get(roomId) === all) listening.delete(roomId)
      }
    },
    async start() {
      if (wall === undefined) return 'no-wall'
      let late: NodeJS.Timeout | undefined
      const tooLong = new Promise<never>((_, reject) => {
        late = setTimeout(() => reject(notYet()), startsWithinMs)
      })
      await Promise.race([begin(), tooLong]).catch(fails)
      clearTimeout(late)
      soon()
      return its === undefined ? 'failed' : 'ready'
    },
    look: inTurn,
    async stop() {
      stopped = true
      clearTimeout(timer)
      await now
    },
    async idle() {
      while (publishing.size > 0) await Promise.all(publishing)
    },
  }
}

function notYet(): RoomError {
  return new RoomError(
    'ROOM_ENGINE',
    'rooms cannot be reached just now',
    'Ask again in a minute: the platform tries every 30 seconds.',
  )
}
