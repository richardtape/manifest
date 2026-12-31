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

## Amendments, 2026-12-30: read these before any task. Where they differ from the text below, they win

`integrating-pi` read this plan against the code of `manifest-app` at `0418c66`, and the session that built step 2 checked the claims that change the design. **The merge that *Before Task 1* asks for is done** (`9f7bf17a`), and all 7,191 tests of `manifest-app` pass on contract 1.11.0. Paths are under `packages/server/src`.

**The design:**

- **A1. A `Place` is made for a desk, not for a server.** Today `builders/index.ts:15` makes one, and `Builder.places` (`builders/pi/index.ts:57`) rests and clears with no desk. So `pi` takes *a way to make a `Place` from a desk*; the Docker one ignores the desk. `places.rest` and `places.down` take an optional `Rooms`, which `placeOver(live)` (`build/places.ts`) makes from `live.token`. Without one (`setAside`, the hourly sweep) a room is left to the platform's 7 days.
- **A2. We store no room id.** `where.ts` rewrites `keepPlace`'s whole string and drops what it does not know. A room is found by its `work`, the run's id: `PlatformRooms` gains `find(token, projectId, work): Promise<string | null>` over `listAgentRooms`. Task 2's *"the room's id is remembered beside the run"* and its test of `keepPlace` go.
- **A3. `Place` gains `doubt(run, inDoubt): Promise<void>` and `level(run, level | null): Promise<void>`.** The Docker place does nothing at either. `builders/pi/saving.ts` calls `doubt` around `desk.save`: true before it, false once `landed`, `moved` or `refused` is known, unless an earlier save is still unheard of.
- **A4. Waiting in line ends the leg, and the round asks again**, as it does for a model that is away (`build/round/ending.ts`, `away`). So `up` asks once and does not loop, and its fourth answer is `{ waiting: place }`; the argument `waiting(place)` goes. The round has a wait of its own, `needs: { kind: 'line', place }`: a try every 5 seconds (a place is lost after 30), no `AWAY_MS` limit, `live.trying` true, so that `start()` renews a session about to end. It is not `unreachable`, and makes no problem reference.
- **A5. A refusal of a room is mapped, or `ending.ts` stops the work for it:**

| Code | What the round does |
|---|---|
| `ROOMS_NOT_OFFERED`, `ROOM_ENGINE`, `ROOM_IMAGE_MISSING`, `ROOM_WALL_TOO_WEAK` | waits and tries again, as for a model that is away. The words are Rich's (below) |
| `ROOM_NOT_RUNNING` | the room stopped under us: the leg ends as a wait, and the next `up` opens it |
| `ROOM_SESSION_INVALID`, `ROOM_KEY_MISMATCH` | another session once, then `refused` |
| `FORBIDDEN` on `openAgentRoom` | `needs: { kind: 'token' }`, for the token without `agent:room` |
| `ROOM_TOO_LARGE` | `refused`, and the work is kept. **To trace in Task 4:** can we learn that its last save landed without opening the room? If so, say `inDoubt: false` and begin anew |
| the others | `refused`: each is a mistake of ours |

- **A6. A new token needs a new session.** A room takes only a session that the same token started (`rooms/orders.ts`), and `carryOn` (`build/round/index.ts`) swaps `live.token` and leaves `live.session`. When the token changed, the old session is ended and another started for what is left of its cap. **Checked in the platform's code:** the new token may read what the old session spent (`listAgentSessions`), and may not end it (`FORBIDDEN`: a token ends only what it started). So the old session is ended with the old token, before `carryOn` swaps it. A failure there holds nothing up: the session has its own end.

**By task:**

- **Task 1:** `ws` 8.22.0 and `@types/ws` become dependencies of `packages/server` (`@types/ws` is not in the pnpm store, so adding it needs the network; decided here: the *Decisions* table needs `ws` for its pause and for the status of a refused upgrade).
- **Task 2:** `build/desk.ts` has 396 lines of its 400, so the binding is a file of its own, `build/desk-rooms.ts`.
- **Task 3, npm:** `NPM_CONFIG_REGISTRY` is an `ENV` of `kit/Dockerfile:53`, which an `.npmrc` cannot override. It leaves the `ENV` and is set for each program from `room.json`. `kit.test.ts:95` and `history.mjs:38` follow.
- **Task 3, `/sessions`:** `fresh.mjs` already copies on `EXDEV`, so the rename does not fail. The reason for the change is another: the home is memory, and what is set aside there is lost when the room stops. No old containers of pi's are on this machine (looked, 2026-12-30), so none needs carrying over; one without `/sessions` is made anew.
- **Task 3 ends with a marker**, `/tmp/.fresh`, written by the image's own command once `fresh.mjs` has ended, as in the trial (`room/pi/start-room`). Not in `/job`: the agent cannot write there, and it outlives a stop, so an old marker would lie. `/tmp` is memory, and empty at each start.
- **Task 4, `up`:** the platform waits for the database and the door, and not for `fresh.mjs`, so `roomPlace` waits for the marker before anything is put in. Opening a room that already runs replaces its door alone, so `roomPlace` itself ends the old programs and runs `fresh.mjs`, and there waits for that program's own end and not for the marker, which is from before.
- **Task 4, `heard`:** the door's line is not the proxy's. It has `port`, `status`, `cost` (a string), `fallbacks` (a string) and a nested `heard`; only `port: 'agent'` counts. The trial's `heardIn` (`door-log.ts:30`) has the mapping. Test it on lines that a real door printed.
- **Task 4, `run`:** `runInRoom` takes no environment, so the command sets `MFA_PI_PROGRAM` itself, for `ended.mjs`.
- **Task 4, `put`:** `home` is `/home/agent`, so pi's files are under `.pi/agent/`.
- **The branch `tester`** froze `docker.ts`, `programs.ts`, `containers.ts`, `kit/files.mjs`, `kit/Dockerfile` and four proxy files, and imports `paths`, `heard`, `kit-hash`, `lines`, `rpc` and `in-time`. Nothing was reviewed by it yet, so nothing is undone: list what changed when Task 3 closes.

