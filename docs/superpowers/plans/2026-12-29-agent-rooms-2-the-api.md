# Agent Rooms, Step 2: the Keeper and the API. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A client with a token for a project can open a closed room for a piece of work, talk to what runs in it, and leave it; the platform decides who has one, who waits, and when each goes.

**Architecture:** `src/rooms/` holds the keeper, which alone calls the `RoomDriver` of step 1 and keeps a row for each room. `api/routes/rooms.ts` and `room-streams.ts` are its callers. The mock answers the same contract with pretend rooms.

**Tech Stack:** TypeScript, Fastify, `@fastify/websocket`, Drizzle, zod, Vitest.

**Spec:** [`2026-12-29-agent-rooms-design.md`](../specs/2026-12-29-agent-rooms-design.md), *Its life*, *The API*, *The wall for real instructors*. **Needs** [step 1](./2026-12-29-agent-rooms-1-the-room.md).

## Global Constraints

- Everything of step 1's, the worktree with no `.env` among it. A test that needs a database gets a throwaway Postgres of our own.
- Idle 45 minutes; kept 7 days, 30 when a save is in doubt; a place in the line is lost after 30 seconds without asking; a look every 30 seconds; 4 GB a room; none opened with under 20 GB free.
- `MANIFEST_ROOMS_AT_ONCE`, 2 on a laptop, and one for each person. `MANIFEST_ROOM_WALL` has no default: without it no room opens. `MANIFEST_ROOM_IMAGES` is `name=digest,…`.
- The key is in no row, event, log, idempotency record or error.
- `agent:room` is mintable, for one project, and never privileged. Its default sets are `agent:session`'s.
- `MANIFEST_AGENT_SESSION_CAP_USD` defaults to 10, `MANIFEST_AGENT_MONTHLY_USD` to 50.
- pi is named nowhere.

## Review Focus

1. **Somebody waits, then closes their laptop:** their place goes to the next within 30 seconds.
2. **A room is opened as the look decides to stop it for being idle:** it stays open.
3. **A token is revoked while its program runs:** the socket closes, the room stops, the door has no key.
4. **The control plane restarts with rooms running:** each is stopped, found by its row, and wakes at the next opening.
5. **A session of another project, or a key that is not that session's:** refused before anything is made.

## Files

| File | Holds |
|---|---|
| `src/rooms/keeper.ts` | who has a room, who waits, when each stops and goes |
| `src/rooms/line.ts` | the line |
| `src/rooms/store.ts` | the rows, and one in memory for tests |
| `src/rooms/orders.ts` | which models a door allows: the stricter level, and the session's own list |
| `src/db/schema.ts`, `drizzle/0058_*` | `agent_rooms` |
| `src/api/routes/rooms.ts`, `room-streams.ts`, `representations/rooms.ts` | the API |
| `packages/mock/src/rooms.ts` | the mock's |

---

### Task 1: The line and the keeper

**Produces:** `createKeeper({ driver, store, limits, now, log })` with `open(ask)`, `touch(id)`, `doubt(id, yes)`, `rest(id, why)`, `remove(id, why)`, `endWhere(match, why)`, `look()`, `tidy()`, `boot()`; `open` answers `{ state: 'new' | 'as-it-was' } | { state: 'waiting', place: number }`.

- [x] Failing tests, one for each line of *Its life* and Review Focus 1, 2 and 4; then the code. **Commit** — `feat(rooms): who has a room, who waits, and when each goes`

### Task 2: The rows

