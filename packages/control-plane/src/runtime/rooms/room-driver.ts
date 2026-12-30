/**
 * AN AGENT'S ROOM: a closed place for one piece of work, with one way out. An agent runs there, with a shell and a browser,
 * on files it changes and an app it tries. A room is no environment of a project and has no address: whoever runs it
 * talks to the programs in it through here. What runs there is the caller's own; nothing in this folder knows of it.
 *
 * EVERYTHING THAT COMES OUT OF A ROOM IS A STRANGER'S: its lines, its files and their names.
 */
export interface RoomDriver {
  /** The wall it really gives, and never the one that was asked for. */
  readonly wall: RoomWall
  /**
   * Makes the room, or wakes it: `as-it-was` has its files, its conversations and its database as they were left, and
   * nothing of what ran. Its containers are made again over them, from `spec.image` as it is now. What still runs there
   * goes on when it is open already, and the door takes these orders. Two at once are one room.
   */
  open(spec: RoomSpec, orders: DoorOrders): Promise<'new' | 'as-it-was'>
  /** The models that the app being tried may ask: when this answers, the door holds to it. */
  order(id: string, change: { appModels: string[] }): Promise<void>
  state(id: string): Promise<RoomState>
  /** Writes files, over what is there. A path is within `where`, and one that leads out of it is refused. */
  put(id: string, where: RoomFolder, files: RoomFile[]): Promise<void>
  /** Starts a program in the workspace, as the agent's own user. */
  run(id: string, command: string[]): Talk
  /** The door's lines after the one numbered `after`, and each new one. Answers how to stop listening. */
  door(id: string, after: number, on: (line: DoorLine) => void): () => void
  /** What its files, conversations and database hold. */
  used(id: string): Promise<number>
  /**
   * What is free where rooms keep theirs, which need not be this machine's own disk. LOOK AT IT WHILE ROOMS RUN: a file that
   * was deleted and is still written to is in no count of `used`, and only stopping the room gives its space back.
   */
  free(): Promise<{ bytes: number; files: number }>
  /**
   * Stops a room that holds too much, and empties what can be made again: the database and the installed packages. It may
   * not be enough, so look at `used` again.
   */
  lighten(id: string): Promise<void>
  /** Stops it and keeps it, the database in its own way first. The door forgets its key. Well when it does not run. */
  rest(id: string): Promise<void>
  /** Takes it away with all it kept. Well when it is not there. */
  remove(id: string): Promise<void>
  /** Every room there is, a part of one among them. */
  all(): Promise<{ id: string; projectId: string; state: RoomState }[]>
}

export type RoomWall = 'container' | 'gvisor'
/** `part`: something of it is there, and not enough to wake. */
export type RoomState = 'gone' | 'part' | 'stopped' | 'running'
/** `job` can be read in there and not changed; `home` is made afresh at each `open`. */
export type RoomFolder = 'workspace' | 'job' | 'home'

export interface RoomSpec {
  id: string
  projectId: string
  /** An image an administrator has allowed, by its digest or its local id. */
  image: string
}
export interface RoomFile {
  path: string
  bytes: Buffer
}
export interface DoorOrders {
  /** Goes to the door's standard input, and nowhere else. */
  key: string
  agentModel: string
  appModels: string[]
}
/** `n` counts on for the room's life. `line` has a call's numbers, and never a word of what was said. */
export interface DoorLine {
  n: number
  line: Record<string, unknown>
}

/** Both ends of a program in a room. */
export interface Talk {
  write(line: string): void
  /** Cut at `\n` alone. Read them: a program whose lines nobody reads is made to wait. */
  lines: AsyncIterable<string>
  /** Its exit code; null for one that still ran when its talk was dropped, which ends it. */
  closed: Promise<number | null>
  /** No more input. */
  end(): void
  drop(): void
  /** The last of what it said on its standard error. */
  aside(): string
  /** How many bytes wait unread. */
  held(): number
  /** How many bytes of input the program has not taken. Look at it as you write: nothing else holds you back. */
  unsent(): number
}

export type RoomErrorCode =
  | 'ROOM_NOT_RUNNING'
  | 'ROOM_IMAGE_MISSING'
  | 'ROOM_WALL_TOO_WEAK'
  | 'ROOM_PATH_REFUSED'
  | 'ROOM_OF_ANOTHER'
  | 'ROOM_ENGINE'
  | 'ROOMS_NOT_OFFERED'
  | 'ROOM_IMAGE_NOT_ALLOWED'
  | 'ROOM_TOO_LARGE'

export class RoomError extends Error {
  constructor(
    readonly code: RoomErrorCode,
    message: string,
    readonly hint: string,
  ) {
    super(message)
    this.name = 'RoomError'
  }
}