**Order.** Tasks 1 and 3 side by side, each in a worktree of its own: they share no file. Then 2, 4, 5 and 6 in turn, and 7 at Rich's yes.

**Rich's:**

1. **The words when rooms cannot be had at all** (switched off, or Docker away): **APPROVED by Rich, 2026-12-30**, for Task 5: *"We can't start work on your app just now. We'll keep trying, so there's nothing you need to do."*
2. **Before step 5:** pi asks `default-chat-large` alone, so an app that may use only the on-campus model would wait. Should those apps stay with today's builder?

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

## What executing this plan found (2026-12-30)

**Done, all eight tasks, and most of step 4 with them.** Tasks 1 to 6 and 8 by `integrating-pi`, on `manifest-app`'s branch `pi-rooms-api` (code at `b57a981`, documents to `78f03b8`), **not merged and not pushed**: 7,634 tests, and its own reports. Task 7 by both, on 7100 with real GitHub, as Test Instructor and Test Colleague, with Rich's yes, a real model, and a limit of 25 USD.

| Tried on the running platform | Found |
|---|---|
| pi builds an app from its description | 8 min 7 s from the Yes to the draft, one save, no failed try. Used in a browser by two students and the instructor |
| A wait in line | 38 min 32 s, with Rich's sentence. It had its room 3.4 s after the other stopped, with no press |
| 7100 restarted under pi (down 8 s) | the same room, session and conversation, nothing lost, after **one press of Carry on** |
| A room left idle | stopped by itself after 45 minutes |
| A change, with a Stop and a Carry on | 5 min 46 s. All ended 0.5 s after Stop; it went on with its five unsaved files |
| Two people at once | 4 min 31 s side by side; 842 and 738 MB for the two agents, Docker at 5.6 GB |
| A room | made in 1.3 s, woken in 1.6 s |
| **What it cost, by the gateway's own log** | **3.43 USD** for three apps' work, planning and questions included |

**Mended in the platform on the way:** a client that reset its connection during an upgrade ended the whole control plane (`7915f725`); the edge refused files for a room from 10 MB (`baa31798`); the mock's base64 and its body limit (`d686b2d9`, `6b0e97c5`).

**Not tried:** pi in a room under gVisor (its image and our `ended.mjs --all`; the rooms themselves passed there); a third person in line with real work; an app as large as *Answer in class*; a line of pi's over 16 MB.

**Open:** `endAgentSession` records what a session spent before its last calls have landed, so a short one reads 0 for ever and a piece gone on with may get slightly more than its cap (FE-66). The month's budget is the gateway's own and is right.

**For Rich:** merge `pi-rooms-api`; whether work goes on by itself after the platform was away; whether Carry on after a Stop has what is left of the 10 USD or a new 10, as now; the words for `agent:room` on the Agents page; what becomes of an app that may use only the on-campus model, before pi is everybody's.

**The trial app is kept for Rich:** `https://rooms-trial-1230.sandbox.manifest.internal` (`instructor`, `student` or `colleague`).

## After it, the same evening

- **Merged and pushed**, both repositories, at Rich's word; and **pi is the default** (`manifest-app` `105ce42`).
- **The starter held every app to `ubc-web-components`** (`AGENTS.md`: *"never a CSS framework, or a set of elements, of the app's own"*), and pi was told to choose the plainest thing. Both are gone (`c83d0913` here, `81a3ed8` there): the components are parts to take where they fit. The same demanding brief was built before and after it: of its 21 wishes for the look, 11 were met before and 12 after; a judge who did not know which was which gave 3 and 5 for boldness. **The brief itself made the most difference.** One run of each.
- **pi builds with UBC's own models too** (Rich: *"Pi shouldn't be limited to cloud models"*): `default-chat-large`, then `ubc-qwen-27b`, then the platform's own. UBC's Qwen refuses the effort *high* (it knows low, medium and xhigh), so pi's kit asks it for *xhigh*. **Tried with the real one:** *Where we stand*, a daily statement on which a class places itself, built at the first try in 29 minutes for 0.68 USD (109 calls), and used by an instructor and two students. Its look is its own and good; its one real fault is that the instructor has no way to today's reasons before the day is over.
- **The platform offers the large model to every project that is being built, whatever its level**, unless `MANIFEST_AGENT_BUILDER_MODELS=on-premise`. For an instance whose sensitive apps must be built at UBC, that is the setting.
- The seven trial apps of 22 to 24 December are deleted (copies in Rich's `~/manifest-backups`), so no project on 7100 keeps its code in driver 1.
