# Handover: finish step 2 of the agent rooms

*Written 2026-12-29 by session `manifest-pi-work`, for an agent that knows nothing of it.*

## The job

Rich's goal, in his words: *"get everything built such that the pi harness is the one faculty members use when making apps."* pi is a coding agent. It must work in a **room**: a closed set of containers with one way out, which this platform makes and guards. Step 1 (the rooms) is done. **Your job is the rest of step 2: the API for rooms.** Steps 3 to 5 are not yours.

**Read, in this order:** the design, [`../specs/2026-12-29-agent-rooms-design.md`](../specs/2026-12-29-agent-rooms-design.md) (approved by Rich); the plan of step 2, [`2026-12-29-agent-rooms-2-the-api.md`](./2026-12-29-agent-rooms-2-the-api.md), which is yours to carry out; and *What executing this plan found* in [step 1's](./2026-12-29-agent-rooms-1-the-room.md). Then [`../ORIENTATION.md`](../ORIENTATION.md) §6, for how this repository works.

## Where it stands

Worktree `~/Developer/manifest-rooms`, branch `agent-rooms`, 11 commits ahead of `main` with this one, nothing pushed or merged.

| Done | Where |
|---|---|
| The door: the one way out, which alone holds the model key | `packages/door` |
| Rooms in Docker, two-way talk, the walls | `packages/control-plane/src/runtime/rooms` |
| The keeper: who has a room, who waits, when each stops and goes | `src/rooms/keeper.ts`, `line.ts` |
| The rows, on Postgres and in memory | `src/rooms/store.ts`, migration `0058` |
| Which models a door allows; whose session and key it is | `src/rooms/orders.ts` |
| What ends a room, read from the database at each look | `src/rooms/ends.ts` |
| The settings, and the caps of 10 and 50 USD | `src/config.ts` |

**Tests:** rooms and walls 39 of 39, under an ordinary container and gVisor. The unit tier 3667 passed at 23:41, **before the last commit** (settings and ends), after which only the tests it touches were run. **The platform's own Docker tier has not been run on this branch.**

## What is left

1. **The rest of Task 4:** the keeper made at boot, `boot()` before the first request, `look()` every 30 seconds, `tidy()` every hour, neither ever twice at once. With no wall chosen there is no driver, and every operation says so by a code of its own. `make seed` builds `manifest-door:local`; `doctor` says when no wall is chosen or `runsc` is missing.
2. **Task 5, the API.** `api/routes/agents.ts` is the nearest pattern. The new capability goes where `agent:session` is: `projects/authz.ts` twice, `api/authz-contract.ts`, and the console's `screens/tokens.tsx`. Contract 1.11.0.
3. **Task 6, the two WebSockets.** Follow `api/routes/events.ts` whole: authorized in `preValidation`, before the upgrade; read again after; registered with `deps.streams`, so that a revoke closes them.
4. **Task 7, the mock.** Then **Task 8, a fresh reviewer**, on the whole of step 2.

## Traps, each known and not yet handled

- **NOTHING CALLS `keeper.touch` YET**, so a room at work is stopped after 45 minutes. It must be called for every line in or out of a program, **and for every line of the door, whether or not anybody watches it**: pi thinking is a call at the door, and one answer can take minutes. Listen to `driver.door(id, …)` from the moment a room opens.
- **The keeper's `ended` callback is not connected.** The design wants an event for each opening, stop and removal. A new event type needs the CHECK on `audit.events` changed, by a migration.
- **`setAgentRoom` must work the models out again** with `appModelsFor`, from the session's own list and the project's level now, then call `driver.order`. The caller says a level, never a list of models.
- **The key:** in no row, log, event or error. The record that makes a retry safe keeps a keyed fingerprint of the body and no body (`api/idempotency.ts`); keep the key out of the answer too, and test for it.
- **Files** come as base64 in JSON, and the default body limit is small: `source.ts` sets 8 MB of its own.
- **A slow reader** of a program's lines must hold the program back: stop reading `talk.lines` while the socket is full. Reading them all into memory undoes step 1's worst finding.
- **`Talk.drop()` ends a program that does not resist.** Only `rest` is sure to.
- **The first real room changes the platform:** it puts `manifest-litellm` and `manifest-verdaccio` on a new network, `manifest-doors`. Tell Rich before. The tests use pretend ones.
- **An image for a room** has `/workspace`, `/sessions`, `/job` and `/home/agent`, a user 1001, `sh` and `tar`, and a command that stays up (`runtime/rooms/docker/testing.ts`).
- `getAgentBudget`'s example and the mock's fixture still say 10 USD a month: it is 50.
- When the counts move, `scripts/ci-acceptance.sh`'s `EXPECT_TESTS` and `EXPECT_FILES` move with them.

## How to run things

- **NEVER run a test from `~/Developer/manifest`.** It empties the database behind the running platform, 7100, which has Rich's apps. This worktree has no `.env`, on purpose: never make one or copy one in.
- **A database:** `eval "$(bash scripts/rooms-test-db.sh)"`, in each shell. `pnpm contract:write` empties its database too, so run it with this one.
- **Node and pnpm:** `pnpm` is not on the PATH. `COREPACK_ENABLE_NETWORK=0 corepack pnpm …`, or the programs in `node_modules/.bin`.
- **A few tests, in seconds:** `npx vitest run --project unit src/rooms`. **The unit tier, about 20 minutes:** `PATH="$PWD/node_modules/.bin:$PATH" bash scripts/test-gently.sh vitest run --project unit`. The packages: `--project packages --project admin-ui`.
- **The room tests on this Mac, about 2 minutes:** `MANIFEST_TEST_DOCKER=1 npx vitest run --project docker src/runtime/rooms`. **Under both walls, about 5:** `bash scripts/rooms-gvisor.sh`, which makes a VM of 7 GB and removes it.
- **Two Vitest runs at once spoil each other**, unless each has a `TMPDIR` of its own and only one has the database.
- Other sessions share this Mac, and some time their tests. Before anything heavy, look at `ListAgents` and `sysctl -n vm.loadavg`, and tell whoever is at work.

## Rules, and what Rich has said

- **Decided:** the design; its edits to the approved spec, which are made, **and no others: ask before touching that file**; 10 USD a piece of work and 50 a month; rooms kept 7 days, and 30 when a save is in doubt; assume that UBC's Kubernetes can run gVisor; the gateway key renews by itself. The words a person reads while they wait: *"We're building a few other apps just now. Yours is in line, and will start by itself."*
- **Ask him first:** before restarting or stopping 7100 or 7105; before the platform's Docker tier, which needs 7100 stopped (**find out before that how his apps' data is kept safe**); before any merge or push; before spending on real models. Step 4 has 15 USD, and step 2 needs none.
- **Commit by name**, never `git add -A`, on `agent-rooms`, one commit a task, with the attribution line of the others. The repository's own rule is to commit on `main`: this branch is the exception, because the work is large and `main` is what 7100 is built from.
- **No source file over 400 lines, no test file over 800.** pi is named nowhere in the platform's code. Never read `~/.zshrc`, or print a `.env`.
- **Test first, and watch it fail.** Three of this work's worst faults were found by a test that failed only now and then, and one test had passed while it tested nothing. Do not run it again until it is green: find out why.
- **Write to Rich in plain words**, the outcome first, with what was not tested said as plainly as what was.

## Done when

The API answers on a server of the tests' own with real rooms: opened, a program talked to over the socket, files put in, a second person waiting and then let in, a revoke that closes the socket and stops the room. The mock answers the same contract. The unit tier, the packages and the room tests pass. The reviewer's findings are mended. The plan says what was found, and Rich has been told, with what is still untested. Then write the plan of step 3, and stop.
