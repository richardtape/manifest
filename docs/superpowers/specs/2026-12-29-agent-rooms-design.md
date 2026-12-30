# Agent rooms: where pi builds faculty's apps

**APPROVED by Rich, 2026-12-29** (*"yes to all three, go ahead and start building"*): the design, the spec changes it lists, a room kept up to 30 days when its last save is in doubt, and the words for waiting. Checked against the code by a fresh reader the same day, and changed by what they found. It is Step 3 of `manifest-app`'s `docs/plans/2026-12-23-swappable-builders-design.md`, and Phase 3 of the platform's spec. It rests on the trial of 2026-12-23 and 24, `~/Developer/manifest-sandbox-trial/FINDINGS.md` (called S8 here).

## Why

Rich, 2026-12-29: *"Let's get everything built such that the pi harness is the one faculty members use when making apps."*

pi already builds apps through the product, for two test accounts, in a container with the open internet. S8 showed that pi builds just as well in a container that reaches almost nothing. This design makes that container, a **room**, something the platform offers, and moves pi into it.

**Success:** any instructor describes an app and pi builds it in a closed room. They see the same five steps as today and never learn that there is a room.

## Decided by Rich

| | |
|---|---|
| **R1** | The model key stays beside the room, never in it |
| **R2** | A room is a thing of its own, not the project's `sandbox` environment |
| **R3** | Stopped after 45 minutes idle. Its files, conversation and database are kept 7 days |
| **R4** | An ordinary container for a developer's machine and test accounts. gVisor for real instructors, once measured on the machine that will run it |
| **R5** | No git credential in a room. The platform commits |
| **gVisor** | Assume that UBC's Kubernetes can run it. Rich is asking DevOps |
| **Who knows what** | The platform offers a room and a way to talk to what runs in it, and knows nothing of pi (2026-12-23) |
| **Spending** | 10 USD a piece of work, 50 USD a month for each person (2026-12-29) |
| **Stored answers** | `/v1/responses` stays shut to every key (his binding rule of 2026-10-03) |

## Goals, and what this is not

- **Goals:** rooms on the platform's Docker driver; an API for them; pi in them through the product; pi the default for everybody, with our older builder still there behind a setting.
- **Not this:** running Manifest on Kubernetes. **The platform has only a Docker driver today: no Kubernetes driver exists for apps, builds or anything else.** Rooms are put behind an interface that one can implement, and *What Kubernetes must provide* lists what it needs. That driver is a project of its own, and real instructors on UBC's cluster wait for it.
- **Not this:** how an app looks, or the tester. Both go on separately.
- **It has failed if** pi reaches anything in S8's table; if an instructor sees a room, a container or pi; if a full disk or a busy room harms another person's app; or if a wait for a room looks like a fault in their app.

## Approaches considered

| | What | Trade-off |
|---|---|---|
| **A. The platform owns rooms, and offers them by API** *(chosen)* | Our server asks for a room and talks to pi through the platform | One place makes containers and holds the walls. Works for Kubernetes later. Most work |
| B. `manifest-app` makes closed rooms itself, as the trial did | Its Docker code is given the trial's walls | Soonest. But a server that faculty's browsers reach would hold power over Docker, and later over UBC's cluster. All of it would be redone |
| C. The room is the project's `sandbox` environment | Reuses deploys | Takes down the draft that the instructor is looking at. R2 rules it out |

For talking to pi: **a WebSocket**. The platform already serves its events by one, with the same credentials, so there is a pattern to follow. Sending input by separate requests was considered: easier to describe, but it needs ordering and replay that a socket gives for nothing.

## What a room is

Three containers and a private network, made by the platform:

| Part | What it is | Limits |
|---|---|---|
| **agent** | pi, the app it tries, a browser, a shell | 4 GB, 2 CPUs, 1,024 processes |
| **door** | The only way out. Holds the model key | 512 MB, 64 processes |
| **database** | An empty MongoDB, at an address of its own, for that room alone | 512 MB |

