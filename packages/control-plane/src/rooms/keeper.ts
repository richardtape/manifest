import { randomUUID } from 'node:crypto'
import { RoomError, type DoorOrders, type RoomDriver } from '../runtime/index.js'
import { createLine } from './line.js'
import type { Ends } from './ends.js'
import type { RoomRow, RoomStore } from './store.js'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const GB = 1024 ** 3

export interface RoomLimits {
  /** How many run at once, on this machine. */
  atOnce: number
  idleMs: number
  keptMs: number
  /** For one whose last save is in doubt. */
  doubtMs: number
  lostAfterMs: number
  /** What one room may hold. */
  mostBytes: number
  /** None is opened below this. */
  freeToOpen: number
  /** Below these every room is stopped: a full disk would take the platform's own database with it. */
  freeToRun: { bytes: number; files: number }
}
export const LIMITS: Omit<RoomLimits, 'atOnce'> = {
  idleMs: 45 * MINUTE,
  keptMs: 7 * DAY,
  doubtMs: 30 * DAY,
  lostAfterMs: 30_000,
  mostBytes: 4 * GB,
  freeToOpen: 20 * GB,
  freeToRun: { bytes: 5 * GB, files: 100_000 },
}

export interface RoomAsk {
  projectId: string
  userId: string
  work: string
  image: { name: string; digest: string }
  sessionId: string
  orders: DoorOrders
}
export type Opened =
  | { id: string; state: 'new' | 'as-it-was' }
  | { id: string | null; state: 'waiting'; place: number }
/** Why a room stopped or went: for the project's record, and never for the person who made the app. */
export type RoomEnd =
  | 'asked'
  | 'idle'
  | 'too-large'
  | 'disk-full'
  | 'restart'
  /** It ended with nobody asking: one that ran out of memory, or was stopped from outside. */
  | 'by-itself'
  | 'kept-long-enough'
  | 'credential-gone'
  | 'project-ended'
  | 'member-removed'

export type Keeper = ReturnType<typeof createKeeper>

/**
 * WHO HAS A ROOM, WHO WAITS, AND WHEN EACH GOES. Nothing else calls the driver to open, stop or remove one. It is one
 * process's, as the control plane is.
 */