- [x] `agent_rooms`: `id`, `project_id`, `user_id`, `work` (the caller's own name for it), `image`, `state`, `session_id`, `heavy`, `in_doubt`, `last_used_at`, `created_at`; unique on `(project_id, user_id, work)`. The store's tests run on both the memory one and Postgres. **Commit** — `feat(rooms): a row for each room`

### Task 3: What a door is told

- [x] `appModelsFor(snapshot, level, session)`: the stricter of the caller's level and the project's; with no level written yet, on-campus models alone; never a model the session's key does not hold; embeddings among them. The key is checked at the gateway to be the session's, by its alias, and the agent's model to be one it holds. **Commit** — `feat(rooms): which models a room may ask`

### Task 4: The settings, and what ends a room

- [x] The three settings, and the two caps' new defaults. **What ends a room is read, not told:** at each look the keeper asks the database for the rooms whose project, membership or session is no more (`ends.ts`), so an end that was cut short leaves none behind. **Commit** — `feat(rooms): settings, and every end of a room`
- [x] The keeper made at boot, with its look every 30 seconds and its tidying every hour (`src/rooms/service.ts`); `make seed` builds the door; `doctor` says when no wall is chosen, or when the one asked for is not there. **Commit** — `feat(rooms): rooms from boot, looked after and recorded`

### Task 5: The API

- [x] `agent:room`; `openAgentRoom`, `getAgentRoom`, `listAgentRooms`, `setAgentRoom`, `putRoomFiles`, `restAgentRoom`, `removeAgentRoom`, each in the authorization contract for all its actors. Contract 1.11.0. **Commit** — with Task 6, whose routes its server registers

### Task 6: The two streams

- [x] `runInRoom` and `watchRoomDoor`, authorized before they upgrade, as the event stream is; closed when their credential goes; a slow reader holds the program back. **Commit** — `feat(api): agent rooms, and talk with a program in one`

### Task 7: The mock

- [x] Pretend rooms, and a pretend program that a script chooses, so that step 3 needs no Docker. **Commit** — `feat(mock): agent rooms`

### Task 8: A review of the whole, as step 1's

- [x] A fresh reader, on the whole of it (2026-12-30). 2 Critical, 10 Important, 6 Minor, all mended. **Commit** — `fix(rooms): what a fresh reader found, …`

## What executing this plan found

- **Every tier on this branch (2026-12-30).** Unit, packages and console: 5,001 of 5,001. The platform's own Docker tier, with Rich's word: 396 of 400; one skips itself, and `projects/admin-grant` (3) cannot run on a throwaway project database, since its script names the real one. The rooms under both walls, in a VM (`scripts/rooms-gvisor.sh`): 40 of 40 in an ordinary container, 40 of 40 under gVisor.
- **Tasks 4 to 7 (2026-12-30).** With real rooms, on a server of the tests' own (`api/rooms.live.docker.test.ts`): opened, files in and out, a program talked to over the socket, a call at the door heard, a second person waiting and let in, a revoke that closes both sockets and stops the room, and the same room taken up by another token with its files.
- **F1, a room opened again as it stopped** woke outside the count, so that one more than allowed could run; and one opened as it was removed ran with no row. Each now asks for its place again.
- **F2, a room that died by itself** (out of memory) held its place for up to 45 minutes. The look now asks Docker, and `getAgentRoom` does too.
- **F3, the key in LiteLLM's log:** asked, and not there. 1.102.0 prints `/key/info?REDACTED`. `TRAPS.md` names the second place that now leans on it.
- **Choices the design left open.** A room is its person's: a colleague sees that it is there, and may end it in their own session, as with an agent session. Program output comes as `lines`, several at once. `exit` brings the last 64 KB of standard error. `openAgentRoom` in the line wants a new Idempotency-Key at each asking.
- **Task 8, what the reader found**, each mended with a test that was seen to fail but where it says otherwise:
  - **C1: a program that prints short lines froze the control plane**, for 59 s with 8 MB of empty ones. Lines are put together, and the event loop has its turn between (`routes/together.ts`).
  - **C2: rooms were known by a label that did not say whose they are**, so the live test, or a second platform on the same Docker, would have removed every real room with its files. Each is now labelled with its owner, by the database that has its row.
  - **I1, I2:** a room could run with a key behind a row that said `stopped`, or after a restart that could not stop it. The row is written first; one that will not stop keeps its place, and is asked again at each look.
  - **I3:** a Docker that never answers ended all looking, and could have kept the platform from starting. Its calls now fail after 3 minutes (*no test of that number*), and the start waits 30 seconds.
  - **I4:** with Docker away most operations answered `500`. All now answer `503 ROOM_ENGINE`.
  - **I5, for Rich to know: a room that is too large and whose last save is in doubt is kept, and refused as `ROOM_TOO_LARGE`.** The design said both that such a room is removed and that it may be the only copy.
  - **I6:** a nearly full disk emptied the database of every room. Now of those alone that hold too much.
  - **I7:** a token could open a room with a session it had not started, and its revoke would then not stop the room. Refused.
  - **I8 to I10:** a socket that missed its room's end; one that took 30 seconds to close; input counted too low.
  - **Minor:** a new door not heard after a room was made again; a removal before an opening's turn; a stranger told a project's id; the mock's differences; the door's words about itself; a test that could not fail.
- **A control that stayed green:** the first test of C1 passed without the mending, because its reader shared the process. The one that counts is in `together.test.ts`.
- **Found on the way, and not of this work: after the Mac was restarted the platform's edge did not start**, because `manifest-postgres` had been given its fixed address, `10.89.0.10`. Mended by hand (Postgres reconnected, the edge started), and it can happen at any restart: `manifest-postgres` wants a fixed address in `infra/compose.yaml`, or the edge one outside those that Docker gives out. **Fixed 2026-12-30:** both, the edge at `10.89.0.200` and Postgres at `10.89.0.201` (`TRAPS.md`, its last entry).
- **How to run the platform's Docker tier from a worktree, and not touch the platform's data:** a throwaway copy of `manifest_control` *in the same Postgres* (some tests ask the gateway's tables beside it), the real `manifest_idp`, the ignored key folders of `infra/` linked in for as long as it runs, and `pnpm` on the PATH. **Docker had 39 networks and no addresses for more than five others:** the tier runs out half-way, and 51 tests fail with *all predefined address pools have been fully subnetted*. Run it in groups, and take the tests' own networks away between.
- **A summary that hid 69 files:** tests that cannot load are counted as failed files and not as failed tests. Read *Test Files* too.