- **Walls, as S8 measured them:** no capabilities, `no-new-privileges`, a read-only root, a user that is not root, no folder of the host. The network is `--internal` with no gateway address (`isolated`), no `--dns`, fixed addresses given by number, and a subnet of its own. The edge is never attached to it.
- **The same shape under both walls.** The database has its own address even in an ordinary container, since gVisor needs it. So there is one layout to test.
- **What outlives a stop:** the workspace, pi's conversations, the database, and `/job`. The rest is emptied.
- **Disk.** Docker Desktop enforces no limit. So the platform looks at each room's volumes every 30 seconds, and stops one that holds over 4 GB. When that room is opened again, its database and installed packages are emptied first, since both can be made again. If it is still over, it is removed and the work begins again from the last save. No room is opened with under 20 GB free **where Docker keeps its volumes**, which on a Mac is inside its own VM. A driver that can enforce a limit does so as well, and `capabilities()` says which. *A room can still write fast between two looks: accepted on a laptop, and Kubernetes enforces it.*
- **The image** is one that an administrator has allowed, by digest (`MANIFEST_ROOM_IMAGES`, a name for each). A caller names it, and can name no other. pi's image is built by `manifest-app` and is only an entry there.

### The door

The trial's door, brought into the platform with its 132 tests, and changed as follows:

- It stands on a network of its own kind, where only LiteLLM and the package mirror are. Not `bridge`, and not `manifest-platform`: from either it could reach the platform's database.
- It asks the mirror as `registry.npmjs.org`, so lockfiles hold npm's own addresses. S8 measured the mirror's answer, and not yet npm's use of it. **This is tried first**; if it fails, the app's present rewriting of addresses stays.
- **Two model ports.** One for pi: the session's building model. One for the app being tried: only what its data level allows, embeddings among them (`/v1/embeddings`), which the trial's door had no way for.
- **The app's data level.** pi writes it in the app's `manifest.yaml`, and on a first build nobody else has it yet. So `manifest-app` reads it there and tells the platform, which takes **the stricter of that and the last saved manifest**. Until one is written, on-campus models alone. pi could name too low a level: what it tries with is made up, so no real data is at stake, and the level is checked again at the save, as today.
- **The caller names pi's model**, and it must be one of the session's. pi knows only the large one. A deployment that builds on campus models alone must choose our older builder: pi's work would wait there.
- It answers for each model call: model, tokens, cost where known, fallback, times, status, and the gateway's one word for a refusal, which tells a spent cap from too many requests. Never a word of what was said, and never the key.

**Accepted:** the app being tried can reach pi's port, since both are one user in one container. It could spend from the same capped session, on made-up data, and no more. Separating them would need a second container and a way to share files, for little gain.

## Its life

| Event | What happens |
|---|---|
| **Open** | Made if new, woken if stopped. The caller gives a live agent session and its key |
| **Idle 45 minutes** | Stopped. Idle means no program's output or input, and no call at the door. pi thinking is a call at the door, so it counts as work |
| **Rested by the caller** | Stopped at once: after each save, Stop, the cap or a failure |
| **7 days after last use** | Removed, with its files. **One exception:** when we cannot tell whether its last save landed, the caller has marked it, and it is kept up to 30 days, since it may hold the only copy. That is `manifest-app`'s rule today, with an end to it |
| **The work is done or set aside** | Removed by the caller. After a restart our server has no token until that person comes back, so the 45 minutes and the 7 days do it instead |
| **Project archived or deleted, or the person is taken off it** | Removed |
| **Token revoked, or session ended** | Stopped, and the door loses its key |
| **The platform restarts** | Programs end; rooms are found again by label, matched with their rows, and any without a row removed |

- **A stop shuts MongoDB down first.** Without that, S8 lost the last record in 6 of 15 tries.
- **One room for each piece of work.** It belongs to a project and a person. Any token of that person's, on that project, that may use rooms can take it up again: Carry on may come with a new token and a new session.
- **At most so many rooms run at once** (`MANIFEST_ROOMS_AT_ONCE`, 2 on a laptop), and one for each person. The rest wait their turn, in order. Our server asks again every few seconds, which keeps its place in the line. One that has not asked for 30 seconds loses it. A place is given back whenever a room stops.
- **The page says so in words of its own.** Today's (*"Our models can't be reached just now…"*) would be untrue. Rich's, 2026-12-29: ***"We're building a few other apps just now. Yours is in line, and will start by itself."***
- **A kept room wakes with the image now allowed under its name**, never with one that was taken off the list.

## The API

