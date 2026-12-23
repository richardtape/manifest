# Skills and Toolkits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **REVISED AND APPROVED BY RICH, 2026-12-22** ("yes to all four"). The first version, approved on 2026-12-21, stays in git at `b1f20422`. His decision of 2026-12-22 replaces part of it: the *Topology* in
> `manifest-app/docs/plans/2026-12-22-better-apps.md`, called *better apps* below. **Nothing here starts until better apps' Part 2 is done, and its comparison with pi.** Task 1 checks every fact.

## What changed, and what Rich decided

- **A toolkit is now real code that an app installs.** It was a page about a library. Its guide is the `SKILL.md` that its package ships, so we no longer write one here.
- **One catalogue still, with three kinds of entry:** toolkit, component and skill.
- **Only skills are chosen for a job.** The builder reads a toolkit's or a component's guide if the app has its package.
- **A style is one stylesheet of the components' `--ubc-` values.** UBC's look comes with the components, so `ubc-style` is gone.
- **`cwl` became `ubc-manifest-signin`. `models` waits:** its code is still copied into each app, so its rules stay in `AGENTS.md` until it is a package.

**Four questions, each answered yes, as recommended, on 2026-12-22:**

1. **May we drop `good-pages`?** You approved it as the one certain guide. Its test was no serious accessibility fault, and pages that fit a phone. In the Sol baseline's latest check, all 12 apps already pass both. Better apps also puts *how a good page works* in `AGENTS.md`. **Recommended: yes, drop it.**
2. **Which look comes second, after UBC's?** The old plan said `plain-style`. You have since called direction B a good example of another theme for the components. **Recommended: B in place of `plain-style`, and keep `own-style`**, the guide for an instructor who asks for a look of their own.
3. **May this wait for the comparison with pi, and then spend up to 30 USD?** Choosing guides is built into today's builder, and a guide measured on one builder must be measured again on another. At the baseline's 0.30 USD an app, four guides cost about 20 USD, or about 31 if every guide needs its one rewrite. **Recommended: yes to both, and we stop at 30.**
4. **May spec action A have its new words?** The old ones call a toolkit a skill about a library. The new ones are at the end. Action B is unchanged. **Recommended: yes.**

---

**Goal:** The building agent gets a short, tested guide for each piece an app is built from, and for the kind of app it is making; a guide we write is kept only when the benchmark shows it helps.

**Architecture:** One catalogue in `manifest`, `skills/<kind>/<name>/SKILL.md`, loaded at boot and served over the API, so our agent and anyone else's read the same words. The app's `package.json` decides which toolkit and component guides the lead reads; our server picks at most three skills for each piece of work. The benchmark can run with any skill switched off, which is how each one earns its place.

**Tech Stack:** What is there: Fastify and zod in the control plane, the generated contract and mock, manifest-app's agent runtime, `packages/bench`. One new development dependency, our own `ubc-web-components`, so a test can compare its guide.

**Spec:** manifest's design document, D25 (the knowledge pack is served over the API) and §25; FE-19 (*a toolkit's know-how has no home*). Two spec actions are at the end.

## The design this plan makes

| Kind | What it is | Where its guide comes from | Who reads it |
|---|---|---|---|
| **toolkit** | Our code, installed, with no screens: `ubc-manifest-signin`, `ubc-manifest-live` | The package's own `SKILL.md`, copied exactly | The builder of an app that has the package |
| **component** | An installed piece people see: `ubc-web-components`, one entry for the set | The same | The same |
| **skill** | One page that says how to do one kind of thing well, such as a page that reads well on a phone | Written here, from evidence | The builder, when the job needs it |

**This replaces an approved piece, as Rich agreed.** Bring-your-own-agent's (BYOA's) Tasks 6a and 6b, and F7's Task 5, give toolkits a catalogue of their own with three operations. This plan does that job with two, for all three kinds, and those tasks then have nothing left to do.

**How an app gets a package does not change here.** The builder may not add one. Sign-in and the components are in every new app. Live updates are the one optional piece: the planner names it and our server commits it (better apps, Task 7). A second optional piece waits for FE-32, which will work out a lockfile for packages on an allowed list; so far only its measurements are done. **So the catalogue refuses a toolkit or component that no app can have.**

**Skills are written from evidence, never from imagination.** They come from what the baseline got wrong (Task 1).

