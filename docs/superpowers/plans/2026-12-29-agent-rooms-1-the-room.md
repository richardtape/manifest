# Agent Rooms, Step 1: the Room and its Door. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The platform's own code can make a closed room, talk to a program in it, stop it, wake it and remove it, and tests show what it cannot reach.

**Architecture:** `packages/door` is the one way out, a small program in an image of its own. `runtime/rooms/` holds a `RoomDriver` interface, a fake, and a Docker driver over the Engine client that is already there. No database and no API here: step 2 adds both.

**Tech Stack:** TypeScript, Node 24, the Docker Engine API v1.44, Vitest; plain `.mjs` with no package in the door.

**Spec:** [`2026-12-29-agent-rooms-design.md`](../specs/2026-12-29-agent-rooms-design.md), approved by Rich 2026-12-29. The trial it grows from: `~/Developer/manifest-sandbox-trial` (`FINDINGS.md`, `room/`, `talk/`, `probes/`). Steps 2 to 5 of the design each get a plan when the one before is done.

**Execution:** Rich said to go ahead and build (2026-12-29). Native, by one agent, with a fresh review of the whole at the end.

## Global Constraints

- **Worktree `~/Developer/manifest-rooms`, branch `agent-rooms`. No `.env` in it**: tests take their database from there, and `pnpm test` empties the one that 7100 uses. A test that needs a database gets a throwaway Postgres by the three `MANIFEST_*DATABASE_URL` settings.
- 7100, 7105 and every `manifest-*` container stay as they are. Nothing is pushed.
- Everything of a room is named `mf-room-<id>-…` and labelled `manifest.room=<id>`. Tests touch nothing else.
- **agent** 4 GB, 2 CPUs, 1,024 processes. **door** 512 MB, 64 processes. **database** 512 MB. Memory with no swap.
- No capability, `no-new-privileges`, read-only root, not root, `--init`, no folder of the host, no Docker socket.
- The network: `Internal`, `gateway_mode_ipv4=isolated`, a `/28` of `10.98.0.0/16`, fixed addresses, no `Dns`. The edge is never on it.
- The key is only ever on the door's standard input. Never in an argument, an environment, a label, a log or an error.
- `/v1/responses` stays shut.
- No source file over 400 lines, no test over 800.
- pi is named nowhere in the platform's code.

## Review Focus

1. **The control plane dies half-way through making a room:** the next look finds the pieces by their label and can remove them.
2. **Two opens of one room at once:** one room, and both callers get it.
3. **A room woken after Docker itself restarted:** its containers are stopped, and the door has no key until it is told one.
4. **A program that prints without end, or one line without end:** the platform's memory stays level.
5. **A file path from a caller that leads elsewhere** (`../`, a link that pi left): refused, or it lands inside.

## Files

| File | Holds |
|---|---|
| `packages/door/src/{question,lookover,mirror,listening,answer,door,main}.mjs` | what may be asked of a model; reading a body before it is parsed; what may be asked of the mirror; listening to an answer; handing one back; the three ports; the program |
| `packages/door/Dockerfile` | its image, `manifest-door:local` |
| `packages/control-plane/src/runtime/rooms/room-driver.ts` | the interface |
| `…/rooms/fake-room-driver.ts` | in memory, for step 2's tests |
| `…/rooms/contract.ts` | one suite that both drivers pass |
| `…/rooms/docker/{names,specs,network,door,talk,files,disk,driver}.ts` | the Docker driver, by what each is for |
| `…/rooms/docker/walls.docker.test.ts` | S8's table |

---

### Task 1: The door

**Produces:** `createDoor({ key, agentModel, appModels, host, names, ports: { agent, app, mirror }, model, mirror, log, missingSoFar?, quietMs? })`, with `listening`, `ports`, `setAppModels(models)`, `setMissing(n)`, `close()`. The program reads one JSON line, `{ key, agentModel, appModels, missingSoFar }`, then `{ appModels }` or `{ missingSoFar }`.

- [ ] **Step 1:** Bring over the trial's 132 tests, in the repository's Vitest and style, `buildModels` now `agentModel: string`. FAIL.
- [ ] **Step 2:** Bring over the door, split as above. PASS, every one.
- [ ] **Step 3: Failing tests** for what is new:
  - *"the app's port takes POST /v1/embeddings with a model of its own, and passes on `{ model, input, encoding_format, dimensions }` alone"*, *"the agent's port refuses it"*, *"it refuses a model that is not the app's, an input that is no text or list of texts, and a field it does not know"*
  - *"the mirror is asked as `registry.npmjs.org` over https, so its lockfiles hold npm's own address"*
  - *"an app with no model allowed yet is told so, and nothing goes on"*