A new capability, `agent:room`, which a delegated token may hold. It is never for production, and never crosses projects. The next minor version of the contract, with the mock answering all of it, so `manifest-app` builds against that first.

| Operation | Does |
|---|---|
| `openAgentRoom` | Makes or wakes a room: the caller's own name for the work, the image's name, the session, its key, the app's level. Answers `new`, `as-it-was`, or `waiting` with a place in the line. Asked again with the same name, it answers the same room |
| `getAgentRoom`, `listAgentRooms` | State and times, for the project; an administrator sees all |
| `setAgentRoom` | Changes the app's level, or marks that a save is in doubt |
| `putRoomFiles` | Writes files into the workspace, `/job` or the agent's own folder. `/job` is read-only to pi |
| `runInRoom` *(WebSocket)* | Starts a program, with its input and output. Answers its exit code |
| `watchRoomDoor` *(WebSocket)* | The door's lines, from a given number on, so none is missed after a break |
| `restAgentRoom`, `removeAgentRoom` | Stops and keeps it; removes it |

- **The key** passes once, from the caller to the door's standard input. The platform checks with the gateway that it belongs to that session, and keeps it nowhere: not in a row, a log, an event, or the record that makes a retry safe. One session pays for both pi and our own checks, as today, so there is one cap.
- **A dropped socket ends its program**, and the platform makes sure it has gone. pi is then started again on its own conversation, which already works.
- **Everything from a room is a stranger's.** Lines over 16 MB end the talk, a slow reader holds the program back, and nothing it prints is logged or shown.
- **Saving is unchanged.** `manifest-app` reads the changed files out, makes its checks (words, staff, packages, secrets), and sends them to `createCommit`, where the platform checks and commits. That is R5.
- **Events** say that a room was opened, stopped or removed, and why, for administrators and the project's record. `manifest-app` shows none of them.

## The wall for real instructors

- The driver reports the wall it really gives: `container` or `gvisor`. Docker uses gVisor when `runsc` is one of its runtimes and `MANIFEST_ROOM_RUNTIME` says so.
- `MANIFEST_ROOM_WALL` says the least a deployment accepts. The laptop's configuration sets `container`. **There is no default: without it, no room opens.** Where `gvisor` is asked for and not given, no room opens, and `make doctor` says why.
- The rows of S8's table become permanent tests, each beside its twin that succeeds, and run under whichever wall is there. A script runs them in a Linux VM with gVisor, made from the trial's `vm/`.

## In `manifest-app`