export function createKeeper({
  driver,
  store,
  limits,
  now = Date.now,
  log = (line) => console.error(line),
  opened = () => {},
  ended = () => {},
  endsOf = async () => new Map(),
}: {
  driver: RoomDriver
  store: RoomStore
  limits: RoomLimits
  now?: () => number
  log?: (line: string) => void
  /** The rooms whose project, person or session is no more. Asked at every look, of all of them. */
  endsOf?: (rows: RoomRow[]) => Promise<Ends>
  /** Told of every room that begins to run, made or woken; not of one that ran already. */
  opened?: (row: RoomRow, state: 'new' | 'as-it-was') => void
  /** Told of every stop and removal, once it is done. */
  ended?: (row: RoomRow, how: 'stopped' | 'removed', why: RoomEnd) => void
}) {
  const line = createLine({ lostAfterMs: limits.lostAfterMs, now })
  /** Those that run or are being opened, and whose. It holds their place from before the first wait. */
  const taken = new Map<string, string>()
  /** The last use of each that runs: written to its row now and then, and not at every line. */
  const used = new Map<string, number>()
  /** How to stop hearing each one's door. A call there is use, whether or not anybody watches: a model that thinks. */
  const heard = new Map<string, () => void>()
  /** Those that should have stopped and may still run: asked again at each look, and their places held until then. */
  const undone = new Set<string>()
  /** One thing at a time for each room, so that nothing is stopped as it opens. */
  const turns = new Map<string, Promise<unknown>>()
  function inTurn<T>(id: string, what: () => Promise<T>): Promise<T> {
    const before = turns.get(id) ?? Promise.resolve()
    const mine = before.then(what, what)
    const settled = mine.catch(() => {})
    turns.set(id, settled)
    void settled.then(() => turns.get(id) === settled && turns.delete(id))
    return mine
  }
  const lastUse = (row: RoomRow) => used.get(row.id) ?? row.lastUsedAt.getTime()

  function unheard(id: string) {
    heard.get(id)?.()
    heard.delete(id)
  }
  async function stop(row: RoomRow, why: RoomEnd, more: Partial<RoomRow> = {}) {
    // Until it is known to have stopped it has its place, and is asked again.
    undone.add(row.id)
    await driver.rest(row.id)
    await store.change(row.id, {
      ...{ state: 'stopped', lastUsedAt: new Date(lastUse(row)), ...more },
    })
    undone.delete(row.id)
    taken.delete(row.id)
    used.delete(row.id)
    ended(row, 'stopped', why)
  }
  async function take(row: RoomRow, why: RoomEnd) {
    // Its row last: a removal that failed is found again by it.
    await driver.remove(row.id)
    await store.drop(row.id)
    undone.delete(row.id)
    taken.delete(row.id)
    used.delete(row.id)
    unheard(row.id)
    line.leave(row.id)
    ended(row, 'removed', why)
  }
  /** For many at once: one that fails is said, tried again at the next look, and keeps no other from its end. */
  async function each(rows: RoomRow[], what: (row: RoomRow) => Promise<unknown>) {
    for (const { id } of rows)
      await inTurn(id, async () => {
        // As it is now, and not as it was when the list was made.
        const row = await store.get(id)
        if (row !== undefined) await what(row)
      }).catch((error: Error) => log(`[rooms] ${id}: ${error.message}`))
  }

  async function begin(row: RoomRow, ask: RoomAsk): Promise<'new' | 'as-it-was'> {
    const spec = { id: row.id, projectId: row.projectId, image: ask.image.digest }
    if (row.heavy) {
      await driver.lighten(row.id)
      if ((await driver.used(row.id)) > limits.mostBytes) {
        // It may be the only copy: whoever saves the work says first that it is not.
        if (row.inDoubt)
          throw new RoomError(
            'ROOM_TOO_LARGE',
            'this room holds more than one may, and its last save is in doubt',
            'It is kept as it is. Say that the save is no longer in doubt, and it begins again from what was saved.',
          )
        // The work begins again from what was saved.
        await driver.remove(row.id)
        unheard(row.id)
      }
      await store.change(row.id, { heavy: false })
    }
    const ran = row.state === 'running'
    // Written first: one that runs, and whose row says that it does not, is stopped by nobody.
    await store.change(row.id, {
      ...{ state: 'running', image: ask.image.name, sessionId: ask.sessionId },
      lastUsedAt: new Date(now()),
    })
    let state: 'new' | 'as-it-was'
    try {
      state = await driver.open(spec, ask.orders)
    } catch (error) {
      // One that ran goes on running, and only its door was to be made again.
      if (!ran) {
        undone.add(row.id)
        await driver.rest(row.id)
        await store.change(row.id, { state: 'stopped' })
        undone.delete(row.id)
      }
      throw error
    }
    undone.delete(row.id)
    used.set(row.id, now())
    // Not before it opened: a door that this process has not opened says nothing to anybody.
    if (!heard.has(row.id))
      heard.set(
        row.id,
        driver.door(row.id, Number.MAX_SAFE_INTEGER, () => touch(row.id)),
      )
    if (!ran) opened({ ...row, image: ask.image.name }, state)
    return state
  }
  /** Somebody used it: a line in or out of a program, or a call at its door. */
  function touch(id: string): void {
    if (used.has(id)) used.set(id, now())
  }

  return {
    /** Opens the room of that work, or wakes it; or keeps its place in the line: ask again every few seconds. */
    async open(ask: RoomAsk): Promise<Opened> {
      const known = await store.find(ask.projectId, ask.userId, ask.work)
      // The line knows it by its work, since one that was never opened has no room yet.
      const waits = known?.id ?? `${ask.projectId}/${ask.userId}/${ask.work}`
      if (known === undefined || !taken.has(known.id)) {
        line.ask(waits, ask.userId)
        const free = limits.atOnce - taken.size
        const busy = (person: string) => [...taken.values()].includes(person)
        const waiting = (): Opened => ({
          ...{ id: known?.id ?? null, state: 'waiting' },
          place: line.place(waits) ?? 1,
        })
        if (!line.mayGo(waits, free, busy)) return waiting()
        // Taken before anything is waited for: two who ask at once are not both let in.
        const id = known?.id ?? randomUUID()
        taken.set(id, ask.userId)
        try {
          if ((await driver.free()).bytes < limits.freeToOpen) {
            log(
              '[rooms] none is opened: too little is free where Docker keeps its volumes',
            )
            taken.delete(id)
            return waiting()
          }
          line.leave(waits)
          if (known === undefined)
            await store.add({
              ...{ id, projectId: ask.projectId, userId: ask.userId, work: ask.work },
              ...{ image: ask.image.name, state: 'stopped', sessionId: ask.sessionId },
              ...{ heavy: false, inDoubt: false },
              ...{ lastUsedAt: new Date(now()), createdAt: new Date(now()) },
            })
          const state = await inTurn(id, async () => {
            const row = await store.get(id)
            return row === undefined ? null : begin(row, ask)
          })
          if (state !== null) return { id, state }
          // Removed while this waited its turn.
          taken.delete(id)
          return this.open(ask)
        } catch (error) {
          if (!undone.has(id)) taken.delete(id)
          throw error
        }
      }
      const state = await inTurn(known.id, async () => {
        const row = await store.get(known.id)
        // It stopped or went while this waited its turn, and gave its place back.
        if (row === undefined || !taken.has(row.id)) return null
        return begin(row, ask)
      })
      return state === null ? this.open(ask) : { id: known.id, state }
    },
    touch,
    doubt: (id: string, inDoubt: boolean) => store.change(id, { inDoubt }),
    rest: (id: string, why: RoomEnd = 'asked') =>
      inTurn(id, async () => {
        const row = await store.get(id)
        if (row?.state === 'running' || (row && undone.has(id))) await stop(row, why)
      }),
    remove: (id: string, why: RoomEnd = 'asked') =>
      inTurn(id, async () => {
        const row = await store.get(id)
        if (row !== undefined) await take(row, why)
      }),

    /** Every 30 seconds: what has been idle, what holds too much, and a disk that is nearly full. */
    async look(): Promise<void> {
      const rows = await store.all()
      const ends: Ends = await endsOf(rows).catch((error: Error) => {
        log(`[rooms] whose rooms have ended is not known: ${error.message}`)
        return new Map()
      })
      await each(
        rows.filter(({ id }) => ends.has(id)),
        async (row) => {
          const end = ends.get(row.id)!
          if (end.how === 'removed') return take(row, end.why)
          // Opened again meanwhile, with another session: that one is asked about at the next look.
          const was = rows.find(({ id }) => id === row.id)
          if (row.state === 'running' && row.sessionId === was?.sessionId)
            await stop(row, end.why)
        },
      )
      const running = (await store.all()).filter(({ state }) => state === 'running')
      if (running.length === 0) return
      const free = await driver.free().catch((error: Error) => {
        log(`[rooms] what is free is not known: ${error.message}`)
        return null
      })
      const full =
        free !== null &&
        (free.bytes < limits.freeToRun.bytes || free.files < limits.freeToRun.files)
      if (full) log('[rooms] the disk is nearly full: every room is stopped')
      await each(running, async (row) => {
        if (row.state !== 'running') return
        if (undone.has(row.id)) return stop(row, 'by-itself')
        if (full) {
          // Its own part in it alone makes one lighter: another's database is not emptied for that.
          const its = await driver.used(row.id).catch(() => 0)
          return stop(row, 'disk-full', { heavy: its > limits.mostBytes })
        }
        // It holds a place, and its door a key, that others wait for.
        if ((await driver.state(row.id)) !== 'running') return stop(row, 'by-itself')
        if (now() - lastUse(row) >= limits.idleMs) return stop(row, 'idle')
        if ((await driver.used(row.id)) > limits.mostBytes)
          return stop(row, 'too-large', { heavy: true })
        await store.change(row.id, { lastUsedAt: new Date(lastUse(row)) })
      })
    },
    /** Now and then: what was kept long enough, and what is there with no row, or has a row and is not there. */
    async tidy(): Promise<void> {
      const old = (row: RoomRow) =>
        row.state === 'stopped' &&
        !taken.has(row.id) &&
        now() - lastUse(row) >= (row.inDoubt ? limits.doubtMs : limits.keptMs)
      await each((await store.all()).filter(old), async (row) => {
        if (old(row)) await take(row, 'kept-long-enough')
      })
      const there = await driver.all()
      const rows = new Set((await store.all()).map(({ id }) => id))
      for (const { id } of there)
        if (!rows.has(id) && !taken.has(id))
          await inTurn(id, () => driver.remove(id)).catch((error: Error) =>
            log(
              `[rooms] ${id}, which nobody knows, could not be removed: ${error.message}`,
            ),
          )
    },
    /** As this process starts: what ran has nobody who talks to it, and its door a key nobody can take back. */
    async boot(): Promise<void> {
      const runs = new Set(
        (await driver.all())
          .filter(({ state }) => state === 'running')
          .map(({ id }) => id),
      )
      const rows = await store.all()
      const were = rows.filter(({ id, state }) => state === 'running' || runs.has(id))
      // Held from here: one that cannot be stopped keeps its place, and is asked again at each look.
      for (const { id, userId } of were) taken.set(id, userId)
      await each(were, async (row) => {
        if (row.state !== 'running') await store.change(row.id, { state: 'running' })
        await stop(row, 'restart')
      })
      for (const { id } of rows) runs.delete(id)
      // Known to nobody: `tidy` takes them away.
      for (const id of runs)
        await driver
          .rest(id)
          .catch((error: Error) => log(`[rooms] ${id}: ${error.message}`))
    },
  }
}
