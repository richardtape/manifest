# Agent Rooms, Step 3: pi in a Room. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In `manifest-app`, pi works in the platform's closed rooms and no longer in containers our own server makes, and the person sees no difference but one honest sentence when they must wait.

**Architecture:** pi's `Place` (`builders/pi/place.ts`) gets a second implementation, `roomPlace`, over a small `Rooms` interface. The round, which holds the conversation's token, makes `Rooms` from the platform's API and lends it through the `Desk`. pi's image is made ready to be told where its door, mirror and database are.

**Tech Stack:** TypeScript, `@manifest/contract` 1.11.0, `ws`, Vitest, `@manifest/mock` with a `roomProgram`.

**Spec:** [`2026-12-29-agent-rooms-design.md`](../specs/2026-12-29-agent-rooms-design.md), *In `manifest-app`* and *Its life*. **Needs** step 2 ([plan](./2026-12-29-agent-rooms-2-the-api.md)). How a client uses rooms: [`docs/api/frontend.md`](../../api/frontend.md), *A closed room for your agent*.

## Before Task 1

- **`manifest-app` reads the contract and the mock from `~/Developer/manifest`'s working tree** (`link:` in three `package.json`s). They are at 1.10.0 there until Rich merges `agent-rooms`. **Ask him first.** If it is not merged, work in a new worktree of `manifest-app` whose links point to `~/Developer/manifest-rooms`, and commit no changed link.
- Read `manifest-app/docs/ORIENTATION.md`, then the trial's `~/Developer/manifest-sandbox-trial/build/OUTSIDE-THE-PLACE.md`: it lists what broke when this was tried by hand, and `closed-place.ts` beside it is a working `Place` over closed containers.
- Tell the session that has `manifest-app-tester`: this changes files its tests froze.

## Global Constraints

- **A builder never holds the conversation's token.** Only the round does. `Rooms` is bound to one run before the desk lends it.
- **The model key** goes to `openAgentRoom` and nowhere else: no log, trace row, `keepPlace` or error.
- **Nobody is shown a room, a container or pi.** The one new sentence is Rich's: *"We're building a few other apps just now. Yours is in line, and will start by itself."*
- **We never change builder by ourselves.** With no room to be had, the work waits.
- Everything out of a room is a stranger's. `stranger.ts` and the desk's checks stay as they are.
- No source file over about 400 lines, no test file over about 800 (`build/size.test.ts` holds it).
- No real model is asked in this step. Step 4 has 15 USD.
- `ours` behaves as today, and its tests do not change.

## Review Focus

1. **A person waits in line, and presses Stop, or closes the page:** the asking ends, and nothing of theirs is left in the line.
2. **The room stops under pi** (45 minutes, a restart of the platform, memory): the leg ends as a wait or Carry on, never as a fault of the app, and pi goes on in the same conversation.
3. **A save's answer is lost and our server restarts:** the room was marked `inDoubt`, and Carry on finds the work.
4. **The session is replaced** (cap, time, withdrawn models) **between two legs:** the room is opened with the new key, and never used with the old.
5. **A conversation from before this has a token without `agent:room`:** it is given a new one when that person opens it, and is told nothing else.

## Decisions this plan makes

| | Choice | Why |
|---|---|---|
| The room's `work` | the run's id | it is what `Place` knows a run by, and it is stored |
| The socket | `ws`, not Node's own `WebSocket` | it can be paused, so a slow reader holds pi back, and it shows the status of a refused upgrade |
| Asking again while in line | every 5 seconds, each with a new Idempotency-Key | a place is lost after 30 seconds, and the same key would be answered the same thing for ever |
| Our own `places(2)` | not used for rooms | the platform keeps the line. Two lines would hold each other up |
| Clearing old places | `rest` and `down` when the round has a token; else nothing | after a restart we have none, and the platform's 45 minutes and 7 days do it |
| The Docker place | stays, by a setting, until pi has built through rooms for a week | the tester uses parts of it |

## Files

All in `manifest-app/packages/server/src` unless it says otherwise.

| File | Holds |
|---|---|
| `platform/rooms.ts` | the platform's operations with a token: open, get, set, put, rest, remove, and the two sockets |
| `builders/rooms.ts` | `Rooms`, the interface a builder is lent |
| `builders/builder.ts` | `Desk.rooms(): Rooms` |
| `build/desk.ts` | makes it, bound to the run, its project and its token |
| `builders/pi/room-place.ts` | `roomPlace`: a `Place` over `Rooms` |
| `builders/pi/room-files.ts` | where each path goes: `workspace`, `job`, `home` |
| `builders/pi/kit/room.env.mjs` | reads `/job/room.json`: the door's, mirror's and database's addresses |
| `builders/index.ts`, `builders/choice.ts` | which place, and that pi may be everybody's with rooms alone |
| `packages/web/src/screens/making/token.ts` | `agent:room` among what a conversation's token holds |