- [ ] **Step 4:** Implement. PASS. **Commit** — `feat(door): the one way out of a room`
- [ ] **Step 5: Measured with real npm** through a door before a throwaway mirror: `npm install qrcode@1.5.4 --save-exact`, then every `resolved` is `https://registry.npmjs.org/`. If it is not, the `Host` goes back to the door's own name, and step 3 of the design keeps the app's rewriting. Written here either way.

### Task 2: Two-way talk

**Produces:** in `docker/talk.ts`,
```ts
export interface Talk {
  write(line: string): void
  lines: AsyncIterable<string>
  closed: Promise<number | null>   // the exit code; null when the program was still running as the talk ended
  end(): void                      // no more input
  drop(): void
}
export function talk(engine: EngineClient, containerId: string, command: string[], options?: { user?: string; cwd?: string; env?: Record<string, string> }): Talk
```
`EngineClient` gains `hijack(path, body): Promise<{ socket: Socket; head: Buffer }>`.

- [ ] **Step 1: Failing tests** against a pretend Engine on a socket: a line of 1 MB whole; U+2028 cuts nothing; a character split between two frames; a line over 16 MB fails the talk and holds no more than that; a reader that stops makes the socket pause, and nothing is lost when it goes on (Review Focus 4); an exit code; a container that is gone.
- [ ] **Step 2:** Implement. PASS. **Commit** — `feat(runtime): two-way talk with a program in a container`

### Task 3: The interface, its contract and the fake

**Produces:** `room-driver.ts`:
```ts
export interface RoomSpec { id: string; projectId: string; image: string }      // image: a digest or a local id
export interface DoorOrders { key: string; agentModel: string; appModels: string[]; missingSoFar: number }
export interface DoorLine { n: number; at: string; line: Record<string, unknown> }
export type RoomState = 'gone' | 'part' | 'stopped' | 'running'
export interface RoomDriver {
  readonly wall: 'container' | 'gvisor'
  open(spec: RoomSpec, orders: DoorOrders): Promise<'new' | 'as-it-was'>
  order(id: string, change: { appModels: string[] }): Promise<void>
  state(id: string): Promise<RoomState>
  put(id: string, where: 'workspace' | 'job' | 'home', files: { path: string; bytes: Buffer }[]): Promise<void>
  run(id: string, command: string[]): Talk
  door(id: string, after: number, on: (line: DoorLine) => void): () => void
  used(id: string): Promise<{ bytes: number }>
  room(): Promise<{ freeBytes: number }>
  rest(id: string): Promise<void>
  remove(id: string): Promise<void>
  all(): Promise<{ id: string; projectId: string; state: RoomState }[]>
}
```
Refusals are a `RoomError` with a code: `ROOM_NOT_RUNNING`, `ROOM_IMAGE_MISSING`, `ROOM_WALL_TOO_WEAK`, `ROOM_PATH_REFUSED`, `ROOM_NO_SPACE`, `ROOM_ENGINE`.

- [ ] **Step 1:** `contract.ts`, against the fake: opening twice is one room; `as-it-was` keeps a file; `rest` and `remove` twice are well; `put` refuses `../x`, an absolute path and a NUL; `run` on a stopped room is `ROOM_NOT_RUNNING`; the key is in nothing it answers or throws. FAIL.
- [ ] **Step 2:** The fake. PASS. **Commit** — `feat(rooms): what a room is, and a pretend one`

### Task 4: The Docker driver

- [ ] **Step 1: Failing unit tests** of what is asked of Docker, as the Engine's own bodies: every line of *Global Constraints* for each of the three; the door on the door's network and the room's; `runsc` on all three when it is the wall; no key in any body.
- [ ] **Step 2:** `names`, `specs`, `network`. The doors' network `manifest-doors` is `Internal`, and holds LiteLLM and the mirror beside the doors. PASS.
- [ ] **Step 3: Failing Docker tests:** the contract, on real containers with a small image of the test's own; the database keeps a record written just before `rest`; Docker's own stop, then `open` (Review Focus 3); a make that fails half-way, then `remove`, leaves nothing by label (1); two opens at once (2); a link left at `/workspace/x` to `/job` does not lead `put` out (5).
- [ ] **Step 4:** `door`, `files`, `disk`, `driver`. PASS. **Commit** — `feat(rooms): rooms in Docker`

### Task 5: The walls

