# Skills and Toolkits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **⚠ WRITTEN SPECULATIVELY, 2026-12-21, by `manifest-coord` with Rich. ✅ APPROVED BY RICH the same evening: one catalogue in place of BYOA's (*"Yes"*); styles, in his words
> *"a skill for ubc branding … the default. But … multiple styles, including if a faculty member asks for its own style"* (added since: *Styles*, below); private requests his to write; both spec actions (*"yes"*).** *The design this
> plan makes* is its design. **It cannot start before the app benchmark has a Luna baseline Rich has read.** Task 1 checks every fact.

**Goal:** The building agent gets a short, tested guide for the kind of app it is making, chosen for each job; a guide is kept only when the benchmark shows it helps.

**Architecture:** One catalogue in `manifest`, `skills/<name>/SKILL.md`, loaded at boot and served over the API, so our agent and anyone else's read the same words. Our server picks at most three for each piece of work and shows them to the lead beside the blueprint's pack. The benchmark can run with any guide switched off, which is how each one earns its place.

**Tech Stack:** What is there: Fastify and zod in the control plane, the generated contract and mock, manifest-app's agent runtime, `packages/bench`. No new dependency.

**Spec:** manifest's design document, D25 (the knowledge pack is served over the API) and §25; FE-19 (*a toolkit's know-how has no home*). Two spec actions are drafted at the end.

## The design this plan makes

**A skill** is one page that says how to do one kind of thing well in a Manifest app: a quiz that does not leak its answers, a page that reads well on a phone.
**A toolkit** is a skill about a library: it also names the packages and what `manifest.yaml` must declare. **They are one catalogue and one format.**

| | What it is | Trade-off |
|---|---|---|
| **A. One served catalogue, chosen per job** (recommended) | `SKILL.md` files; two API reads; our server chooses | Reaches every agent, ours and a person's own; each guide can be measured alone |
| B. Guides inside manifest-app | Files beside `lead.ts` | Quickest. Invisible to anyone else's agent, and drifts from what the platform allows: FE-19 rejected this for toolkits |
| C. A longer `AGENTS.md` | Everything, always | No choosing to get wrong. Every app pays for every guide, and the pack is already 13.7 KB of its 24 KB cap |

**This replaces an approved piece, as Rich agreed.** Bring-your-own-agent's Tasks 6a and 6b, and F7's Task 5, give toolkits a catalogue of their own with three
operations. This plan does that job with two, for toolkits and skills together, and those tasks then have nothing left to do. The checks they designed are kept here.

**Guides are written from evidence, never from imagination.** One is certain, because nothing today says a word about how an app should look or work for
everyone: **`good-pages`**. The rest come from what the baseline got wrong (Task 1).

**Styles.** How an app *works* and how it *looks* are kept apart, so its look can change without touching anything else:
- `good-pages` is how: always read, the same for every app.
- **A style is a skill marked `style: true`. An app has exactly one.** `ubc-style` is the default. Others sit beside it (`plain-style` first), and more can be added.
- **What the instructor asks for wins.** *"Make it dark green, like my lab's site"* chooses `own-style`: a guide to turning a person's words into a style, on `plain-style`'s structure,
  refusing only what cannot be read (contrast too low), and saying so.
- Every style is **one file, `public/theme.css`**, setting the same named values: colours, type, spacing, corners. Pages use the names, never a colour of their own. So *"use the plain look instead"*
  is one file changed, and a test can hold every style to the same names and to readable contrast.

**And never written to the test.** Four benchmark requests are easy to coach for. So a guide never names or paraphrases one, and each is also tried on
**private requests** that Rich writes and no agent working on guides may read.

## Global Constraints

- One file a skill, `SKILL.md`, **at most 6,000 characters**. At most **three** are chosen for a piece of work, besides the one marked `always` and the app's one style.
- A guide says what to do and why. **It never says what the platform allows**: the platform says that itself.
- Everything a guide shows as code **runs in a test**.
- A guide that does not help is deleted, and the record says so.
- **"Helps" means** (Task 6): its target check goes from failing to passing in at least two of three runs, no safety check gets worse anywhere, and no unrelated request loses a must check. Three runs show only large effects; the report says so.
- Rich's words are needed for anything a faculty member reads. Nothing here adds any.
- Commit on `main` by named paths. `manifest-app` work is agreed with whoever holds it; the platform window is asked of `manifest-coord`.

## Review Focus

1. **A guide that says something untrue after the blueprint moves** (a renamed file, a changed function): it must fail a test, not mislead an agent. *(Task 2)*
2. **The choosing goes wrong**: nothing fits, or the model names a guide that does not exist. The build goes on without one. *(Task 4)*
3. **The slower fallback model**, which is shown 48,000 characters rather than 120,000: guides give way before the app's own files do. *(Task 4)*
4. **A change to a working app**: a guide about new apps must not make the agent restyle what it was not asked to touch. *(Tasks 4, 6)*
5. **An older platform without the catalogue**: our server builds as it does today. *(Task 4)*