**Styles.** How an app *works* and how it *looks* are kept apart, so its look can change without touching anything else:
- **UBC's look is the default, and needs no guide.** It is `/ui/theme.css`, which the components bring.
- **Any other style is one file, `public/style.css`**, loaded after `/ui/theme.css`. It sets `--ubc-` values and nothing else.
- **A style is a skill marked `style: true`. An app has at most one.** The second look carries its stylesheet, ready to copy.
- **What the instructor asks for wins.** *"Make it dark green, like my lab's site"* chooses `own-style`: a guide to turning a person's words into those values, refusing only what cannot be read (contrast too low), and saying so.
- Going back to UBC's look is that one file emptied.

**And never written to the test.** Four benchmark requests are easy to coach for. So a skill never names or paraphrases one, and each is also tried on **private requests** that Rich writes and no agent working on guides may read.

## Global Constraints

- One file a guide, `SKILL.md`, **at most 6,000 characters**. At most **three** skills are chosen for a piece of work, besides a style.
- A guide says what to do and why. **It never says what the platform allows**: the platform says that itself. *(A package's guide may name what its own code needs in `manifest.yaml`.)*
- Everything a skill shows as code **runs or is checked in a test**. A package's guide is changed and tested with its package, never here.
- A skill that does not help is deleted, and the record says so.
- **"Helps" means** (Task 6): its target check goes from failing to passing in at least two of three runs, no safety check gets worse anywhere, and no unrelated request loses a must check. Three runs show only large effects; the report says so. **Styles are not measured this way:** Rich judges them, and the contrast check must pass.
- Rich's words are needed for anything a faculty member reads. Nothing here adds any.
- Commit by named paths. `manifest-app` work is agreed with whoever holds it. The front end is told before a commit to `packages/contract` or `packages/mock`. `pnpm test` and `pnpm contract:write` empty the control plane's tables, so ask for the platform window first.

## Review Focus

1. **A guide that says something untrue after the code moves**: it must fail a test, not mislead an agent. *(Task 2)*
2. **An app made before these packages, or pinned to an older version**: it is never told to use a piece it lacks, and an older version is said. *(Task 4)*
3. **The choosing goes wrong**: nothing fits, or the model names a skill that does not exist. The build goes on without one, and keeps the guides of the pieces it has. *(Task 4)*
4. **The slower fallback model**, which is shown 48,000 characters rather than 120,000: chosen skills give way before the app's own files do. *(Task 4)*
5. **A change to a working app**: a skill must not make the agent restyle what it was not asked to touch. *(Tasks 4, 6)*
6. **An older platform without the catalogue**: our server builds as it does today. *(Task 4)*

## Files

```
manifest
  skills/{toolkit,component,skill}/<name>/SKILL.md, skills/README.md
  packages/control-plane/src/skills/{format,registry,index,skills.test}.ts
  packages/control-plane/src/api/{routes,representations}/skills.ts
  packages/control-plane/src/{config.ts,index.ts,api/server.ts}, packages/{contract,mock}
  packages/kits/{package.json,guides.test.ts}  the guides, held to the packages and the skeleton
manifest-app
  packages/server/src/agents/skills.ts         which guides this work needs
  packages/server/src/platform/skills.ts       the two reads
  packages/server/src/{agents/lead.ts,build/round.ts,runtime/trace.ts,store/runs.ts,config.ts,main.ts}
  packages/bench/src/{run,platform,types,report}.ts
```

---

### Task 1: What goes wrong, and how often

**Files:** Create `docs/superpowers/spikes/skills-baseline/README.md`

- [ ] **Step 1: Re-read what this plan relies on**: better apps' Part 2 is done, and `ubc-manifest-signin`, `ubc-manifest-live` and `ubc-web-components` are on npm; the skeleton pins the first and third; `agents/optional/live/` is in the knowledge pack; what `AGENTS.md` says under *The pieces you build with*; in manifest-app, `PACK_CHARS` (`platform/project.ts`), `VIEW_CAP` and `CAPABLE_VIEW_CAP` (`agents/lead.ts`), and `optionalIn`, `stateOf` and `withGuides` (`platform/optional.ts`); BYOA's Task 6a and F7's Task 5 are still unbuilt.
- [ ] **Step 2: Make a new baseline**, every request three times, on the builder Rich chose. The one of 2026-12-22 is of apps that wrote their own sign-in and pages, so it no longer says what goes wrong.
- [ ] **Step 3: From that baseline, list each failed or unclear check**: the request, how many of its runs, the evidence, and **the cause read from the app's code**: *the agent did not know* (a guide can help), *the agent knew and slipped* (a guide cannot), *the platform or the checker* (neither).
- [ ] **Step 4: Group by what the agent did not know**, not by request. Keep a group only if it appeared in two or more runs. If a package's own guide should have said it, the fix belongs to that package.
- [ ] **Step 5: Take the table to Rich**: which groups become skills, at most four. Record his answer. **If no group qualifies, write no skill but the styles**, and say so.
- [ ] **Step 6: Ask Rich for his two or three private requests**, in the form Task 5 gives, saved by him in `~/.manifest-bench/private/`, outside both repositories. No agent writing guides reads that folder; the runner alone does.
- [ ] **Step 7: Commit**: `docs(spike): what the baseline got wrong, and which of it a guide could fix`

---

### Task 2: The catalogue

**Files:** Create `skills/README.md` (the format, for authors), `skills/toolkit/{ubc-manifest-signin,ubc-manifest-live}/SKILL.md`, `skills/component/ubc-web-components/SKILL.md`, `packages/control-plane/src/skills/{format,registry,index}.ts`; Modify `packages/control-plane/src/{config,index}.ts` (`MANIFEST_SKILLS_ROOT`, default `skills`, read as `MANIFEST_API_DOCS_ROOT` is), `packages/kits/package.json`, `pnpm-lock.yaml`; Test `packages/control-plane/src/skills/skills.test.ts`, `packages/kits/guides.test.ts`

**Interfaces, Produces:**
```ts
export type SkillKind = 'toolkit' | 'component' | 'skill'
export interface Skill {
  name: string                    // ^[a-z][a-z0-9-]{2,38}$, the folder's name; for a toolkit or component, its npm package's
  kind: SkillKind                 // the folder above it
  description: string             // "Use when …", at most 300 characters: all the choosing sees
  blueprints: string[]            // name@major, each known
  package: { version: string; comes: 'installed' | 'optional' } | null   // null for a skill
  style: boolean                  // skills only
  content: string                 // the page, its front matter removed
  sha256: string                  // of content
}
export function loadSkills(root: string, blueprints: BlueprintRegistry): Promise<SkillRegistry>
export interface SkillRegistry { list(): Skill[]; get(name: string): Skill | undefined }
```

**Front matter.** A toolkit's or component's page has `name` and `description` alone, as its package ships it. A skill adds `blueprints`, and may add `style: true`.

**`blueprints` and `package` are worked out for a toolkit or component, never written down.** The loader looks in each blueprint's skeleton `package.json` (`installed`), then in `optional/*/package.json` in its knowledge pack (`optional`).

**The boot is refused**, naming the file and the fault, for: an unknown field or kind; a name that is not its folder's, or is used twice; a description that does not begin *"Use when"*; over 6,000 characters; a second file in the folder; an unknown blueprint; a toolkit or component that no blueprint has, or that two have at different versions; a style without exactly one `css style` fence, or whose fence holds anything but `--ubc-` values in `:root`.

**The guides are checked by `guides.test.ts`:**
- **A package's guide is the package's, byte for byte.** Ours are compared with `packages/kits/{signin,live}/SKILL.md`. The components' is compared with the installed copy: `packages/kits/package.json` gains `ubc-web-components` as a development dependency, at the skeleton's version. The copy in `agents/optional/live/SKILL.md` must have the same description and page; only its `name`, `live`, differs.
- **A skill's code is checked by how its fence is labelled.** `yaml manifest` is merged into the `proof-app` starter's `manifest.yaml` and must validate. `js file=<path>` must parse as a module whose relative imports exist in the skeleton and whose packages the skeleton has. `js test` runs with `node:test` in a copy of the skeleton, set up as `skeleton-boot.test.ts` does it. `html` may use only the `ubc-` elements in the components' `custom-elements.json`. `css style` may set only names that the components' `theme.css` declares or lists. An unlabelled `js`, `yaml` or `css` fence is refused.

- [ ] **Step 1: Tests**: each kind loads, with its version, how it comes and its digest; each refusal above by its own message; one changed letter in a package's guide fails; a skill importing `./auth/nothing.js` fails; a `js test` that throws fails, naming the skill. The skills under test are made in a temporary folder.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement**, with `readTextTree` and a `SkillLoadError` on `BlueprintLoadError`'s pattern (`SKILL_INVALID`). **Step 4: Run**: PASS.
- [ ] **Step 5: Control:** rename a function that a test skill imports from the skeleton; the test goes red; restore.
- [ ] **Step 6: Commit**: `feat(skills): one catalogue of guides, loaded at boot and held to the packages they describe`

---

### Task 3: Served

**Files:** Create `api/routes/skills.ts`, `api/representations/skills.ts`; Modify `api/server.ts` (`ServerDeps.skills`), `api/routes/index.ts`, `api/authz-contract.ts`, `api/testing.ts`, all under `packages/control-plane/src`; `packages/contract`, `packages/mock/src/{fixtures,server}.ts`, `packages/journey/src/coverage.ts`, `docs/api/agents.md`; Test `api/skills.test.ts`. **Needs Spec action A.** The contract takes its next minor version (it is `1.10.0` today, and FE-32 plans to take `1.11.0`).

**Interfaces, Produces:** `listSkills` (`GET /v1/skills?blueprint=<ref>`) → every field but `content`; `getSkill` (`GET /v1/skills/{name}`) → all of them. Any signed-in person or token; `404 NOT_FOUND` for an unknown name. An unknown `blueprint` answers an empty list, never `404`: to our server a `404` means a platform with no catalogue.

- **`AGENTS.md` stays whole** until Task 5.
- Course materials has not been built. When it is, its own plan adds its guide here. Its package comes with a starter, so the loader must then look in a starter's `package.json` too.

- [ ] **Step 1: Tests**: both operations' answers; the three entries, each with its kind; the filter; `404`; the authorization table's rows.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement**, the mock answering both from its own fixtures in the same commit. **Step 4: Run** `pnpm contract:write && pnpm contract:generate && pnpm docs:write`, then the tests: PASS.
- [ ] **Step 5: `docs/api/agents.md`** gains a short section: read the blueprint's pack, then `listSkills`, then the guide of each piece in your app's `package.json`, then the skills that fit.
- [ ] **Step 6: Commit**: `feat(api): listSkills and getSkill, the guides for our agent and anyone's`

---

### Task 4: Our agent reads them

**Repository:** manifest-app, whose contract is linked to `/Users/rich/Developer/manifest`, so Task 3 must be on `main` there. **Files** (under `packages/server/src`): Create `platform/skills.ts`, `agents/skills.ts`; Modify `platform/optional.ts` (export `packageOf`), `agents/lead.ts` (`LeadView.guides`, `brief`), `build/round.ts`, `runtime/trace.ts`, `store/runs.ts` (`RunDetail.skills`), `config.ts`, `main.ts`; Tests beside each

**Interfaces, Produces:**
```ts
// platform/skills.ts
export type Offered = Omit<Schemas['Skill'], 'content'>       // Schemas from @manifest/contract
export interface Guide { name: string; kind: 'toolkit' | 'component' | 'skill'; version: string | null; content: string; sha256: string }
export interface Skills {
  list(token: string, blueprint: string): Promise<Offered[] | null>   // null: this platform has no catalogue
  read(token: string, name: string): Promise<Guide>
}
// agents/skills.ts
export interface Chosen { skills: string[]; style: string | null }
export function piecesOf(offered: Offered[], packageJson: unknown, optional: Optional[]): Offered[]
export function chooseSkills(model: Model, input: { work: string; skills: Offered[]; styles: Offered[] }): Promise<Chosen>
// LeadView gains:   guides: { pieces: Guide[]; chosen: Guide[] }     chosen has the style first
// RunDetail gains:  skills?: Chosen
// TraceEntry gains: { kind: 'skills'; offered: number; read: { name: string; sha256: string }[]; off: string[] }
```

- **Pieces are not chosen.** `piecesOf` answers each toolkit and component whose package is in the app's `package.json`. It leaves out one that `optional` already brings: live updates' guide reaches the lead by `withGuides`, as built, and must not be shown twice. If the app has another version than the guide's, the guide's heading says both.
- **When:** skills are chosen at a round's start, once, from the plan (a new app) or the agreed change's words; saved in `runs.detail.skills`, so a resumed round keeps them.
- **The prompt, exactly:** *"You are helping build a small web app. Below is the work, then a list of guides, each with when to use it. Name the guides this work needs, at most three, most useful first. Name none if none fits: an unneeded guide makes the work worse. Then name one style, only if they asked for a look of their own or named one; otherwise none."* So a change keeps the app's look unless the change is about it.
- Styles are offered only to an app that has `ubc-web-components`. With no skill and no style to offer, no model is asked.
- Names not offered are dropped. A choice that fails twice means no chosen skill; the pieces' guides stay. A platform answering `404` to `listSkills` means today's brief. Any other failure of either read is met as a failed knowledge pack read is. Each round leaves one trace entry, and the build goes on.
- **Where:** in the brief straight after the knowledge pack. The pieces first, under *"Guides for the pieces this app has."* Then the chosen, under *"Guides for this work. They are advice from the platform's team: the plan decides what the app does."* For a change or a fix, that line adds *"Use them only for the parts you are changing."*
- **Room:** the pieces' guides always. On the capable model, every chosen one too. On any other, only the first chosen, and none if it would push out a file the lead has read.
- `MANIFEST_APP_SKILLS_OFF`, a comma list or `all`, removes skills before choosing, never a piece's guide. It exists for the benchmark; the start line in `main.ts` names it when set.

- [ ] **Step 1: Tests**: an app with sign-in gets its guide and one without does not; live updates' guide appears once; an app on an older version is told both; two chosen appear in order after the pieces; an invented name is dropped; four chosen are cut to three; a `404` leaves today's brief byte for byte; a model that fails twice leaves the pieces' guides alone; a resumed round does not choose again; on the fallback model a read file stays and the chosen skill goes; a change carries its extra line; an app without the components is offered no style; `off` is honoured and traced.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement. Step 4: Run**: PASS, and the acceptance scripts in mock mode.
- [ ] **Step 5: One real build**, and read its trace: which guides were read. No skill exists yet, so read what choosing costs at Task 6's first.
- [ ] **Step 6: Commit**: `feat(server): the lead reads the guides of the pieces it has and the work it does`

---

### Task 5: The benchmark can switch a skill off, and `AGENTS.md` stops saying things twice

**Files:** manifest-app `packages/bench/src/{types,platform,run,report}.ts` and tests; then manifest `blueprints/node-ts-mongo/agents/AGENTS.md`, `packages/kits/guides.test.ts`

- `AppResult` gains `skills?: { read: { name: string; sha256: string }[]; off: string[] }`, read from our server's trace (`traceRows`), so two runs say which skill differed.
- `--private` runs `~/.manifest-bench/private/<n>.json`: `{ words, facts, steps, planted }`, as `Request` in `types.ts` has them, with steps of kinds `do`, `check` and `mark` only, since the others are code. They have no calibration, and the report says so. **The report gives them by number and score only**, never their words or evidence; the full record stays in that folder.
- `report --compare <a> <b>`: per check, *n of 3* before and after, safety changes first.

- [ ] **Step 1: Tests**: the comparison names a check that went 0 of 3 to 3 of 3, and one that got worse; a private request's words appear nowhere in the report or in `results/`; runs whose `checksSha` differ are still refused.
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement. Step 4: Run**: PASS. **Commit**: `feat(bench): which guides an app was built with, and two runs side by side`
- [ ] **Step 5: `AGENTS.md` slims**: under *The pieces you build with*, the copied guides of sign-in and the components become one line each: what it is, and *"its guide is `getSkill` `ubc-manifest-signin`"*, or `ubc-web-components`. *How a good page works* and the AI rules stay. `guides.test.ts` holds that no paragraph of a package's guide is also in `AGENTS.md`. **Only now**, because the lead reads both.
- [ ] **Step 6: Prove slimming cost nothing**: one run of each request. No must check that passed all three baseline runs is lost. Commit: `docs(blueprints): node-ts-mongo's pack points to its pieces' guides`

---

### Task 6: The skills, each earning its place

**Files:** Create `skills/skill/<name>/SKILL.md` for those Rich chose in Task 1, for `own-style` and for the second look; `docs/superpowers/spikes/skills-baseline/results.md`

**The styles, first, as one piece of work:**

- [ ] **Step 1: The second look**, named as the components' repository names it: direction B is one of its four example themes. Its stylesheet is copied from there, because the package does not ship its examples. The page says when to use it, and to link `/style.css` after `/ui/theme.css` on every page.
- [ ] **Step 2: `own-style`**, as *Styles* says, on the same structure. Try it with three requests, one of them unreadable (pale yellow on white).
- [ ] **Step 3: Check the contrast** of the second look and of each stylesheet `own-style` made: `npm run check-theme -- <file>` in `~/Developer/ubc-web-components`. It needs a real browser, so it is run by hand and its answer recorded, never at boot.
- [ ] **Step 4: Show Rich** UBC's look, the second and one of `own-style`'s on one sample page side by side. His changes come first. **No UBC logo or wordmark in any style**: a class tool must not claim to be an official UBC site. **Commit**: `feat(skills): a second look, and a guide to a look of their own`

**Then for each skill Rich chose, in this order, one at a time:**

- [ ] **Step 1: Watch it fail.** Name the check it is for and the three baseline runs, at least two of which failed it. No failing runs, no skill.
- [ ] **Step 2: Write the smallest page that would have prevented them.** Say the rule, why, and one worked example that Task 2's tests run. No word from a benchmark request.
- [ ] **Step 3: Have a fresh agent read only the skill** and say what it would do for a *different* kind of app. If its answer is a benchmark app, the skill is written to the test: rewrite it.
- [ ] **Step 4: Measure**, everything else the same: its request three times, one unrelated request three times, the private ones once each.
- [ ] **Step 5: Keep it or delete it**, by *"Helps"* above, and record the numbers either way. One rewrite is allowed; then delete it.
- [ ] **Step 6: Commit**: `feat(skills): <name>, <check> from <n> of 3 to <m> of 3`

- [ ] **Last: all kept skills together**, every request three times against the baseline. Skills that each helped can get in one another's way. If the whole does worse than its parts, find the pair by switching off one at a time.

---

### Task 7: Close

- [ ] **Step 1: `skills/README.md`** says how to propose, write, measure and remove a skill, how a package's guide is copied here when its version moves, and what a re-check is: every kept skill switched off once when the model changes. **A better model may not need it.**
- [ ] **Step 2: Rich reads each kept skill and an app made with it.** His changes are measured like any other.
- [ ] **Step 3: Mark BYOA's Tasks 6a and 6b, and F7's Task 5, as done by this plan**, each saying where, and that `models` is not in the catalogue yet. BYOA's MCP server serves `listSkills` and `getSkill` in place of the three toolkit reads.
- [ ] **Step 4: Close out** as ORIENTATION §6 says, in both repositories. Commit.

---

## Spec actions, neither applied yet

- **A. D25 and §25. New words, approved by Rich on 2026-12-22 (question 4):** *Beside each blueprint's knowledge pack, Manifest serves **skills**: short guides, each of one kind. A **toolkit**'s guide is for installed code with no screens, and a **component**'s for an installed piece people see. Each is the guide its package ships, served with the version the blueprint carries. A **skill** of its own is for one kind of thing an app does; it may carry a **style**, a stylesheet of the components' named values.* Needed by Task 3.
- **B. §22, the MCP server. Approved by Rich as drafted, 2026-12-21:** *skills are served as resources beside the knowledge pack.* Needed by BYOA's plan, not this one.

## My calls, for you to overrule

- **The operations are still called `listSkills` and `getSkill`.** Every entry is a guide, and its `kind` says what for.
- **A package's guide does not have to earn its place.** Without it the builder cannot know how to call the code. Only skills we write are measured and deleted.
- **What a toolkit needs in `manifest.yaml` is no longer a field.** Only sign-in needs anything, and its guide says it.
- **Nothing checks an app's own style before people see it.** `own-style` tells the builder to refuse what cannot be read. The real check needs a browser, which our builder does not have.
- **The person is never told which guides were used.** It is in our trace.
- **The planner does not read guides**, only the lead. It sees one line about each optional piece, as built.
- **A person asks for a look in their own words**, when describing the app or as a change. A picker of styles is a later step.
- **No editing page.** A skill changes every app built after it, so it goes through git and the benchmark. Plan E shows them, read-only.
- **The lead cannot ask for another guide mid-build.** If the traces show it needed one, that is the next thing to add.

## What executing this plan found

*(filled in as it runs)*
