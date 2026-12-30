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

## What executing this plan found

- **The whole unit tier on this branch (2026-12-29, 23:41): 3667 passed, 207 files**, on a throwaway Postgres; the packages and the console pass too, once `packages/contract` is built, which a new worktree needs. It was run before Task 4: run it again before a merge. **Not run: the platform's Docker tier**, which wants 7100 stopped, and Rich's word.
- **To move with the contract (Task 5, 7):** `getAgentBudget`'s example and the mock's fixture still say 10 USD a month.