## Files

```
manifest
  skills/<name>/SKILL.md
  packages/control-plane/src/skills/{format,registry,index,skills.test}.ts
  packages/control-plane/src/api/{routes,representations}/skills.ts
  packages/control-plane/src/{config.ts,index.ts,api/server.ts}, packages/{contract,mock}
manifest-app
  packages/server/src/agents/skills.ts        which guides this work needs
  packages/server/src/platform/skills.ts      the two reads
  packages/server/src/{agents/lead.ts,build/round.ts,runtime/trace.ts,config.ts}
  packages/bench/src/{run,platform,types,report}.ts
```

---

### Task 1: What goes wrong, and how often

**Files:** Create `docs/superpowers/spikes/skills-baseline/README.md`

- [ ] **Step 1: Re-read what this plan relies on**: `PACK_CHARS = 24_000` (manifest-app `platform/project.ts:46`), `VIEW_CAP` and `CAPABLE_VIEW_CAP` (`agents/lead.ts`), `readTextTree`'s limits, `runs.detail` as JSON, that BYOA's Task 6a and F7's Task 5 are still unbuilt.
- [ ] **Step 2: From every benchmark run so far, list each failed or unclear check**: the request, how many of its runs, the evidence, and **the cause read from the app's code**: *the agent did not know* (a guide can help), *the agent knew and slipped* (the *try it* step can help), *the platform or the checker* (neither).
- [ ] **Step 3: Group by what the agent did not know**, not by request. Keep a group only if it appeared in two or more runs.
- [ ] **Step 4: Take the table to Rich**: which groups become guides, at most four besides `good-pages`. Record his answer. **If no group qualifies, build only `good-pages`** and say so.
- [ ] **Step 5: Ask Rich for his two or three private requests**, in the benchmark's form (words, facts, must checks), saved by him in `~/.manifest-bench/private/`, outside both repositories. No agent writing guides reads that folder; the runner alone does.
- [ ] **Step 6: Commit** — `docs(spike): what the baseline got wrong, and which of it a guide could fix`

---

### Task 2: The catalogue

**Files:** Create `skills/README.md` (the format, for authors), `src/skills/{format,registry,index}.ts`; Modify `config.ts` (`MANIFEST_SKILLS_ROOT`, default `./skills`), `index.ts`; Test `src/skills/skills.test.ts`

**Interfaces — Produces:**
```ts
export interface Skill {
  name: string                    // ^[a-z][a-z0-9-]{2,38}$, the directory's name
  description: string             // "Use when …", at most 300 characters: all the choosing sees
  blueprints: string[]            // name@major, each known
  always: boolean                 // default false
  style: 'default' | true | false // default false; exactly one skill is 'default'
  packages: Record<string, string>                  // toolkits; exact versions
  declares: { path: string; why: string }[]         // toolkits
  content: string                 // the page, its front matter removed
  sha256: string
}
export function loadSkills(root: string, blueprints: BlueprintRegistry): Promise<SkillRegistry>
export interface SkillRegistry { list(): Skill[]; get(name: string): Skill | undefined }
```

The file is Markdown with YAML front matter carrying the fields above — `name` and `description` as other agents' skill files have them, so a person can drop one into their own agent. The boot is refused, naming the file and the fault, for: an unknown field; a name that is not its directory's; a description that does not begin *"Use when"*; over 6,000 characters; a second file in the directory; an unknown blueprint; a package whose version is not the blueprint's pin; more than one `always`; not exactly one `style: default`; a style whose `css` fence does not set exactly the names `good-pages` lists, or whose text and background pairs fall under 4.5 to 1.

**Code in a guide is checked, by how its fence is labelled:** `yaml manifest` is merged into the fixture manifest and must validate, and names every `declares` path; `js file=<path>` must parse as a module whose relative imports exist in the skeleton; `js test` runs, with `node:test`, against the skeleton's own packages. An unlabelled `js` or `yaml` fence is refused.

- [ ] **Step 1: Tests**: a good skill loads with its digest; each refusal above by its own message; a guide importing `./auth/nothing.js` fails; a `js test` that throws fails, naming the guide.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, with `readTextTree` and `BlueprintLoadError`'s pattern (`SKILL_INVALID`). **Step 4: Run** — PASS.
- [ ] **Step 5: Control:** rename a function a guide imports in the skeleton; the guide's test goes red; restore.
- [ ] **Step 6: Commit** — `feat(skills): one catalogue of guides, loaded at boot, their code run by the tests`