---

### Task 1: The platform's rooms, by token

**Produces:**

```ts
export interface PlatformRooms {
  open(token: string, projectId: string, ask: {
    work: string; image: string; sessionId: string; key: string; agentModel: string; level: Level | null
  }): Promise<{ state: 'new' | 'as-it-was'; roomId: string } | { state: 'waiting'; place: number }>
  runs(token: string, roomId: string): Promise<boolean>
  set(token: string, roomId: string, to: { level?: Level | null; inDoubt?: boolean }): Promise<void>
  put(token: string, roomId: string, where: 'workspace' | 'job' | 'home', files: { path: string; bytes: Buffer }[]): Promise<void>
  run(token: string, roomId: string, command: string[]): Pipe      // rpc.ts's Pipe
  door(token: string, roomId: string, after: number, on: (n: number, line: unknown) => void): () => void
  rest(token: string, roomId: string): Promise<void>
  remove(token: string, roomId: string): Promise<void>
}
export function platformRooms(origin: string): PlatformRooms
```

- [ ] **Tests against the mock** (`createMockServer({ roomProgram })`), each failing first: a room opened, waited for and opened again; files of over 16 MB sent in several requests, one file never cut; a program's lines, its exit code, and `closed` that never rejects; `end()` closes its input and, 2 seconds later, its socket; lines that nobody reads pause the socket; the door heard again from the last `n` after its socket broke; `ROOM_*` codes come out as `PlatformRefusal` by their code.
- [ ] The code. `put` splits by size. `door` connects again after 1, 2, 5 and then every 10 seconds until it is stopped.
- [ ] A test that searches every thrown error, and everything logged, for the key.
- [ ] **Commit**: `feat(server): the platform's rooms, with a conversation's token`

### Task 2: What a builder is lent

**Produces:** in `builders/rooms.ts`, `Rooms` = `PlatformRooms` without `token`, `projectId`, `roomId`, `sessionId` and `key`: the desk fills them in, and takes the key of now at each `open`. `Desk.rooms(): Rooms`, which throws after Stop as `desk.model` does.

- [ ] Tests on the desk: `open` uses this run's id as `work` and the live session; after a new session, the new one's key; after Stop and after `close` nothing is opened, and `rest` and `remove` still work; `keepPlace` holds the room's id and no key.
- [ ] The code. The room's id is remembered beside the run, so that a leg after a restart finds it.
- [ ] **Commit**: `feat(server): the desk lends a builder its room`

### Task 3: pi's image, told where things are

Each is one of the seven changes that the trial needed, made so that no address is fixed. The Docker place writes the same file with today's addresses, so both use one image.

- [ ] `/job/room.json`: `{ "agentModels": "http://door:4100/v1", "appModels": "http://door:4101/v1", "mirror": "http://door:4102/", "database": "mongodb://mongo:27017", "models": ["…"] | null }`. `room.env.mjs` reads it, and falls back to today's when it is not there.
- [ ] `fresh.mjs` writes `agentModels` into pi's `models.json`; `app.mjs` takes `appModels`, `database` and `models`, which win over `dev.env` and `manifest.yaml`; `mirror.mjs` and `merge.mjs` take `mirror`; `signed-in.mjs` takes `database`.
- [ ] **npm is pointed at the door, and lockfiles hold npm's own addresses**: with `NPM_CONFIG_REGISTRY=http://door:4102/`, the mirror hands out `https://registry.npmjs.org/…` and npm 11 fetches them through the door by itself (step 1, 29 of 29). So `mirror.mjs` has nothing to rewrite in a room, and `merge.mjs` compares a lockfile as it is. The platform sets no variable in a room: the image, or whoever starts pi there, does. Measure `npm ci` and `npm install qrcode@1.5.4` in a real room.
- [ ] Conversations live in `/sessions`, a volume. `paths.ts` has it, `where.ts`'s `SESSION` takes both, and `fresh.mjs` sets old things aside inside `/sessions`: a rename from the home folder fails there (`EXDEV`).
- [ ] The Dockerfile: `/sessions`, `tar`, the user 1001, no `VOLUME`, a command that makes pi's folder fresh and then stays up. The root is read-only and the home is memory: the kit's tests run in `docker run --read-only --tmpfs /home/agent --tmpfs /tmp`.
- [ ] `scripts/pi-image.sh` prints the line for `MANIFEST_ROOM_IMAGES`: `agent=sha256:…`.
- [ ] **Commit**: `feat(pi): its image is told where its door is`