- [ ] **Step 1:** S8's table as `walls.docker.test.ts`, each row beside a twin that succeeds, **from the agent and from the door**: the laptop's ports, the platform's Postgres, edge, IdP and registry, another room, the internet, cloud metadata, the bridge address. From the door, LiteLLM and the mirror are reached and nothing else is.
- [ ] **Step 2:** Settings read back from inside and from `inspect`. The key looked for everywhere, beside a word that the same search finds. Memory and processes past their limits, with a second room at work.
- [ ] **Step 3:** All PASS, or stop and tell Rich. **Commit** — `test(rooms): what a room cannot reach`

### Task 6: The second wall

- [ ] **Step 1:** `scripts/rooms-gvisor.sh`: a Lima VM of its own with Docker and gVisor, from the trial's `vm/`, running Tasks 4 and 5's Docker tests there. It removes its VM.
- [ ] **Step 2:** Run it. Results written here. **Commit** — `test(rooms): the same under gVisor`

### Task 7: A review of the whole

- [ ] A fresh reviewer on the most capable model, given the code and not our reasons, as somebody who wants out of the room. Each finding is mended with a test that failed first.

## What executing this plan found

- **Task 1, npm through the door (2026-12-29):** asked as `registry.npmjs.org` over https, a mirror of our own hands out npm's addresses, and npm 11 fetches them through the door by itself. `npm install qrcode@1.5.4`: 29 of 29 `resolved` are `https://registry.npmjs.org/`, and `npm ci` from an empty cache passes. So the app's rewriting of addresses is not needed in a room.
- **Tasks 2 to 5 (2026-12-29).** On Docker Desktop, on a busy laptop: `rooms.docker.test.ts` 23, `walls.docker.test.ts` 11. A room opens in about 1.6 s.
- **F1, the door ended as it opened, or was never started.** Attaching to it sent a body (`{}`) that Docker does not read there. By its timing it became the door's first input, or held the connection up. Reproduced with three rooms opened again and again; none in the 141 openings after. `hijack` now sends no body unless given one, and gives up after 20 seconds.
- **F2, rooms that open together asked for the same subnet**, and one ran out of tries. Each now takes any free one.
- **F3, the walls' twin did its work:** the first address for this machine was an IPv6 one that nobody reached, the twin neither.
- **F4, a search for the key found itself** on its own command line. It is now given in base64, beside decoys in a file and in an environment that it must find.
- **`isolated` and the doors' own network hold:** the door reaches the gateway and the mirror, and none of the platform's database, edge, sign-in or registry, which S8's door could.
- **Task 7, the review (2026-12-29).** A fresh reader, as somebody who wants out: no way out of a room, to the key or into another room. One Critical and eight Important faults, all mended, each with a test but where it says otherwise:
  - **C1:** a few MB of empty lines cost our own process gigabytes. Lines are now kept as bytes and made as they are read.
  - **I1 to I3:** a room of another project was cleared away as it was refused; a failed opening went on working after it had answered; the count of names could be lost, or miss those on their way.
  - **I4: a deleted file that is still written to is in no count of a room's disk.** `free()` sees it, in bytes and in files. **Step 2's 30-second look must read both, and stop rooms below the floor.** *No test here.*
  - **I5 to I8:** a frozen `tar`, a listener that throws, a folder that may not be written to, and many small writes aside.
  - **Minor, mended:** M2 to M4, M6 to M10, M12, and labels and log limits on our helpers. *M7's fixed addresses, M2 and M12 have no test of their own.*
  - **Accepted:** a program can dodge the end of its dropped talk, inside its own room, until `rest` (M1); `docker volume prune -a` run by hand could take the marker of a room that is stopped, whose next opening then begins afresh (M5).
- **Task 6, the second wall (2026-12-29, 23:31).** `scripts/rooms-gvisor.sh` makes a Lima VM (Ubuntu 24.04.4, 7 GB), runs the 39 tests of `rooms` and `walls` under an ordinary container and under gVisor (`release-20261230.0`), and removes it. **39 of 39 under both.** The platform's own containers have stand-ins there, by the same names. *Not measured: a real agent and Chromium in a room of the platform's own; S8 did that with its own.*
- **F5, a room was answered as open with nobody in it.** One that ran out of memory under gVisor is still said to run for about a tenth of a second. Opened just then, it was given a new door and called ready. It is now looked at again, and woken as any other that stopped. Three runs of three since.
- **F6, a memory test that tested nothing:** busybox `tail /dev/zero` gives up by itself, and the test passed under gVisor for that reason alone. It now fills the memory, and says how far it came.
- **What running out does:** in an ordinary container the program ends and the room goes on; under gVisor the whole room ends (128), and wakes with its files. The other room is not touched under either.
- **Never run two Vitest processes that share a `TMPDIR`:** each clears `manifest-test-repos` as it starts, and a run of the whole suite was spoiled by it. The script has a folder of its own.