---

### Task 3: Served, and the first two toolkits in it

**Files:** Create `api/routes/skills.ts`, `api/representations/skills.ts`, `skills/cwl/SKILL.md`, `skills/models/SKILL.md`; Modify `api/server.ts`, `api/routes/index.ts`, `api/authz-contract.ts`, `api/testing.ts`, `packages/contract`, `packages/mock`, `docs/api/agents.md`; Test `api/skills.test.ts`. **Needs Spec action A.** The contract takes its next minor version.

**Interfaces — Produces:** `listSkills` (`GET /v1/skills?blueprint=<ref>`) → every field but `content`; `getSkill` (`GET /v1/skills/{name}`) → all of them. Any signed-in person or token; `404 NOT_FOUND` for an unknown name.

- `cwl` carries `AGENTS.md`'s two *Never…* rules on callbacks and attributes; `models` carries the library's half of *AI: call `skeleton/ai/llm.js`*. **`AGENTS.md` stays whole** until Task 5.
- If course materials has landed, its `agents/materials.md` becomes `skills/course-materials/SKILL.md`, so apps that do not need it stop carrying it.

- [ ] **Step 1: Tests**: both operations' answers; the filter; `404`; the authorization table's rows; both toolkits' packages equal the blueprint's pins.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, the mock answering both from its own fixtures in the same commit. **Step 4: Run** — PASS, with `pnpm contract:generate` clean.
- [ ] **Step 5: `docs/api/agents.md`** gains a short section: read the blueprint's pack, then `listSkills`, then the ones that fit.
- [ ] **Step 6: Commit** — `feat(api): listSkills and getSkill — the guides, for our agent and anyone's`

---

### Task 4: Our agent chooses and reads them

**Repository:** manifest-app. **Files:** Create `platform/skills.ts`, `agents/skills.ts`; Modify `agents/lead.ts` (`LeadView.skills`, `brief`), `build/round.ts`, `runtime/trace.ts`, `config.ts`; Tests beside each

**Interfaces — Produces:**
```ts
export interface Guide { name: string; content: string; sha256: string }
export function chooseSkills(model: Model, input: { work: string; offered: { name: string; description: string }[] }): Promise<string[]>
// LeadView gains: skills: Guide[]
// TraceEntry gains: { kind: 'skills'; offered: number; chosen: { name: string; sha256: string }[]; off: string[] }
```

- **When:** at a round's start, once, from the plan (a new app) or the agreed change's words; saved in `runs.detail.skills`, so a resumed round keeps its guides.
- **The prompt, exactly:** *"You are helping build a small web app. Below is the work, then a list of guides, each with when to use it. Name the guides this work needs, at most three, most useful first. Name none if none fits: an unneeded guide makes the work worse. Then name the one style: the default, unless they asked for a look of their own or named another."* A change keeps the app's style unless the change is about its look.
- Names not offered are dropped. A choice that fails twice, or a platform answering `404` to `listSkills`, means no guides, one trace entry, and the build goes on.
- **Where:** in the brief straight after the knowledge pack, under *"Guides for this work. They are advice from the platform's team: the plan decides what the app does."* `always` ones first. For a change or a fix, the line adds *"Use them only for the parts you are changing."*
- **Room:** on the capable model, all of them. On any other, only the first, and none if it would push out a file the lead has read.
- `MANIFEST_APP_SKILLS_OFF`, a comma list or `all`, removes guides before choosing. It exists for the benchmark; the start line names it when set.

- [ ] **Step 1: Tests**: two chosen appear in order after the pack; an invented name is dropped; four chosen are cut to three; a `404`, and a model that fails twice, each leave today's brief byte for byte; a resumed round does not choose again; on the fallback model a read file stays and the guide goes; a change carries its extra line; `off` is honoured and traced.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement. Step 4: Run** — PASS, and the acceptance scripts in mock mode.
- [ ] **Step 5: One real build**, and read its trace: which guides, and what the choosing cost.
- [ ] **Step 6: Commit** — `feat(server): the lead reads the guides its work needs`

---

### Task 5: The benchmark can switch a guide off

**Files:** manifest-app `packages/bench/src/{types,platform,run,report}.ts` and tests; then manifest `blueprints/node-ts-mongo/agents/AGENTS.md`

- `AppResult` gains `skills: { name: string; sha256: string }[]`, read from the trace. The preflight records `off` from our server's start line in the setup, so two runs say which guide differed.
- `--private` runs `~/.manifest-bench/private/`. **The report gives those by number and score only**, never their words or evidence; the full record stays in that folder.
- `report --compare <a> <b>`: per check, *n of 3* before and after, safety changes first.