### Task 4: `roomPlace`

**Consumes:** `Rooms`, `Place`. **Produces:** `roomPlace({ look, now }): (rooms: Rooms) => Place`. `up` gains two arguments, `level` and `waiting(place: number): void`.

| `Place` | Over a room |
|---|---|
| `up` | `open`, again every 5 seconds while it waits, `stopped()` looked at every 250 ms; then `/job/room.json`. Answers `new`, `as-it-was` or `stopped` |
| `run` | `Rooms.run`. For `pi`, `ended.mjs` first, as `programs.ts` does today |
| `put` | by folder, in as few requests as may be |
| `heard` | the door's lines through `heardFrom`: those of the agent's model |
| `there` | `runs`; false throws the same `MODEL_UNREACHABLE` as today |
| `rest`, `down` | the same names |
| `sweep` | answers `{ gone: [], left: [] }`: the platform does it |

- [ ] **`place-kit.test.ts` and `place-turns.test.ts` become a contract** that runs over the Docker place and over `roomPlace` on the mock. Then the tests of Review Focus 1, 2 and 4.
- [ ] A room that stopped under a program: `closed` answers null, and `there` says why.
- [ ] After `new`, the workspace is empty whatever we remember, so `where.is.session` is forgotten: the trial's `pi-crash.test.ts` has the shape.
- [ ] The level: read from `manifest.yaml` in the room after each `go`, and once pi has written it; `set({ level })` when it changed. A file that does not parse, or a level we do not know, is `null`.
- [ ] `set({ inDoubt: true })` before each save is sent, and `false` once its answer is known. If the first cannot be said, the save waits: it is what keeps the only copy.
- [ ] **Commit**: `feat(pi): a place in one of the platform's rooms`

### Task 5: The person who waits

- [ ] The round has a state for it beside today's wait for a model: `held` with `why: 'line'`. The page shows Rich's sentence and none of `MODEL_UNREACHABLE`'s. `packages/web/src/words.ts` holds it, and the words test passes.
- [ ] The clock of the model session does not run out in line: the session is started once there is a room. **It cannot be: `openAgentRoom` needs a live session.** So one with under 15 minutes left is ended and another started before asking again, as `SESSION_LEFT_MS` does today. Nothing is spent in line.
- [ ] Stop, a closed page and a restart in line: each has a test. After a restart the page says that we paused, and Carry on takes a new place.
- [ ] How long each waited is a trace row, so that Rich can see it.
- [ ] **Commit**: `feat: somebody who waits for a room is told so`

### Task 6: The token, the setting, the money

- [ ] `agent:room` in `CAPABILITIES`. A conversation whose token lacks it (the platform answers `FORBIDDEN` on `openAgentRoom`, or `listTokens` says so) is given a new one by `handOverToken` when its person next opens it. The privacy answers' token does not get it.
- [ ] `MANIFEST_APP_PI_PLACE`: `rooms` or `docker`. `MANIFEST_APP_BUILDER=pi` starts with `rooms` alone; with `docker` our server still refuses. **The default builder stays `ours`:** changing it is step 5, and Rich's.
- [ ] pi's `limits.capUsd` is 10, and the tests that say 5 follow.
- [ ] **Commit**: `feat: pi for everybody is allowed, with rooms alone`

### Task 7: On a real room, with a pretend model

- [ ] Ask Rich before starting 7100 with `MANIFEST_ROOM_WALL=container` and `MANIFEST_ROOM_IMAGES`. **The first real room puts `manifest-litellm` and `manifest-verdaccio` on a new network, `manifest-doors`:** tell him before. A server of the tests' own, as `api/rooms.live.docker.test.ts` has, needs neither, and comes first.
- [ ] `pi.docker.test.ts`, `workspace.docker.test.ts` and `sleep.docker.test.ts` over `roomPlace`, with pi's real image and the pretend model: a whole piece of work; pi killed and gone on; the room stopped and gone on; Chromium starts and `run-app` answers; `npm ci` through the door.
- [ ] Measure and write down: how long a room takes to open with pi's image; the memory of a piece of work; how long `docs/` of a real app takes to go in and out.
- [ ] **Commit**: `test(pi): in a real room`

### Task 8: A fresh reviewer, on the whole

- [ ] As in steps 1 and 2. Give them the design, this plan and the diff, and not what we think of it. Mend what they find, each with a test.

## Not in this step

Real models, two people building at once, and an app as large as *Answer in class* (step 4). pi as the default (step 5). Removing the Docker place. The tester's rooms. A Kubernetes driver.