- **A builder still never holds the conversation's token.** The round, which has it, makes the calls: the `Desk` gains the room's operations, already bound to this piece of work, and pi's second `Place` uses those. So the builder interface grows by that one part, beside `builders/pi/` and the setting.
- **The browser asks for `agent:room`** when it makes a conversation's token. A conversation begun before has a token without it, and is given a new one the next time that person opens it.
- The seven things S8 needed outside the `Place` are settled in pi's image: addresses come from a file the place writes, and are not fixed.
- **`MANIFEST_APP_BUILDER=pi` becomes allowed, with rooms alone.** With the Docker place our server still refuses to start.
- **When it works, pi is the default.** `ours` stays, by setting, for one person or all. **We never change builder by ourselves** when no room can be had: the work waits and says so, as it does today when no model answers.
- The Docker place is removed once pi has built through rooms for a week. What the tester shares with it (`docker.ts`, `programs.ts`, `containers.ts`, pi's proxy and an image that has it) stays until the tester moves to rooms.
- **The tester** (branch `tester`) froze some of pi's files until a person reviews them. This changes several. Its review comes after this lands, on the new files; its own rooms are left as they are.

## What Kubernetes must provide

For the project that comes after, and for Rich's talk with DevOps:

- gVisor, as a `RuntimeClass`; 1,024 processes for a pod, which is usually set for a whole node; a disk limit for each room, enforced.
- Network rules that are enforced: the room reaches its door and database only, the door reaches LiteLLM and the mirror only, and names are not looked up inside the room.
- About 5 GB and 2 to 3 CPUs for each room at work. **Ten instructors building at once need about 50 GB.**
- A way for the platform to run a program in a pod with input and output, and storage kept 7 days.

## Order of work

Each step ends with something that runs.

1. **Rooms in the Docker driver**, with the door, and S8's table as tests, under both walls.
2. **The API**, its rules on who may do what, the line, the clean-up, and the mock.
3. **`manifest-app`'s new place**, against the mock, then the real platform.
4. **For real, through the product:** a small app, a change to it, one cut off half-way, and one as large as *Answer in class*. In one of them, two people build at once. **15 USD at most.**
5. **Rich makes an app.** With his yes, pi becomes the default for everybody on this laptop.

This goes ahead of FE-32 in the platform's queue. pi adds packages by itself, and FE-32 is for agents that have no room. It stays where it stopped.

## Words for the approved spec

**Approving this design also approves these changes to `2026-08-29-manifest-platform-design.md`**, and no others. They are applied as step 1 begins. Line numbers are of 2026-12-29.

| Where | Now | Becomes |
|---|---|---|
| **D1**, 197 | "The agent's dev sandbox and the staging runtime are the same object." | "An app's sandbox and its staging runtime are the same object. **An agent works in a room of its own, for one piece of work: it is no environment of the project, and has no address.**" |
| **D2**, 198 | "the agent that runs **inside** a sandbox gets one from Phase 3" | "the agent that runs in a **room** reaches the models through a door beside it, which alone holds its key: the key never enters the room (Phase 3)" |
| **§6**, 343 | `instance_id` (the sandbox it runs in …) | "the room it runs in" |
| **§10**, 1071 | "Inside a sandbox (Phase 3) it also dies with the sandbox" | "For a room, its door loses the key whenever the room stops" |
| **§11**, after 1242 | — | "**A room** is stopped after 45 minutes idle, and its files, conversation and database are kept 7 days, or up to 30 when its last save is in doubt. It holds no model key, no secret of any environment and no git credential." |
| **§11**, 1230 and 1240 | a sandbox's AI key is "session-scoped"; it "receives its own scoped LiteLLM key" | The sandbox has the app's own key, as it does today |
| **§12**, 1538 | "**The sandbox question stays open until S5.**" and the sentences after it | "**For rooms, S8 answers it** (2026-12-24): `container`, with its settings, for a developer's machine and test accounts. For real instructors, a second kernel (gVisor), once it is measured, and pi has built under it, on the machine that will run it." |
| **§16**, 1849 | "a sandbox's LiteLLM key is refused on `/key/generate` …" | "a room's door refuses `/key/generate` and every other admin route, and the key is nowhere in the room" |
| **§17**, 1905 | "per-session keys **inside the sandbox**" | "rooms, each with a door that holds its key" |
| **§20**, 2182 | "The sandbox's git credential can push to exactly one branch …" | "A room holds no git credential. Its files are taken out, read as a stranger's, checked, and committed by the platform (D14)." |
| **§20**, 2200 | "branch-scoped git credential" | "no git credential in a room" |
| **Divergence 6**, 2391 | "whether it is adequate for **sandboxes** is left to S5" | "for **rooms**, S8 found it enough for a developer's machine and test accounts alone (§12)" |
| **§22** | — | The operations above, and `agent:room` among what a token may hold |

Before 1230 and 1240 are changed, step 1 checks what key a draft really gets today. If it is not the app's own, those two lines stay and Rich is told.

## Left to the builder

File layout, table columns, error names, how the line is kept, and the exact limits on message sizes, within both repositories' rules. No large source files: split by what each is for.

## Risks

- **A wall holds here and not there.** The tests go with it, to be run on the real machine.
- **Memory on this laptop.** Docker has 18 GB. Two rooms are 10 GB at their limits, beside the platform. S8 never tried two at once: step 4 does.
- **pi waits longer when many build at once.** The number of rooms is a setting, and the wait is recorded so that we can see it.
- **The door grows.** Each thing it lets through is a new way out, and Rich's to decide.

## What an instructor may spend

**Decided by Rich, 2026-12-29: 10 USD a piece of work, and 50 USD a month for each person**, the test accounts included. A first app has cost pi 0.60 to 2.60 USD, and a change about 0.50.

- The platform's defaults become these (`MANIFEST_AGENT_SESSION_CAP_USD`, `MANIFEST_AGENT_MONTHLY_USD`; 2 and 10 today), and pi's own limit in `manifest-app` goes from 5 to 10.
- *Carry on* grants another 10, within the month.
- Until this lands, 7100 stays at the 5 and 40 it was started with.