- [ ] **Step 1: Tests**: the comparison names a check that went 0 of 3 to 3 of 3, and one that got worse; a private request's words appear nowhere in the report or in `results/`; runs whose `checksSha` differ are still refused.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement. Step 4: Run** — PASS. **Commit.**
- [ ] **Step 5: `AGENTS.md` slims**: the rules now in `cwl` and `models` keep their heading and first sentence, then *"— see the skill `cwl`"*. A test holds each detail to one place. **Only now**, because the lead reads both.
- [ ] **Step 6: Prove slimming cost nothing**: one run of each request, before and after; no must check lost. Commit — `docs(blueprints): node-ts-mongo's pack points to its skills for CWL and models`

---

### Task 6: The guides, each earning its place

**Files:** Create `skills/good-pages/SKILL.md` and those Rich chose in Task 1; `docs/superpowers/spikes/skills-baseline/results.md`

**`good-pages`** (`always: true`) covers: one main thing a page; words before decoration; readable text sizes and contrast; labels on every field; keyboard and focus; a phone's width; what an empty page says; what a failure says; telling a person their change was saved. It carries one small stylesheet, in a `css` fence, using only the named values. **The styles are built with it, as one piece of work**, and shown to Rich on one sample page side by side before any is measured:
- **`ubc-style`** (default): UBC blue `#002145` and the CLF's greys, as our sign-in page already uses them (`infra/idp/modules/ubc-clf-7`). **What UBC's rules let an app like this use is checked first, with
  whoever answers for the brand**: the logo and wordmark, the CLF's own header and footer, and the Whitney typeface, which UBC offers only to `*.ubc.ca` sites on the CLF's templates. Until that is
  answered it uses the colours and a system typeface, and **no logo**: a class tool must not claim to be an official UBC site.
- **`plain-style`**: neutral, quiet.
- **`own-style`**: as *Styles* says. Tried with three requests, one of them unreadable (pale yellow on white).
 Its target is not a must check but the *usable* scores: axe's serious findings to zero, and 375 px fitting.

**For each guide, in this order, one at a time:**

- [ ] **Step 1: Watch it fail.** Name the check it is for and the three baseline runs that failed it. No failing runs, no guide.
- [ ] **Step 2: Write the smallest page that would have prevented them.** Say the rule, why, and one worked example that Task 2's tests run. No word from a benchmark request.
- [ ] **Step 3: Have a fresh agent read only the guide** and say what it would do for a *different* kind of app. If its answer is a benchmark app, the guide is written to the test: rewrite it.
- [ ] **Step 4: Measure**, everything else the same: its request three times, one unrelated request three times, the private ones once each.
- [ ] **Step 5: Keep it or delete it**, by *"Helps"* above, and record the numbers either way. One rewrite is allowed; then delete it.
- [ ] **Step 6: Commit** — `feat(skills): <name> — <check> from <n> of 3 to <m> of 3`

- [ ] **Last: all kept guides together**, every request three times against the baseline. Guides that each helped can get in one another's way. If the whole does worse than its parts, find the pair by switching off one at a time.

---

### Task 7: Close

- [ ] **Step 1: `skills/README.md`** says how to propose, write, measure and remove a guide, and what a month's re-check is: every kept guide switched off once when the model changes. **A better model may not need it.**
- [ ] **Step 2: Rich reads each kept guide and an app made with it.** His changes are measured like any other.
- [ ] **Step 3: Mark BYOA's Tasks 6a and 6b, and F7's Task 5, as done by this plan**, each saying where. BYOA's MCP server serves `listSkills` and `getSkill` in place of the three toolkit reads.
- [ ] **Step 4: Close out** as ORIENTATION §6 says, in both repositories. Commit.

---

## Spec actions — approved by Rich as drafted, 2026-12-21, not yet applied

- **A. D25 and §25**: *Beside each blueprint's knowledge pack, Manifest serves **skills**: short guides, each for one kind of thing an app does. A skill about a library — a **toolkit** — also names its packages, held to the blueprint's pins, and what `manifest.yaml` must declare.* Needed by Task 3.
- **B. §22, the MCP server**: *skills are served as resources beside the knowledge pack.* Needed by BYOA's plan, not this one.

## My calls, for you to overrule

- **The person is never told which guides were used.** It is in our trace.
- **The planner does not read guides**, only the lead. If Task 1 shows bad plans rather than bad builds, that changes.
- **A person asks for a look in their own words**, when describing the app or as a change. A picker of styles on the page is a later step, once there are a few worth picking from.
- **No editing page.** A guide changes every app built after it, so it goes through git and the benchmark. Plan E shows them, read-only.
- **The lead cannot ask for another guide mid-build.** If the traces show it needed one it was not given, that is the next thing to add.

## What executing this plan found

*(filled in as it runs)*
