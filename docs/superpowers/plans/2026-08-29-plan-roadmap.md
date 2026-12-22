# Manifest — Plan Roadmap

**Spec:** [`docs/superpowers/specs/2026-08-29-manifest-platform-design.md`](../specs/2026-08-29-manifest-platform-design.md)
**Spike briefs:** [`2026-08-29-phase-0-spike-briefs.md`](./2026-08-29-phase-0-spike-briefs.md)
**Date:** 2026-08-29
**Status:** toolchain decisions await sign-off; everything else agreed

---

## What this document is

The spec is the architecture for Phases 0–5 and says so on its first page. This is
the layer between it and the implementation plans: **which plans exist, in what
order, what each one has to demonstrate, and the six things §17's phasing does not
account for** — plus one §3 constraint, C6, that turns out to be miscalibrated and
needs rewording.

It is not itself a plan. No code appears here.

### What was validated

`manifest-phases.html` is a faithful plain-language rendering of §17 — spike
ordering, the 1a/1b/1c split, and the four sequencing defences all match the spec.
There is nothing to reconcile between the two documents. The six gaps below are
disagreements with **both**, not between them.

Three of §17's sequencing arguments were checked and stand as written:

- **Security lands in 1a, not spread through the middle.** §3.5's framing —
  Manifest is a containment system that happens to deploy — means containment has to
  be true before anything runs. Retrofitting per-app networks and egress policy after
  services and routing exist is the rework the rest of the document avoids.
- **The blueprint descriptor cannot wait.** D30's argument is correct and is the
  reason gap 2 below moves it *earlier* still.
- **The console comes before the real front-end.** D22's import rule converts "is
  the API complete?" from an opinion into a build failure, and finding the gaps in
  month two rather than month eight is worth the console's cost several times over.

---

**New here?** Read [`../ORIENTATION.md`](../ORIENTATION.md) first — what Manifest is,
what has been established, what this machine will do to you, and the plan queue. This
file is the *status* record; that one is the durable briefing.

## Spike status — the ledger plan authors read

Kept here rather than in a handoff note, because handoffs are rewritten and this is
what tells you whether a plan's blocking condition has cleared. **Update this row
when a findings note lands** — it is step 3 of the close-out checklist in
[`../ORIENTATION.md`](../ORIENTATION.md) §6, which also lists the other documents that
state status and go stale. (That checklist used to live in `HANDOFF-2026-08-30.md`,
which is superseded; the pointer moved on 2026-09-04.)

| Spike | Status | Answer, in one line | Unblocked |
|---|---|---|---|
| **S7** | ✅ **done** 2026-08-29 (~1.5 h of 3 days) | **Yes** — split-horizon DNS works via two dnsmasq processes. **The zone changed to `*.manifest.internal`**: Laravel Valet owns `.test` plus ports 53/80/443 on UBC developers' machines. | **P1** in full; P3's routing |
| **S2** | ✅ **done** 2026-08-29 (~0.5 h of 2 days) | **Yes** — one `INSERT` registers a working SP, no reload, no restart, no cache TTL. Manifest writes no PHP. Attribute release needs `core:AttributeLimit` *and* registration-time validation, or it fails open. | **P4 (1b)**'s shape; P2's IdP metadata schema |
| **S1** | ✅ **done** 2026-08-30 (~2 h of 3 days) | **Yes** — bare repo → routed healthy container with a bound database, and **§11's `Driver` interface needed no revision**. Rootless BuildKit works, but not via buildx's own driver. | **P3**; **P2 Tasks 9+** |
| **S3** | ✅ **done** 2026-08-30 (~2 h of 2 days) | **Yes** — every mechanism §10 assumes works and `ubc-genai-toolkit` needs no change, but **three defaults are wrong**: keys need `allowed_routes` (one port serves admin *and* proxy, and an app key can mint a child that outlives it), `embed()` needs `encoding_format: 'float'` (192 zeros instead of 768 floats, silently), and the LiteLLM `user` must be namespaced per app (end-user budgets are global). | **P4 (1b)** |
| **S6** | ✅ **done** 2026-09-07 (as P3 Task 18) | **Every probe denied, every denial paired with a positive control, and one result better than the spec.** §21's divergence 8 no longer holds as written: the developer's machine is not merely policed but **unroutable** from an app network, because P3 Task 4 makes those networks `--internal`. Isolation measured as `container`; **whether that suffices for SANDBOXES is left to S5**, since these probes ran against a staging app. The matrix is a permanent test tier (`s6.docker.test.ts`), not a report. | Phase 3 |
| **S4** | ⬜ deferred — **PLACED 2026-10-03 as A2's Task 1** ([`2026-10-03-hibernation.md`](./2026-10-03-hibernation.md); Rich, *"Build hibernation in Plan A"*) | Wake-on-request. | A2 |
| **S5** | ⬜ deferred — before Phase 3, after S6 | An agent inside a sandbox. | Phase 3 |

**Every spike blocking Phase 1a is now done, and S6 has since run as P3's acceptance
exercise.** Five of seven have reported. The remaining two are deliberately later:
**S5** after S6, and **S4** before Phase 4. **Nothing is waiting on a spike.**

### Controls probed outside a spike

The house rule is that **no plan may contain a step standing in for a spike result.**
S1's *Open questions* left two controls to P3 that a task must not merely assume, so
they were probed before P3 was written rather than discovered inside it.

| Probe | Status | Answer, in one line | Unblocked |
|---|---|---|---|
| **S1's two open controls** | ✅ **done** 2026-08-31 (~1 h 25 m of a 2 h timebox) | **Both work, and `registry:2` needs no design change.** A push token scoped to one repository path is enforceable with a JWT the control plane signs, and the negative control holds through `docker push` **and** rootless BuildKit. The builder's bounds are three mechanisms rather than one: **BuildKit has no build timeout at all**, and **`--storage-opt size=` is accepted, recorded in `HostConfig`, and silently does nothing** on Docker Desktop. | **P3** Tasks 9 and 10 |

| **P4's six** | ✅ **done 2026-09-07** (~1 h, before P4a was written) | **Four live defects and two version facts.** The Manifest IdP **could not issue an assertion at all** — no `saml20-idp-hosted.php`, empty `cert/`, metadata **500** — with `make verify` 34/0 throughout. `core:AttributeLimit` was unconfigured, so attribute release **failed open**. `authsources.php` used an OID `passport-ubcshib` does not map, so `ubcEduCwlPuid` was unreadable. **`MONGODB_DB_NAME` was never injected**, so every app wrote to a database called `app` while two Docker tests set it themselves and passed. Then: `ubc-genai-toolkit-llm@0.7.0` reproduces all three S3 findings, and **the toolkit cannot be forced through the egress proxy** — `http_proxy`, undici's global dispatcher and a patched `http.globalAgent` all bypassed, because the OpenAI SDK supplies its own `agentkeepalive` agent. | **P4a** Tasks 1, 2, 10, 11; **P4b**'s AI wiring and its LiteLLM route |

[`../spikes/S1-controls-settled.md`](../spikes/S1-controls-settled.md). The disk-quota
finding is a second `enforcesUserNamespaceRemapping`-shaped gap, and P3 reports it
through `capabilities()` for the same reason: declare it, do not imply it.

**P4's six are written up in P4a itself**, in its *Findings this plan is built from*,
rather than in a findings note — they were measurements against the running platform
rather than a spike, and the four defects are fixed by the tasks they motivated. The
pattern is the same one this section exists for: **probe first, then write the task**.

Findings notes live in `docs/superpowers/spikes/`. All spec changes each spike
implied have already been applied to
[`2026-08-29-manifest-platform-design.md`](../specs/2026-08-29-manifest-platform-design.md),
so **the spec is current and outranks the spike briefs**, which are deliberately
left as a record of what was originally asked.

### Spec actions raised by A1 (production instances by audience) and placed with it — F16(b) ✅ APPLIED 2026-10-13 (sitting 1); A ✅ APPLIED 2026-10-13 (sitting 3, `49b9a83`); B ✅ APPLIED 2026-10-13 (sitting 4, `3d57fc3`)

The words are [the A1 plan's *Spec actions*](./2026-10-03-production-instances.md), and F16(b)'s are Rich's own.

- **F16(b) — §13's first-launch row: a change to a registration UBC holds in force does not block a FIRST launch.** Raised by the
  FE-46/47/5 plan's sitting 4 (its F16); **DECIDED (b) by Rich 2026-10-09 11:24** (*"go with your recommendations on all five"*, through
  `manifest-coord`, `6a4ae2a`), placed with A1. **APPLIED 2026-10-13 by A1's sitting 1** (`manifest-a1-s1`, in the second coordinated run):
  §13's row `` `IamRegistration` is `active` `` now reads *"UBC IAM's registration is in force (recorded `active`, not lapsed since) and
  covers the release; a change asked for or filed does not unregister it"* — his words exactly; Owner and Blocking unchanged. **Shared
  pages: all four checked, none restates the predicate — unchanged** (D19's card says *"tracks them until they are approved"*; the
  schematic's mock checklist says the registration is *"ready to send"*). **BUILT 2026-10-13 by A1's sitting 2** (Rich, 2026-10-13 16:01,
  answer 3, `c0f969e`; `manifest-a1-s2`): `launch/readiness.ts`'s `iamItem` → `registrationInForce(row)` (`3bcb269`), and the mock's
  `iamItem` with a new stage `MANIFEST_MOCK_RECORDS=change-before-launch` (`0c7a2a3`, its notice to the front end through
  `manifest-coord3`); **`make demo-launch`'s step 8 is its witness through the edge** — a change sent before the first launch, and the
  launch going ahead (driver 1, every check passed).
- **§21's *Gates that cannot exist offline* — the same gate's label. APPLIED under Rich's 2026-10-13 permission (answer 9, `c0f969e`),
  judged minor by `manifest-coord3` — for his review.** Raised by A1's sitting 1 beside F16(b): the table named the gate
  `` `IamRegistration` active (§9) ``, now `` `IamRegistration` in force (§9) `` — the object-name style of its next row
  (`` `PrivacyAssessment` approved ``) and the code's `registrationInForce`. It changes no decision, security property or meaning: the label
  names the row F16(b) reworded. Shared pages: none restates the label (the schematic's *"recorded as an override"* names no state) —
  unchanged. Its own commit, so it reverts alone.
- **A — §11 and §12: the driver runs a set of instances per hostname; a production instance that exits is replaced; `X-Manifest-Instance`
  names the instance that answered.** **APPROVED as drafted by Rich 2026-10-13 16:01** (answer 4, `c0f969e`). **APPLIED 2026-10-13 by A1's
  sitting 3** (`49b9a83`) — **by Rich himself, at ~18:40, from `manifest-a1-s3`'s staged script** (nine exact replacements, each asserted to
  match once), after the classifier refused that session's own edit `[Modify Shared Resources]`; the diff read back is the nine and
  nothing else. **Shared pages: all four checked, none restates the driver interface, a one-instance redeploy or the header — unchanged.**
  Built by the same sitting's Task 4 (`a991345`).
- **A — §11 and §12, the driver runs a set per hostname, and a member that exits is replaced. APPROVED AS DRAFTED** (Rich, 2026-10-13
  ~15:57, answer 4, `c0f969e`). **Sitting 3 applies it before Task 4**, its shared pages swept (`manifest-schematic.html`,
  `manifest-decisions.html` D29 — check).
- **B — §24, the instance counts as built. APPROVED AS DRAFTED** (Rich, 2026-10-13 ~16:00, answer 5, `c0f969e`). **APPLIED 2026-10-13
  by A1's sitting 4** (`3d57fc3`) — **applied AND committed by Rich himself, from `manifest-a1-s4`'s staged scripts** (one exact
  replacement, asserted to match once; a guarded commit), after the classifier refused that session's run of the edit and then its
  `git commit` of it `[Modify Shared Resources]`; the diff read back is the one paragraph (+6 −0). **Shared pages:**
  `manifest-schematic.html`'s audience table said *"Three or more copies"* for a large course — swept to *"Three copies — the third is
  capacity in reserve…"* (`6eb15e0`, Rich's, from a staged script: the session's own Edit of the page was followed by an `[Auto-Mode
  Bypass]` refusal and reverted); D29 states no count and the stories' *"two copies"* / *"several copies"* agree — unchanged. Built by
  the same sitting's Task 5 (`163f42c`).

### Spec actions raised by the faculty front-end's FE-46, FE-47 and FE-5 (confirmed by Rich 2026-10-01) — THREE DRAFTED 2026-10-01, OVERNIGHT; ✅ WORDS APPROVED BY RICH 2026-10-03, WITH THE RECOMMENDED CHOICES, AND ✅ ALL THREE APPLIED THE SAME DAY

**Where the words are.** [`2026-10-01-fe46-fe47-fe5-spec-actions.md`](./2026-10-01-fe46-fe47-fe5-spec-actions.md) gives, for each, the
current text, the proposed text, its options and a recommendation, all checked against the code at `df62a72`.

**Who drafted them.** `manifest-9f`, a session for documents only. The faculty front-end's overnight coordinator delegated the drafting
to it, because the planning session had ended.

**What Rich decides.** **None is applied until he has read the words**, and where they go in the plan order is his. The draft recommended
a small plan of their own, after the launch path and before *faculty-ready*. **PLACED 2026-10-02: AFTER *faculty-ready*** (Rich, at its
sitting 1's open: *"After faculty-ready"*), before FE-32. **THE WORDS APPROVED 2026-10-03, ~12:45 PDT** (*"I agree with all of your
recommendations"* — [`../2026-09-30-decisions.md`](../2026-09-30-decisions.md), that section; `manifest-94`): all three as drafted, with FE-46's
(i) yes, the team may hand a send back, and (ii) yes, every gap answered; FE-47's (a), `active → sent` with `sent_from: active`. **✅ All three
APPLIED the same day, ~13:05 PDT** (`manifest-94`), the shared pages swept; **their plan WRITTEN AND APPROVED the same afternoon** (`manifest-c7`; [`2026-10-03-fe46-fe47-fe5.md`](./2026-10-03-fe46-fe47-fe5.md), its section below). **FE-53** (the front-end's m130: the asking token's `expiresAt` on
`pending_action.created`; additive, no spec action) is confirmed the same morning and **goes into their plan, with FE-5**.

1. **§6, §9, §13, §21, §26, §27 and D24: FE-46.** The owner sends each launch record to the Manifest team (LTIC), which submits it to
   UBC. The team is emailed on each send and on each sign-off request, and the assessment's gaps are answered.
   - **The design:**
     - a state `sent`, between `draft` and `submitted`, which keeps its meaning, *with UBC*;
     - a column `sent_from`;
     - the platform's first email, to one configured address, carrying nothing a person wrote.
   - **Two choices inside it, each recommended yes:**
     - may the team hand a send back;
     - must every gap be answered.
2. **§6, §9, §13 and §26: FE-47.** From `active`, the owner asks for a change to a live registration, through the team. Rich
   chooses:
   - **(a), recommended:** `sent`, with `sent_from: active`. This is the pattern of Spec action 10 (the launch path plan's list,
     below).
   - **(a′):** a state of its own, `change_sent`.
3. **§6 and D24: FE-5.** A pending action says what it would do, and to what. `payload` gains the specific object, taken from the
   request and never a secret.

**Shared pages each names.** `manifest-decisions.html`'s D19 and D24, and `manifest-phases.html`'s stage 2. The schematic and the
stories are to be checked.

**Found while drafting:** a defect in today's code, by reading only. A launched app's lapsed registration that is sent again reads as
registered. It is in the launch path plan's last *After sitting 10's close*, for that plan's sitting 12 to measure.

### Spec action raised by the interface design brief — ✅ APPROVED BY RICH AND APPLIED 2026-09-27

**§26's *Scope*, one paragraph** ([the brief's §13](./2026-09-19-interface-design-brief.md), which carries the
wording). Raised 2026-09-19, when Rich decided that both the faculty product and the admin console get real design
effort; applied 2026-09-27 at the opening of the admin console's design session (*"Apply the spec action, and go live
with admin-ui"*). *"Rudimentary and deliberately so… not a product surface, and it inherits `console/`'s quality bar"*
became a paragraph saying the console shares the faculty product's vocabulary, shows its reader the infrastructure C3
hides, and does **not** inherit `console/`'s plain bar — which stays with §22, unchanged, because it is what keeps the
reference console a reliable proof that the API is complete. D31, §26's queue table and its non-repudiation rule are
untouched. **Shared pages checked:** `manifest-schematic.html` §10 restated the old sentence and moved with it;
`manifest-phases.html` (*"The admin dashboard arrives, built around its queue"*), `manifest-decisions.html` (D31) and
`manifest-stories.html` say nothing about the console's quality and did not move. **P11 is where the console is
built** (the Phase 2 table below); its design session's first finding — that §26's non-repudiation rule is not built:
no administrator's reason is required anywhere, and who acted is only half-recorded — is ORIENTATION §8's
newest open question. **The console's design: [`2026-09-27-admin-console-design.md`](../2026-09-27-admin-console-design.md)
— written 2026-09-27 and drawn as a clickable mockup the same day; no plan, by Rich's choice.**

### Spec actions raised by the launch path plan — SEVEN DRAFTED 2026-09-29, AN EIGHTH BY SITTING 4a (2026-09-30); ✅ **7 APPLIED 2026-09-29** at Rich's *"apply 7"*; ✅ **6 DECIDED, option (a)**, 2026-09-29 after sitting 3's close (*"(a) is good"*), and ✅ **APPLIED by sitting 4** the same night, before Task 6; ✅ **1 AND 2 APPLIED 2026-09-30**, as worded, at sitting 5's open; 3–5 wait for him; **8 — who may run D21's rehearsal, and what it leaves serving — RE-ASKED** (its premise, as put to him, was wrong) — ✅ **DECIDED 2026-09-30: (b) AND (c) TOGETHER, AND APPLIED AT RICH'S WORD THE SAME DAY** (*"apply 8"*) — ✅ **AND 3, 4, 5 AND A NEW 9 DECIDED AND APPLIED 2026-09-30** by the planning session `manifest-00` at Rich's word (`844605b`; his words in [`../2026-09-30-decisions.md`](../2026-09-30-decisions.md)): 3 and 5 option (a) as worded; 4 option (a) with two consequential edits and the PIA number in the package; **9 — UBC's order, the privacy assessment, then the staging registration, then production's, the owner's *"I've sent it"* gated in it** (§9 three times, §13; shared pages: the schematic, the stories, decisions D19, phases stage 2). **Every spec action of the launch path plan is now applied** — **and a TENTH, §6's `IamRegistration.change_requested_from`, DRAFTED 2026-10-01 by sitting 8 from Rich's decision (a) on `change_requested`, ✅ APPLIED THE SAME MORNING AT HIS WORD** (*"(a) Apply as worded"*); shared pages checked, unchanged. **Every spec action of the plan is applied, and since sitting 9 (`a1d4baa`, 2026-10-01) the code has caught up with 10 and 5.**

The words are the plan's *Spec actions* ([`2026-09-29-launch-path.md`](./2026-09-29-launch-path.md)). **7 — who may build (the faculty
front-end's FE-39)**: relayed by its session as Rich's decision, then confirmed by him with three answers (*"1. YEs, PUID 2. YEs keep but
no new. 3. literally just those with 'faculty' as their affiliation"*). Applied as four edits — §9 (the control plane asks for
`eduPersonAffiliation`; only `faculty`, or an administrator, may start a project or an intake session or be added to one), §6 (`User.
affiliations`), §13 (*Who may build* heads *Roles*), §20 (administrators may be named by a setting of PUIDs, authoritative when set,
audited). One consequential phrase is beyond them: §13's *collaborator* no longer says *"TA"*. **Shared pages:** `manifest-schematic.html`'s
*Signing in* step; the other three checked and unchanged. **6 — the fallback's *"fails"*** (FE-34): APPLIED by sitting 4 to §7's
*Its fallback is the on-premise model*, exactly as worded (option (a), Branch G's words; the plan's bold, a diff marker, dropped). Shared
pages: `manifest-schematic.html`'s *"when that provider cannot be reached … the platform's own on-premise model answers in its place"*
DOES restate the fallback (the plan's *"none restates"* was wrong) and stays true under (a), so it is unchanged; the other three carry
none. **1 and 2** — §7's narrowing and the member rule — ✅ **APPLIED 2026-09-30 as worded** (Rich, 2026-09-30, at sitting 5's open, reading each proposed text: *"Apply as worded"*, for each), to §7 and to
§10, §6 and §20, with `manifest-decisions.html`'s D24 (a removed person takes their agents' access with them); D17 checked, unchanged;
the schematic, phases and stories describe neither. **3–5** — the staging kind and the owner's submission, D19's package and the
sign-off request — wait for Rich, each before its sitting.
**8 — who may run D21's rehearsal, and what it leaves serving** (drafted by sitting 4a, 2026-09-30, after its Task 6b built
`launch:rehearse` for the owner, a collaborator and an administrator, person-only — Rich's (a) to *"may a token run it too?"*): the
whole-branch review found the rehearsal leaves the UNAPPROVED candidate on production's PUBLIC listener until the launch, which the
question put to him had denied (*"so nothing is public"*). Re-asked with four options — accept; step-up; **the rehearsal retires its
production instance once its sign-in is recorded (recommended)**; back to an administrator alone — and D24's person-only sentence and
§20's token row in the words. `fa02bbc` stands meanwhile; no shared page moves until it is applied. **✅ DECIDED by Rich, 2026-09-30,
after 4a's close — (b) and (c) together** (*"b and c together, in its own small sitting after 5"*): a step-up before a rehearsal,
and the rehearsal takes its production instance down before it records. **Task 6c, sitting 5b, after 5 and before 5a.** Its combined
words (the plan's Spec action 8, at its end — two phrases changed from the draft) **APPLIED at his word the same day** (*"apply 8"*):
D24, §20 twice and §9; `manifest-decisions.html`'s D24 and D21 and `manifest-schematic.html`'s rehearsal line; phases and stories
checked, unchanged. **The spec runs ahead of the code until Task 6c.**

### Spec actions raised by the front-end enablement plan — FOUR DRAFTED 2026-09-27, OVERNIGHT; ✅ **ALL FOUR DECIDED (a) AND APPLIED 2026-09-27**, before sitting 2 (`1d1afd7`) — **and 5, 6 and 7 applied the same day; 8, the capable model's fallback, DRAFTED 2026-09-28 by sitting 9a, approved (a) and APPLIED at its close; 9, §8's SP key in every environment (the faculty front-end's FE-37), DRAFTED by sitting 11 and approved (a) and APPLIED the same evening (`d82b3a2`); and 10, the building agent's models as a platform setting (FE-35 and FE-36), DRAFTED at sitting 11's close from Rich's words, approved (a) WITH its safeguard and APPLIED (`d9a1fa1`)**

Each carries its exact wording, its options and a recommendation in [the plan's *Spec actions*](./2026-09-27-front-end-enablement.md); each was needed before the sitting that builds it (4 before sitting 5, 2 before 6, 1 before 7, 3 before 8). **Rich approved all four at once on 2026-09-27, after sitting 1, each explained to him in plain language — *"I am happy to go with all of your recommendations"* — and they were applied the same day in the plan's words**, with two consequential words the plan's *Spec actions* header names (D24's *"either"* → *"any of them"*; §12's one-origin sentence names both):

1. **D2, D8, §6, §10, §15, §17, §20 and D24 — an agent outside a sandbox is issued a model key, charged to the person it works for.** Rich chose the direction (option (b)) on 2026-09-27; the words, and the models' rule (recommended: D17's for the project, production as a floor), are his to approve. ✅ **(a), APPLIED.**
2. **§21, §20 and §9 — the faculty front-end's origin is `app`, and Manifest signs a person in on either of its origins** (one SP entity, one assertion-consumer URL per origin, if the plan's Task 1 measures SimpleSAMLphp honouring it — `[M3]` did). ✅ **(a), APPLIED.**
3. **§11 (new), §6, §13, §20, §22 (D23.9) and D24 — ending an app: archive, restore and delete** — person-only with step-up; delete only for a project that never launched, leaving a tombstone the append-only audit trail requires. ✅ **(a), APPLIED — the sixth edit as drafted (synchronous, a second exception to D23.9), not option (e)'s `202`.**
4. **§6 and §9 — a project's name, and a person's CWL login name** (`uid` asked of the IdP; a colleague added by CWL login or email). ✅ **(a), APPLIED.**
5. **D2, D8, §6, §10, §17, §20 and §26 — an INTAKE key before a project exists, paid by the platform** (FE-1; Rich approved it in principle 2026-09-27 in the front-end's session). ✅ **DRAFTED by sitting 6 (nine edits; a table of its own, `IntakeSession`); approved by Rich as drafted, option (a), in sitting 7's first message and APPLIED 2026-09-27 (`25e7445`).**
6. **D6, D16, D21, §3.5, §5, §8, §9, §11, §13, §14, §15, §16, §19, §20 and §21 — staging is UBC's real staging world** (FE-24; Rich, 2026-09-27). ✅ **DRAFTED by sitting 6 (twenty-two edits and the four shared pages); approved as drafted, option (a), and APPLIED 2026-09-27 (`25e7445`); its code in sitting 10.**
7. **§7, §21 and §26 — the capable model: one logical name, `default-chat-large`, whose provider is a platform setting** (Rich,
   2026-09-27, at sitting 8's close: *"an option to set the capable model … for now it can use OpenAI's models"*, at `internal`).
   **DRAFTED at sitting 8's close (three edits).** ✅ **Approved by Rich as drafted, option (a), and APPLIED the same evening
   (`959af7f`)** — with his OpenAI key in his `.env` and a yes, in advance, for Task 12a's live steps. Shared page:
   `manifest-schematic.html`'s *What a laptop cannot prove*; `manifest-decisions.html` names no models, so D17's card stands.
8. **§7, §21 and §26 — the capable model's FALLBACK: the on-premise model, named by its catalogue name** (Rich, 2026-09-28, at
   sitting 9a: *"The fallback really should be the on-prem models"* — Pickerel at UBC, Ollama on the laptop; asked, a CATALOGUE name,
   and its own sitting, 9b). **DRAFTED by sitting 9a (three edits), from its measurements of LiteLLM 1.98.0's `/fallback`** — which
   answers the capable model's name with the fallback when the provider fails (the network off included), charges the same key at
   the fallback's price, and does NOT check the key's model list first, so the platform enforces the fallback's classification.
   *Options:* (a) `default-chat-onprem` by default (recommended), (a′) `default-chat`, (b) no fallback. ✅ **Approved by Rich as
   drafted, option (a), at 9a's close, and APPLIED the same day** — BUILT by sitting 9b (Task 12b, `28d76da`, 2026-09-28). Shared page:
   `manifest-schematic.html`'s *What a laptop cannot prove* (the on-premise model answers the capable model's name offline).
9. **§8 — `SAML_PRIVATE_KEY_PATH` is required in every environment, the sandbox's included** (the faculty front-end's FE-37). While
   sitting 11 was paused, the front-end's session changed the code at Rich's word (`c4e10cc`): every app's row in the Manifest IdP
   requires a signed AuthnRequest, and a sandbox app had no key to sign with, so no draft app could sign in. §8's row still said
   *staging, production* and *"Optional in sandbox"*; §9 already mints a keypair per app AND environment. *Options:* (a) the row reads
   `all` (recommended); (b) keep the spec and let sandbox rows accept an unsigned AuthnRequest (weaker, and undoes a working fix);
   not now. ✅ **Approved by Rich as drafted, option (a), and APPLIED the same evening** (`d82b3a2`). No shared page restates the row.
10. **§7, §10 and §26 — the agent that BUILDS an app is governed by a platform setting** (the faculty front-end's FE-35 and FE-36; Rich,
   2026-09-28, at sitting 11's close: *"It's okay to use the larger models to BUILD the app, but if the app needs AI, then we should
   switch to use the on-prem model for the AI within the created app … Can we perhaps make this a setting?"*). The capable model is
   allowed on a `confidential` project's agent sessions by default, or on-premise only; the app's own AI stays on-premise either way;
   **and, the safeguard, a `confidential` project's tokens are refused staging's and production's Incident log tails while it is**.
   *Options:* (a) with the safeguard (recommended); (a′) without; not yet. ✅ **Approved by Rich as drafted, option (a), and APPLIED
   the same evening** (`d9a1fa1`) — with `qwen3.8:27b` as the laptop's on-premise model (the on-premise names only) and a new sitting,
   **11a (Task 14a), before the acceptance**, to build it. Shared pages: `manifest-schematic.html`'s capable-model passage and
   `manifest-decisions.html`'s D17.

**Shared pages swept:** `manifest-decisions.html` D2, D8 and D24 (the build loop gains the model session; the person-only sentence two → three); `manifest-phases.html` stage 2; `manifest-schematic.html` *The other way in* (the few actions that always need a person, switching an app off or deleting one among them); `manifest-stories.html` checked and unchanged. `docs/external-track.md` (Manifest's own registration: a second assertion-consumer URL, and `uid`) is the plan's Task 8's sweep.

### Spec actions raised by the authoring API plan — THREE DRAFTED 2026-09-25 AND A FOURTH 2026-09-26; ✅ **ALL FOUR DECIDED (a) AND APPLIED 2026-09-26** — 2 and 4 during the plan, 1 and 3 at its sitting 10's opening (`1d42c80`)

Written in [the authoring API plan's *Spec actions*](./2026-09-25-authoring-api.md), each with the current text, the proposed text and its options. **None is applied until Rich has read the words.**

1. **§14 — a bounded read of a running app's recent output, for sandbox and staging only** (Rich asked for it on 2026-09-25: *"spec action now, later plan"*). §14's *"Live tailing … is not v1"* stays for production; sandbox and staging serve test users only (D6), so a member or a token with the capability may read the last lines of an instance's output — bounded, on request, never streamed, redacted as `Incident.log_tail` is. **Its own plan**, placement Rich's (the plan recommends directly after the authoring API). ✅ **DECIDED BY RICH AT THE OPENING OF THE PLAN'S SITTING 10 — OPTION (a), AS PROPOSED — AND APPLIED 2026-09-26 IN THE PLAN'S WORDING (`1d42c80`)**: §14 gains *"A bounded read of an instance's recent output is — in sandbox and staging only…"*, production's Incident `log_tail` staying the only window onto it. **Its plan is placed NEXT** — after the authoring API, ahead of the vulnerability database in the console (Rich, 2026-09-26).
2. **§20 and D24 — a production secret's value is set only in an interactive session with step-up**; a token may set sandbox and staging values. Three edits (the credential table, the step-up bullet, D24's rationale). ✅ **DECIDED BY RICH AT THE CLOSE OF THE PLAN'S SITTING 4 — OPTION (a), AS PROPOSED — AND APPLIED 2026-09-26, IN THE PLAN'S WORDING**: the delegated token's *Carries* cell gains *"set the values of its app's declared secrets for sandbox and staging,"*; the step-up bullet gains *"plus setting the value of a production secret, which only an interactive session may do at all, because it is what a live app presents to a real service,"* and *"Setting a production secret is step-up-guarded and session-only without being one of D24's four: a token is refused it outright, as it is refused project creation."*; D24's rationale gains *"set its app's sandbox and staging secrets,"*. **Shared HTML pages swept:** `manifest-decisions.html`'s D24 restates both halves; the other three state nothing about what a token may set. Rejected: (b) a token sets any environment's; (c) production joins D24's privileged set.
3. **§17 and §22 — the authoring slice in Phase 2, and the API's own documentation served by the API** (D23 principle 4). Two rows of §17 and one clause of §22. ✅ **DECIDED BY RICH AT THE OPENING OF THE PLAN'S SITTING 10 — OPTION (a), AS PROPOSED — AND APPLIED 2026-09-26 IN THE PLAN'S WORDING (`1d42c80`)**: Phase 2's deliverable ends *"…and the authoring slice of the API — a project's files listed, read and committed, its history, and its app secrets' values, with the API's own documentation served beside it (§22)"*; Phase 3's front-end line says the project *"began against Phase 2's authoring slice"*; D23 principle 4 gains the API's own documentation served the same way. `manifest-phases.html` and `manifest-decisions.html` restate it.
4. **§7 — the per-user AI budget says what §10 already decided** (drafted 2026-09-26, after sitting 6; Rich chose the option the same evening). §10 says `ai.budget.per_user_monthly_usd` is validated and not enforced before Phase 4; §7's schema line gains that as a comment, and §7's *Validation* list a bullet — the value refused above the project's AI quota, as §10 claims and nothing yet checks, and a validation warning that it binds no one. ✅ **DECIDED BY RICH 2026-09-26: (a), AS WORDED — APPLIED THE SAME EVENING.** Built in the plan's Task 12. The shared HTML pages were checked: none mentions a per-person limit — `manifest-decisions.html`'s D8 says spending is TRACKED per person, and `manifest-stories.html` that costs are VISIBLE per student, both still true — so none moved.

### Spec actions raised by the chat-model switch — ✅ BOTH APPROVED BY RICH AND APPLIED 2026-09-24, IN THE WORDING BELOW

*Approved in substance, then applied only after Rich read the exact wording below and said yes — the same afternoon they were raised.*

**Why they exist.** On 2026-09-24 Rich switched the chat model to `qwen3.5:4b`, a thinking model, run with thinking OFF, and then asked for the two things below. The config, the tests and the measurements are committed (`be7042e`, `36c7e92`); the D5 plan's sitting 1 record, *After the sitting*, and `spikes/d5-baseline/` have the numbers. **No shared HTML page restates §7's catalogue or §21's thinking-model sentence** (checked: no `default-chat`, `max_classification`, `logical model` or `thinking` in `specs/*.html`), so none moves.

**A — §7 *Logical model names* and *Classification gates model routing (D17)*: the `-reasoning` names.** In *Logical model names*, after its first paragraph (*"…no redeploys, no faculty involvement."*), add:

> **A logical name also fixes whether the model reasons.** A `-reasoning` name is the same model with thinking on; every other chat name has thinking off, pinned in its mapping so that no request can turn it back on. An app chooses reasoning by declaring a `-reasoning` name in `ai.models` — a sensitive field, so on a launched app an administrator sees the choice — never by a request parameter. A request to a `-reasoning` name may carry `reasoning_effort`; where the model behind the name has no levels, every level means *on*. What an app accepts by choosing one: its answer arrives only after the model has finished thinking, the toolkit shows none of the reasoning, and a token limit spent on thinking answers empty.

In *Classification gates model routing (D17)*, the catalogue block becomes:

```
default-chat-onprem              max_classification: confidential
default-chat                     max_classification: internal      # may route off-prem
default-chat-onprem-reasoning    max_classification: confidential
default-chat-reasoning           max_classification: internal      # may route off-prem
default-embed                    max_classification: internal
```

**B — §21 *What offline AI does and does not prove*: "must stream content", not "must be non-thinking".** Its first sentence's *"A 7–8B model"* becomes *"A 4–8B model"*. The paragraph beginning *"**The local chat model must be a non-thinking model**"* is replaced by:

> **The local chat model must stream content**, and `make seed` pulls one deliberately rather than inheriting whatever the developer has in Ollama. It may be a non-thinking model, or a thinking model whose mapping switches thinking off with Ollama's own `think: false`, which a request cannot override the way it overrides `reasoning_effort`. A thinking model with thinking on streams its reasoning as `reasoning_content` deltas, which the toolkit's stream callback discards, so the console receives **zero chunks, an empty string and no error**. S3 measured 1,677 reasoning frames and zero content frames from a 4B thinking model asked to count to five, and the same model measured 0 content frames in 260 on 2026-09-24 before its mapping switched thinking off. `make verify` therefore asserts that a *streamed* completion through `default-chat` returns non-empty content, not merely that a completion succeeds, and the AI-path regression tier (§16) asserts that a request asking for reasoning cannot change that. The `-reasoning` names (§7) are the deliberate exception.

*It also corrects a fact:* the sentence it replaces says `make doctor` makes that assertion; the check is `make verify`'s (`scripts/verify.sh:445-455`, *a streamed completion returns non-empty content*).

### Spec actions raised by the D5 plan — ✅ ALL THREE APPROVED AND APPLIED 2026-09-24, AND ITS FOLLOW-UP (§19's row) APPLIED 2026-09-25

Written in [the D5 plan's *Spec actions*](./2026-09-24-d5-github-source-driver.md), each with its exact wording. **Rich answered all three on 2026-09-24, the day the plan was written, and said to apply them. They are APPLIED in the wording he read**: 1 as option (a), 2 as written, and 3 *"unless the conformance run says otherwise"*. **No shared HTML page restates §20's git-driver bullets or §21's inventory** (checked: `manifest-decisions.html`'s D5 card is the only related text, and it is still true), so none moved. **Found while applying:** action 1's wording points at §19 for the production GitHub organisation, and §19 has no such row. A one-row addition is raised with Rich (ORIENTATION §8, *Open*), not applied. The external track gained item 10, which is what option (a) makes UBC's.
1. **§20 *Git driver* bullet 4 — Rich's decision, from two options.** *"A detected secret blocks the push"* cannot hold on GitHub.com, which runs no custom pre-receive hooks. The recommended wording says what each path does: Manifest blocks every push it makes and every push to driver 1, and FINDS every commit pushed straight to GitHub, raising an Event and refusing to build it. Blocking a direct push becomes GitHub's push protection on UBC's organisation, an external-track item. The alternative keeps the sentence and requires GitHub Secret Protection (paid, per committer) as a precondition of driver 2.
2. **§21 *Platform inventory*** — one row for the opt-in GitHub fake on 7110, and one sentence.
3. **§20 *Git driver* bullet 1** — the one installation token that cannot be scoped to a repository: the one that creates it. That token carries administration alone, is used for that one call and is never kept. **This action is withdrawn if Task 6's real conformance leg shows otherwise.**
   **→ THE RUN SHOWED OTHERWISE, AND RICH CHOSE THE CORRECTION — APPLIED 2026-09-24.** Task 6's real leg (sitting 3,
   C7s) measured a token scoped to ANOTHER repository creating one: GitHub does not confine creation to a token's
   repositories. Offered (a) revert, (b) correct, (c) keep; **Rich chose (b)**, and §20's bullet 1 now reads:
   *"installation tokens are short-lived and scoped per repository — though GitHub does not confine creation to a
   token's repositories: any token holding the administration permission can create one in the organisation, so
   the token that creates a repository carries that permission alone, is used for that one call, and is never
   kept, and no administration token ever leaves the control plane."* No shared HTML page restates §20's
   git-driver bullets (checked again: no *installation token* or *scoped per repository* in `specs/*.html`), so
   none moved. Decision 4 is unchanged.
4. **The follow-up: §19's row for the production GitHub organisation — RAISED 2026-09-24 while applying action 1,
   APPROVED BY RICH AND APPLIED 2026-09-25** (at the close of the plan's sitting 7). Action 1's applied sentence ends
   *"…which the production organisation enables (§19)"*, and §19 had no such row — a drafting miss in the plan. The row
   was applied as proposed, as §19's last: *"**The production GitHub organisation for manifested apps** (D5's driver
   2, §20) — dedicated to Manifest; members may not create public repositories or make one public; GitHub push
   protection on (GitHub Secret Protection, a paid Team or Enterprise add-on), with Manifest's secret rules as custom
   patterns | Needed before driver 2 serves UBC; not needed locally | UBC IT + Manifest team"*. No shared HTML page
   restates §19 (no *§19*, *push protection* or *GitHub organisation* in `specs/*.html`), so none moved;
   `docs/external-track.md`'s item 10 now cites the row.

### Spec action raised by P6b — ✅ APPROVED 2026-09-22, APPLIED 2026-09-24

Written in [P6b's *Spec actions*](./2026-09-22-p6b-subsequent-releases.md). **One. Rich chose the plan's Question 2 option (a) on 2026-09-22 with this wording shown beside it, which approves it in substance; **Rich said to apply it on 2026-09-24, and it is APPLIED**, in the exact wording he was shown**: §13 D9.2's *"A change to `auth.attributes` additionally requires an IAM change request to reach `active`"* now reads *"a change … **that adds an attribute UBC IAM has not registered**"*, with a sentence saying a removal re-escalates like any sensitive change and does not wait on IAM. `manifest-decisions.html`'s D9 and D16 cards were swept with it the same day — D9's now says *"changes something sensitive"* rather than *"starts asking for something new"*, which a removal is not. **The spec and the code now agree**: from 2026-09-23 to 2026-09-24 the spec's sentence was stricter than what P6b built. **Not proposed, deliberately:** R4(d) (Rich kept §13 untouched on 2026-09-19), the new columns and table (§6 lists key fields, and P6a's `rehearsals` set the precedent), and the plan's Decisions 8 and 16, which make true what §13 and §9 already say.

### Spec actions raised by P6a — ✅ ALL THREE APPROVED AND APPLIED 2026-09-22

Written in [P6a's *Spec actions*](./2026-09-19-p6a-first-production-launch.md). **Action 3** — §13's
*Residual risk* now says *"only changes to the sensitive fields §7 lists re-escalate"*, naming no
number (it said five; §7 says seven). **Action 2**, decided as a third option Rich chose over the
plan's two — §20's step-up bullet now lists promotion to production and says approving a release is
not one of D24's four but a stricter **person-only** action; D24's row gains the person-only class
(approving a release, recording UBC's IAM registration or Privacy Office assessment): no token can
hold either, and a token that asks is refused outright, not given a pending action. **P6b builds
it.** Both applied only after Rich read the exact wording; `manifest-decisions.html`'s D24 swept
to match. **Action 1** — §21's *honest divergences* item 2 now says the two listeners are real and
separate (`srv0` on `127.0.0.2` for sandbox, staging and the platform's own names; `srv1` on
`127.0.0.3` for production) and states what stays divergent: both are loopback on one host. Applied
the same day, with one factual correction to the plan's wording.

### Spec action raised by the P6 brief — ✅ APPROVED AND APPLIED 2026-09-19

**One, and Rich chose a narrower version than was proposed.** The brief's R4 asked what asserts
that an app's *code* is safe. Nothing does, and §20's control map said so: *"Unreviewed code
reaching production — Accepted under D9."* The draft proposed edits to §12, §13, §15 and §20;
**Rich took §15, §20 and a new D33**, on the argument that §12 is *Supply chain* — packages,
lockfiles, registries, SBOM — and reviewing app source is not that, while §13 already describes
the AI-written approval summary the change would touch.

- **D33 (new)** — code review gets an **interface** in Phase 2 and implementations later, shipped
  as a null implementation whose verdict states no review was performed, feeding a
  **non-blocking** `LaunchReadiness` item. Rationale is D30's, applied to a second seam:
  retrofitting it would touch the builder, the approval record and the checklist at once. And it
  is honest by construction, because a placeholder that *appeared* to review would be another
  setting that reads like a control and is not.
- **§15** — the extension-hook row, which is what §15 exists for.
- **§20** — the control-map row now opens *"Still accepted under D9"*, keeps containment as the
  control, and ends *"until one lands nothing reviews code"*.

**The four shared HTML pages were swept with it** — `manifest-decisions.html` gained a
plain-language D33 card and every hardcoded count went **32 → 33** across all four files. That is
the half of a spec action that gets forgotten; §6 lists it for this reason.

**Implementations are NOT in P6.** P6a ships the seam; the `SemgrepReviewer` is the tracked
hardening item above; LLM diff review comes later, and its own control is a corpus of planted
defects, because a model that stops noticing fails silently.

### Spec action raised by executing P5a — ✅ APPLIED to §12, 2026-09-16, on Rich's instruction; tracked as its own hardening item

**§12, *Egress — default deny* (and §7's `egress.allow`): an app may not egress to a platform
surface.** `egress.allow` may name only destinations *outside* the platform — not the platform
zone (`*.manifest.internal`, and each environment zone at UBC) nor a platform service
(`manifest-*`); a platform surface is refused at validation as `EGRESS_ALLOW_INVALID`, before
deploy. **Why:** P5a Task 1's `[M2g]` measured that `renderAllowlist` accepts any syntactic
hostname and that the app's forced proxy — dual-homed onto `manifest-platform`, the app network's
only route out — tunnels raw TCP to *any* port (the control opened `manifest-idp:80`) to any name
it resolves there, so a declared `manifest-postgres` or `console.manifest.internal` opens a tunnel
across the east-west boundary §12 exists to hold. The three platform destinations an app may reach
(mirror, AI proxy, IdP) are the baseline the platform adds, never declared, so a platform surface
has no honest use; and §12/§20 must not rest a network boundary on the service's credentials.
**Scope:** platform surfaces only — not app-to-app public hostnames (east-west, denied at the
network layer, untouched); not a replacement for the edge's source allow-list, which stays the
primary control (Task 3, probe 15). Derived from §23's reserved labels and the platform zones, not
hardcoded. **Placement:** its own hardening item (Rich, 2026-09-16), **not P5a** and not folded
into P5a Task 9 — the check reuses Task 9's reserved-label loader, so it can only be built after
P5a executes. Tracked below under *Tracked hardening items*. The full write-up, with the wording as
applied, is in P5a's *Spec actions* (raised while executing). **The §12 text is now applied**
(Rich told the executing agent to make the change so the decision would not be lost when another
agent takes over); the spec rule now describes a behaviour code does not yet enforce, which is why
the implementation is tracked rather than left to a future reader to notice.

### Spec action raised by executing P4a — ✅ approved 2026-09-08, spec text not yet edited

**§12, *Supply chain*.** The gate blocks on a Critical or High **that has a published
fix**; one with no fix is recorded on the Release and reported to the owner for §20's
fleet-wide rebuild, exactly as a base-image finding already is.

**Why it had to be settled rather than worked around.** `passport-ubcshib@0.1.6` →
`passport-saml` (npm-**deprecated**, GHSA-4mxg-3p6v-xgq3, critical, range `*`, no fix)
→ `@xmldom/xmldom@0.7.13` (five highs). §12 says dependency scanning is
platform-mandatory and *"cannot be waived by an app"*; C6 says a library change may
**never** be a prerequisite. Under the old rule the platform could not build the thing
it exists to build. Measured alongside: `@node-saml/passport-saml@5.1.0` audits
**clean**, so the long-term fix for UBC is a `passport-ubcshib` release — which is
exactly the "strictly safer for every consumer" change C6 permits, and is **not**
blocking Manifest.

**The gate kept its teeth**, and that was checked rather than assumed: the five xmldom
highs still blocked after the change, and only an npm `override` to 0.8.15 cleared
them. Implemented in `build/scan.ts`; **the spec's own text is unchanged**, per the
standing rule that only Rich edits the spec.

### Spec actions raised by P4a and P4b — 11 of 13 applied, 2026-09-14 and 2026-09-15

**Rich approved six on 2026-09-14**, applied in one commit so they are one `git revert`
away. From P4a: §12's scan gate blocks only on a Critical or High **with a published
fix** (settled 2026-09-08, its wording owed until now); §9 names the **Manifest IdP**
rather than `docker-simple-saml`; §9's registration hardening gains the IdP's hosted
entity and signing keypair as deployment artefacts; §8's `SAML_ENTRY_POINT` row gains
the SimpleSAMLphp 2.x paths; and §21's Postgres row states the IdP metadata database's
two roles, reworded as a requirement because `ssp_ro` now exists. From P4b: §21's
LiteLLM row records the digest pin Task 2 made. One consistency edit went with them:
§1's existing-assets row still said `docker-simple-saml` "becomes the Manifest IdP".

**Two more applied the same day, once Tasks 6 and 7 had run — §7, which Rich settled as three
questions.** An unclassified catalogue entry now refuses only the model that names it, not the
whole catalogue Task 6 refuses; §7 records how the catalogue is read — `/model/info` with the
master key, and no classification on `/v1/models`, the one model route an app may call; and a
declared model with an **omitted** project budget gets the project's AI quota instead of a
refusal, while an explicit `0` is still refused. Both behaviours change committed code, which
P4b's Task 9 now carries.

**The last three applied 2026-09-15, once Task 14 had run — Rich decided them as three questions
and chose the proposal each time.** §10's end-user row now says `ai.budget.per_user_monthly_usd`
is **validated, not enforced, in Phase 1**, with the measured reason beside it — enforcing it needs
a reconciler, so Phase 4 — while the project budget and the namespaced end-user identifier bind
from Phase 1. §10's agent-key row **binds from Phase 3**, when sandboxes exist. And §14's streaming
bullet describes the stream as built — build logs, instance state transitions, incidents, approval
decisions and every other audit `Event` — with **live tailing of an application's own output not
in v1**. Rejected: refusing the budget field, or enforcing it with a poller before P4b's acceptance;
streaming application output, or narrowing the stream to D23.2's list; leaving the agent-key row as
it was, or building a TTL with no caller. None of the three changes committed code or P4b's Task 16.

**Not applied:** P4a's `MONGODB_DB_NAME` note, which is history rather than design; and
**zero-downtime redeploys** — that §11 row, and seven more, were **applied on 2026-09-15** with Rich's approval, before P4c was written rather than after it was executed (his call, the reverse of P4b's pattern), so P4c argues from the spec as it now reads. The eight are listed in P4c's *Spec actions*.

### Spec actions raised by P3 — ✅ all six applied 2026-09-07

Proposed at the end of P3's plan and left unapplied, as the pattern requires; **Rich
approved applying them on 2026-09-07**, before P4a was written. Every one was measured
rather than argued. §21's divergence 8 narrows to platform and builder containers,
because app networks are `--internal` and the developer's machine is **unroutable
rather than policed**; §12 records S6's `isolationLevel` answer for staging and
production apps and states that the **sandbox** question stays open until S5; §12
records that `--storage-opt size=` does not enforce on Docker Desktop; §12's
*"Bounded"* sentence is split into the four mechanisms it actually names; §12's builder
gains the registry token realm's mechanics including the OAuth2 POST form grant; and
§16's security-regression tier now requires a positive control per denial and says an
unpairable control is **reported as unpaired rather than omitted**.

Two consistency edits went with them, because leaving either would have made the spec
disagree with itself: §11's `isolationLevel` sentence and §21's divergence 6 both
still said S6 was yet to run. One commit, `53ecb1d`.

### Spec action raised by P2 — ✅ applied 2026-08-31

**§11 and §23 disagreed about environment hostnames.** §11's lifetime table gave
sandbox `{slug}-sbx-{id}` and staging `{slug}-staging` — suffixed labels sharing one
zone. §23 gives `<slug>.<zone for that environment kind>`, three separate zone
settings, and no id suffix. Both could not be right, and P3's `routing/` builds these
names for real.

**Resolved in §23's favour, with Rich's approval, and both edits applied:** §11's
hostname row now points at §23, and §23 records *why* the kind lives in the zone.

**What settled it was not seniority between the sections but a flaw neither of them
had noticed.** The suffixes in §11's scheme are themselves legal slugs under §7's
`^[a-z][a-z0-9-]{2,38}$`, so a project named `chem-labs-staging` and the staging
environment of a project named `chem-labs` both resolve to `chem-labs-staging` —
squattable in a platform where faculty create projects self-serve. Putting the kind in
the zone makes that unrepresentable, with no reserved-suffix list to keep in sync.
The alternative would have needed a new §7 rule just to be safe.

Everything already built agreed with §23 — S7 curled all three zones, P1's Caddyfile
serves all three, P2's `config.ts` and Task 14 assert them — so this was one stale
row, not a design change.

---

## Lessons that outlive any one spike

Recorded here because they are about *how to run this work*, and each was paid for.

- **Executing P1 measured the plan-to-reality gap a second time, and it got wider.**
  P1 was written, then self-reviewed (which found five defects). Executing its 13
  tasks on 2026-09-05 found **18 more**. The proportions matter more than the count:
  **six were checks that passed while the thing under test was broken or absent** —
  an egress *negative control* that reported success because the network did not
  exist and `docker` exited 125; a prompt-retention check that passed with LiteLLM
  not running; an IdP metadata check that passed against a table built to
  SimpleSAMLphp **1.x's** schema while every read threw; an IdP health check that
  asserted a 303 arrived while its destination returned 500; a `port 53` report that
  printed a blank line, which reads as *free*; and a builder egress check whose
  assertion could not pass in either direction. One was a **genuine platform bug no
  reading would find**: tinyproxy exits after every denial unless `DefaultErrorFile`
  is set, and `restart: unless-stopped` hid it entirely — three allowed requests
  caused zero restarts, one denied request caused one. Two were **plan-level
  impossibilities**: `make doctor` asserted 7100–7199 were unbound on a path that
  runs it *after* `make up`, and the `COMPOSE` constant had no `--env-file`, so
  Compose looked for `infra/.env` and every `${VAR}` interpolated to nothing.
  **The lesson is not "write better plans" — it is that a control is worth nothing
  until you have watched it fail.** Every fix was accompanied by removing the thing
  it protects and confirming red.
- **A plan is not verified until it runs.** P2's written self-review found seven
  defects. Executing four of its twenty-one tasks then found five more, none of them
  findable on paper — pnpm 11 making an un-named build script a hard error, ESLint 9's
  gitignore-style globs having no extglob so the boundary rule caught almost nothing,
  typescript-eslint not honouring the `_` prefix the plan's own code used, a negative
  control pointed at a target that could not fail, and an unguarded table index that
  turned drift into a crash in an unrelated test. Five in four tasks. The seventeen
  unexecuted P2 tasks and all of P3–P5 carry the same unmeasured rate. Keep planning
  ahead — but execute a cheap representative slice early rather than banking a large
  unexecuted stack. **Acted on 2026-09-04**: P4 is held until P3 executes, and P3's
  own self-review then found seven more defects including one that would have let its
  acceptance pass against the fake driver. See *Order of operations*.
- **A green result is not evidence a control is in force.** S1's first build appeared
  to succeed while silently using the public npm registry instead of the mirror —
  `.npmrc` was copied *after* `npm install`. Only checking the mirror's storage caught
  it. Test every claimed control with a **negative control**: show it correctly
  failing when you remove the thing that makes it work.
- **Assert the shape of the answer, not that an answer arrived.** S3 ran six toolkit
  checks against LiteLLM and all six passed; one of them was returning 192 numbers
  where 768 belonged, almost all zero, with no error anywhere. The bug was visible
  only because the *dimension* was printed and someone knew what `nomic-embed-text`
  produces. "It returned a vector" and "it returned the right vector" are different
  claims, and only the second is worth writing down. The same applies to a stream
  that yields zero chunks and calls it success.
- **Treat a briefing document as evidence, not fact.** `START-HERE.md` stated that
  `/etc/resolver/test` pointed at a dead nameserver. It did not, and that single wrong
  premise is what forced the zone change. Re-verify anything you are about to depend
  on.
- **Briefings go stale within days.** `HANDOFF-2026-08-30.md` was sending its reader
  to a finished spike one day after it was written. Anything that states current
  status needs an owner and a date.
- **Handoff chains strand durable knowledge.** The list of this machine's landmines —
  Valet's ports, the three load-bearing dnsmasq flags, `PUT`-not-`POST` — spent a day
  behind a SUPERSEDED banner because it lived inside a dated handoff. Durable content
  belongs in a durable document (`../ORIENTATION.md`); only *what to do next* belongs
  in a handoff.
- **Run the plan self-review, and record what it caught.** P1's found five defects
  before anyone executed a line. The worst: the verification script used
  `apk add bind-tools` to get `dig` into a container — which needs the network, so
  the offline acceptance test would have failed on its own harness. Writing down what
  the review caught stops the next reader mistaking a deliberate fix for a mistake.
- **Decide, then document the decision.** Rich would rather an agent settle a routine
  question and record the reasoning than block on asking. P1's *Decisions this plan
  makes* section is the pattern: the option chosen, the options rejected, and what it
  would cost to change course later. Questions are for what is genuinely his — spec
  changes, host changes, anything irreversible.
- **Prefer ownership-adjusted risk.** S2's risk was priced as existential and was not,
  because `docker-simple-saml` is ours. Ask what a "no" actually costs *given what we
  control* before ranking a risk.
- **Spikes have come in far under their timeboxes** (~1.5 h, ~0.5 h, ~2 h against
  3, 2 and 3 days). Do not re-plan the schedule on that: all three were the tractable
  ones, and the estimate that matters — C4's IAM/PIA turnaround — is still unmeasured.

---

## The plan set

| Plan | Phase | Scope | Demo |
|---|---|---|---|
| **P0** | 0 | Seven spike briefs | a findings note per spike |
| **P1** | 1a-i | Local substrate ✅ **EXECUTED 2026-09-05** | `make doctor` green offline; one name resolving correctly from host **and** container — **both demonstrated** |
| **P2** | 1a-ii | Control-plane spine ✅ **EXECUTED 2026-09-05** — all 21 tasks | project → spec → release → staging deploy, against the fake driver, **~300 ms**, no Docker — **demonstrated** |
| **P3** | 1a-iii | Docker driver & deploy spine ✅ **EXECUTED 2026-09-07** — all 19 tasks | fixture app healthy at a `manifest.internal` URL, from a bare repo, offline — **demonstrated**, and again from a dropped database and an emptied registry |
| **P4a** | 1b-i | Identity, secrets & the §8 contract — **EXECUTED AND GREEN: all 15 tasks, 2026-09-09.** A real CWL login works end to end — through a row `sso/` renders and `deployRelease` writes — `secrets/` holds every service credential, §20's audit log is append-only against a least-privilege role, §8's injection contract is ONE function with one producer, **`node-ts-mongo@1` — the blueprint faculty use — builds, deploys and issues a real AuthnRequest**, **Manifest logs its OWN users in with CWL: the dev shim is deleted**, and **`make demo-identity` takes §16's proof app from a bare repository to a CWL sign-in in which the instructor cannot see the student's note** — including from a reset machine. **The offline run is outstanding and is Rich's** | ✅ the proof app signing in with CWL and writing a note, via `curl` |
| **P4b** | 1b-ii | AI, events, streaming, incidents — **WRITTEN 2026-09-07; EXECUTED AND GREEN — ALL 16 TASKS, IN TEN SITTINGS, FINISHED 2026-09-15. 140 findings.** 16 tasks in **TEN AGREED SITTINGS of one session each (Rich, 2026-09-09)** — the table is at the top of the plan and is the maintained copy. Sitting 1 produced **10 findings**: the reconciliation pass corrected two migrations that would have failed on their first statement (`manifest_audit_owner` does not exist) and one `ON DELETE CASCADE` that bypassed §20's append-only grant; then LiteLLM was pinned by digest to **`sha256:20b5044b` / 1.98.0, the version S3 measured** — Rich's call, taken because the `main-stable` tag moved to a new build two hours before the task started. Sitting 2 produced **6**, one a correction to Task 7's code; **sitting 3 produced 11**, including a second correction to Task 7 — as written it throws on every redeploy of an AI app — and one to Task 9; **sitting 4 produced 12** — it decided that AI is on unless `MANIFEST_AI_ENABLED=0` and that on means a boot with no LiteLLM master key is refused, and measured that a key minted with an empty `models` list reaches every model; **sitting 5 produced 11** — it gave Tasks 6, 7 and 8 their caller: `deployRelease` mints the app key before the instance starts and commits it only after health (Rich's decision), refuses an AI release with AI switched off, and the gateway joins only an AI app's network — and it measured that **a network removed under a STOPPED container leaves that container unable to start**, which is why app-network teardown now sweeps every platform neighbour; **sitting 6 produced 14** — `node-ts-mongo@1` provides AI, its component proved on the wire against the real toolkit, and **seed's npm warm, inert on any machine whose npm cache already held a package**, fixed, which only `make verify` had seen; **sitting 7 produced 16** — build logs captured line by line, redacted and stored, and redaction's heuristic half, after a pre-flight read wrote 18 corrections; **migration 0005 applied without its grant** and was replayed, and a missing flush one test transaction could not see is now proved on the pool; its Docker tier ended 130 of 131 on a Mongo readiness race that predates it (finding 133); **sitting 8 produced 20** — it settled that race first, so a Mongo service is healthy only once it enforces authentication, with the race forced in the Docker tier; then it built §14's `Incident`, after finding that **the plan's caller position was unreachable on the Docker driver** — a readiness refusal threw with no handle, leaving no record and a row parked in `provisioning` — so a refusal now carries its handle and is recorded as a failed instance, and a failed deploy is a `200`; **sitting 9 produced 18** — `WS /projects/:projectId/events`, authorized in a route hook BEFORE the upgrade, because the plan's code authorized inside the socket handler after it and could not pass its own test; every build, deploy, Incident and AI key rotation reaches the stream through one `publishEvent`, P4a's two SSO events included; the nine event types closed by a database CHECK; and a deploy now opens the app's secret set before it mints anything, where a set that could not be opened had thrown with the instance recorded healthy and a minted key stranded; **sitting 10 produced 22** — §16's proof app answers a question from the asker's own notes, charged to `sha256(puid ‖ project ‖ environment)`, and `make demo-ai` proves it through the event stream, a streamed answer, a 768-dimension embedding and LiteLLM's own spend log, green from a `make reset` machine twice; the measurement behind its first failure found that **the blueprint's `embed()` charged every embedding to nobody** (fixed); and negative control (e) found that **an AI app whose gateway vanishes under a pooled connection waits 611 seconds** — named, and one of P4c's inputs. The external-track trigger fired | ✅ the proof app's LLM answer, from the asker's own notes and charged to them — including from a reset machine |
| **P4c** | *between 1b and 1c* | **Zero-downtime redeploys — REQUIRED and PLACED by Rich, 2026-09-14: straight after P4b, before P5. WRITTEN 2026-09-15 — 11 TASKS IN EIGHT AGREED SITTINGS OF ONE SESSION EACH. EXECUTED AND GREEN — ALL 11 TASKS, FINISHED 2026-09-16, 70 FINDINGS (13, 4, 7, 6, 9, 10, 9 AND 12): [`2026-09-15-p4c-zero-downtime-redeploys.md`](./2026-09-15-p4c-zero-downtime-redeploys.md), whose sitting 1 built the acceptance and watched it fail. **SITTING 8 (TASK 11) IS P4c's ACCEPTANCE: `make demo-redeploy` GREEN THREE TIMES — at once, again immediately, and from a `make reset` machine — every request in every redeploy window answered by the app, zero resets, nobody signed out, and in every redeploy that moves the route a question under way at the move answered by the instance it moved away from.** It watched the nine negative controls, and **FOUR OF THEM COULD NOT FAIL IN THE ACCEPTANCE** — delete-then-insert (a millisecond gap under 200 ms sampling), revoking the old key at promotion, a 1 ms drain (the deploy call itself outlasts the question a move leaves behind), and both serving guards removed (nothing in a run makes a retire find nothing serving) — each was watched red in the tier that can see it, and **one, the early key revoke, in no test at all until the sitting wrote it**. Two more controls changed the acceptance, which ends with 24 assertions: the asker counted a status the edge's wildcard also answers, and the failed release was read once at the end, when control (b) showed a never-ready instance serving for 90 s before the route came back. Two full `pnpm test:docker` runs each failed one route test — once on the connection reset R1 tolerates, which the test did not, and once on an empty 502 from the test's own `nc` stand-in app, which answers before it is asked and was first mistaken for an edge defect; both fixed in the tests, and R1 and the edge are unchanged. `make demo-redeploy` takes three minutes, not thirteen. **SITTING 7 MOVED `node-ts-mongo@1`'s SESSIONS INTO THE APP'S OWN MONGO, AND `make demo-redeploy` IS 21 OF 21 GREEN AND EXITS 0 FOR THE FIRST TIME** — nobody signed out, all 45 questions answered 200, all 560 requests in the three redeploy windows answered by the app. `skeleton/auth/session.js` is `express-session` over `connect-mongo` 6.0.0 on the app's own client and database, with no fallback for `SESSION_SECRET` or `MONGODB_DB_NAME`, and the skeleton and §16's proof app both mount it; the pin was added with the network on, the lockfile grew by seven packages and moved none, `npm audit` was unchanged, Verdaccio was watched warming (152 → 157 tarballs, `make verify` 250 pinned / 0 missing), and §12's scan gate passed. **A FIFTH of the plan's own negative controls could not fail** — Task 10's (d): with the network on, Verdaccio fetched the tarball it lacked in the middle of the build, so `make verify` is the control. And the `make seed` it needed **rebuilt four platform images**: the Manifest IdP came back on SimpleSAMLphp **v2.5.3.1** from `^2.0`, with the version it replaced unrecorded — **left unpinned on purpose, Rich's call on 2026-09-16: keep it current** — and a recreated `manifest-dns-containers` came up on no app network, named, not fixed. **SITTING 6 GAVE ALL OF IT A CALLER, AND THE PLATFORM NOW REDEPLOYS ITSELF WITHOUT INTERRUPTING ANYBODY.** `deployRelease` runs everything that changes what serves inside the environment's advisory lock — the instance row, the mint, the ensure, §6's `Route` record and the marking of every instance it replaced — and then schedules the retirer; an AI key is recorded against ITS OWN instance before the container starts and revoked when that instance is retired, and `commitAppKey` is deleted with its caller; a release that never becomes ready leaves the previous one serving and takes its own container, its files volume and its key with it. `recoverAtBoot` puts the routes back at the control plane's own boot — §12 said it did and nothing did — ends the deploys a restart interrupted and finishes the drains it cut short, before `listen`. **`make demo-redeploy` WAS 19 OF 21 GREEN AFTER SITTING 6**, against sitting 3's 14 and sitting 1's baseline of 10: of the 560 requests made through the edge across three redeploy windows, **every one was answered by the app** — no 5xx, no wildcard page, zero resets — and the two left red were one thing, the app's in-memory sessions: Task 10, which sitting 7 closed. **A FOURTH of the plan's own negative controls could not fail** (Task 8's (a): 58 of 58 passed with `withEnvironmentLock` removed, because two deploys against the fake driver stay in lockstep), and **sitting 5's correction 3 was confirmed by measurement** — the plan's code leaks a failed FIRST deploy's container and its files volume, refused with `INSTANCE_SERVING`. The finding to carry: **`retireEnvironment` opens the app's WHOLE secret set before it retires anything, so a set it cannot open silently stops every reap of that environment.** **SITTING 5 BUILT §6's `Route` RECORD — specified since P2 and never built — AND THE RETIRER, THE CONTROL PLANE'S FIRST BACKGROUND WORK.** An AI key is now stored PER INSTANCE, so a draining container's key stays live and dies exactly when that instance is retired; `withEnvironmentLock` serializes a deploy and a retire of one environment through a Postgres advisory lock on one pooled connection; and `retireEnvironment` reaps every instance of an environment that does not serve (R7) while **doing nothing at all when NOTHING serves** — the line that would otherwise remove the app people are using after an edge restart, and the one with two tests. **THREE of the plan's own negative controls could not fail** — Task 6's (c) could not discriminate the revoke order, Task 6's (d) could not fail at all because `TRUNCATE … CASCADE` already reaches `routes`, and Task 7's (c) came out GREEN because the fake's `ensureInstance` promotes in the same call and never models the window the lock protects. All three were measured and replaced, and the replacements go red naming the consequence — `no instance 'inst-4' to point a hostname at`, the retirer removing the instance a deploy was still starting. **Nothing calls the retirer yet: that is Task 8.** **SITTING 4 MADE THE DRIVER CONTRACT GREEN ON DOCKER — 25 of 25, 0 SKIPPED**, where sitting 3 left the eleven-test continuity block skipped: `retireInstance` drains a real request held open through the real edge and returns only once it has been ANSWERED, cuts it off at its bound, refuses anything a live route dials, removes the container with its `-files` volume, and takes §10's gateway off the network when nothing left on it needs one. **The driver can now reap what a redeploy replaced — but nothing CALLS it yet**, so a redeploy through the control plane still leaves two containers until Task 7 builds the retirer and Task 8 wires it. Two of the plan's OWN negative controls were defective and both were measured: (b) comes out green and cannot fail, and the retire guard as written protects NOTHING for a pre-P4c container — the one R7 exists to reap. **SITTING 3 BUILT THE EDGE AND THE DOCKER `ensureInstance`, AND THE PLAN'S CENTRAL CLAIM IS PROVED AT THE DRIVER**: `redeploy.docker.test.ts` takes a hostname over from one live instance to another under a request every 25 ms with **zero 502s and zero wildcard answers**, where the same test with the route moved before readiness — the pre-P4c order — records **seven empty 502s**. `applyRoute` upserts in place, every route serves `X-Manifest-Instance` from a **deferred** headers handler, readiness is proved from INSIDE THE EDGE against a bounded per-instance alias `mf-i-<instanceId>`, and a move the edge cannot confirm is rolled back. **AND THE ACCEPTANCE MOVED: `make demo-redeploy`, re-run at the end of sitting 3, is 14 of 21 green against sitting 1's baseline of 10 — no 5xx and no wildcard answer in any redeploy window, and of 399 questions asked under load, zero returned a 5xx where the baseline returned three. Every one of the seven still red belongs to Task 7, 8 or 10 — Task 5 has since built the driver half, and Task 7 is its caller.** Its seven findings include two negative controls that first came out WRONG — one red for the wrong reason, one GREEN — and a correction Task 5 must carry: **neither fixture app 404s an unknown path**, so the plan's `healthPath: '/never-ready'` never-ready fixture cannot work and a port nothing is bound to replaces it. **SITTING 1 RAN `make demo-redeploy` THREE TIMES, exit 1 each time, eleven assertions red**, and the baseline it produced is this plan's own: a redeploy is a window of **empty 502s about 1.0-1.9 s long** starting 0.2-0.4 s in, **every user is signed out** within ~2.3 s, and an AI question in flight when a same-release redeploy destroys its container comes back **502** — the brief measured a request surviving a route *move*; destroying the container is not a move. Two of the thirteen findings were defects in the harness that made the measurement meaningless and were fixed before the baseline was taken: **the acceptance rate-limited itself** (both loops share one 600/min per-IP budget, and an unfloored asker spinning on 401s took 43% of the health loop's own requests to 429), and **a fixed 8 s warm-up let a whole run answer zero questions**. Its five measurements settled the design's open constants: Caddy keeps counting an upstream whose route has moved until its in-flight request ends and only then unlists it (so `UNLISTED_UPSTREAM_IS_IDLE = true` and no drain parking is needed), a **deferred** headers handler replaces an app's own `X-Manifest-Instance` where an undeferred one leaves both, **zero wildcard answers in 330 requests across 20 in-place moves**, and **a 72-character container name does not resolve from the edge** — which makes the bounded per-instance alias load-bearing rather than tidy. ITS BRIEF — the baseline measured under load, the route-move mechanisms measured, the redeploy path traced through the code, one option-shape, and the decisions that are Rich's — IS [`2026-09-15-p4c-brief.md`](./2026-09-15-p4c-brief.md): READ IT FIRST.** A redeploy must not interrupt the app: the new instance ready before the edge route moves, an atomic move, a drain, and only then the old instance's AI key revoked and its container retired. **Its inputs, measured or read that day** (P4b findings 72–75): every redeploy 502s the whole app while the new container starts, because `DockerDriver.ensureInstance` moves the route first and `applyRoute` deletes before it re-adds; retiring an old instance through `destroyInstance` removes the live route; and LiteLLM checks a key only when a request starts. **What it must settle when written:** (1) **a baseline first** — MEASURED 2026-09-15 (the brief, §3): about 1–1.6 s of empty 502s per redeploy for an app that boots in a second, and every user signed out by every redeploy; (2) **where the guarantee lives** — in the §11 `Driver` contract, so Phase 5's UBC driver inherits it, rather than in `deployRelease` alone; (3) **two releases sharing one database during the overlap** — what that means for faculty apps is a rule for the blueprint's knowledge pack, and no platform code answers it; (4) **how the edge treats in-flight requests and long streams across a route change** — MEASURED 2026-09-15: a request in flight when the route moves finishes on the old upstream; the event WebSocket is served by the control plane directly and never crosses an app's route — which is the one Caddy measurement it shares with S4; S4 itself stays a Phase 4 spike, because a cutover starts the new instance before it switches and never holds a request through a cold start; (5) **retiring old instances** — which closes RUNBOOK's leaked-container gap as a straight-line step that Phase 4's reconciler later wraps (D10). **Why here:** P4b's Tasks 8–15 are still changing `releases/release.ts`, the driver interface and the contract suite, so this is the first point at which the deploy path it replaces is finished; and before P5, so the generated contract and the console describe redeploys as they will be rather than being retrofitted. Meanwhile P4b's Task 9 commits a new key only after health, so no AI call fails because a deploy revoked its key | the proof app, mid-answer, redeployed under a request loop with no failed request |
| **P5a** | 1c | **The contract** — split from P5 by Rich, 2026-09-16: public representations, route schemas, OpenAPI under a `/v1` prefix, the generated client, error codes, the event schemas and the journey's missing events, the missing reads, the `LaunchReadiness` view, audience, blueprints with starters and the knowledge pack, admin bootstrap and the fleet list. the API on the console's origin through the edge, refused to app and sandbox networks; reserved labels — six groups, UBC's faculties, departments and course subjects among them, 755 labels already in `infra/reserved-labels/` — and the slug check API, `GET /v1/slugs/{slug}`. **WRITTEN 2026-09-16 — [17 TASKS IN TWELVE AGREED SITTINGS](./2026-09-16-p5a-the-contract.md), from [its brief](./2026-09-16-p5-brief.md); its six spec actions applied before execution (`491f8be`). SITTING 1 (Task 1, the measurements) IS DONE, 2026-09-16, WITH 9 FINDINGS — the edge refuses an app network by source with its control watched, a CWL sign-in and a stream work through a new origin behind the edge, and the IdP echoes `RelayState`; five tasks carry a correction ([`spikes/p5a-baseline/`](../spikes/p5a-baseline/README.md)). SITTING 2 (Tasks 2–3) IS DONE, 2026-09-16, WITH 16 FINDINGS — every resource route is under `/v1`, and the API is served at `https://console.manifest.internal` through the edge, refused to every source but the host, with every demo green through it and `make verify` at 50/0; an edge reload turned out to close every proxied WebSocket (`stream_close_delay 1h` on the console), and a replacing save strands the edge's Caddyfile mount (`ensure-caddy-config.sh` re-binds). SITTING 3 — Tasks 4–5, 2026-09-16, 15 findings — IS DONE TOO: a session-bearing mutation or stream upgrade needs the console's `Origin` (`403 CSRF_ORIGIN_REFUSED`), a sign-in completes only in the browser that started it (`401 SAML_LOGIN_NOT_BOUND`), and `api/error-codes.ts` holds all 65 codes a client can receive, held to the source — writing it found Fastify's own refusals of an unreadable body answering `500 INTERNAL`. SITTING 4 — Task 6, 2026-09-16, 7 findings — IS DONE TOO: `defineRoute` declares a `/v1` route once, with `zod/v4` schemas that validate the request and shape the answer, and `packages/contract/openapi.json` is generated from the definitions and held by a drift test that is also its writer (`pnpm contract:write`); `GET /v1/me` is the first converted route. The plan's `ref()` would have emitted `$ref: …/undefined` for a `.describe()` copy of a registered schema (zod's registry inherits a parent's metadata minus its id). SITTING 5 — Task 7, 2026-09-16, 4 findings — IS DONE TOO: `@manifest/contract` is generated from the document by `openapi-typescript` 7.13.0 and called through `openapi-fetch` 0.17.0 (no install script, nothing in the new closure on `pnpm audit`), and `make demo-journey` runs §22 step 1 through it, through the edge, green; `pnpm test` runs a `packages` project and the typecheck gate is `pnpm typecheck`. SITTING 6 — Tasks 8–9, 2026-09-16, 13 findings — IS DONE TOO: projects, environments, members and specs answer public representations, with the environment and member lists that did not exist, and §23's reserved labels are loaded at boot behind `GET /v1/slugs/{slug}`, which answers exactly what creation will; the authorization suite now asserts each refusal's code (a stranger's `404` had passed against a route that did not exist), D9's sensitive diff stopped reporting every re-validation of a manifest with a service, and Fastify's router refusals reach the envelope. SITTING 7 — Tasks 10–11, 2026-09-16, 18 findings — IS DONE TOO: the proof app is `node-ts-mongo@1`'s first starter, the registry reads each skeleton, starter and knowledge pack as bounded UTF-8 text at load and refuses a starter that fails §7 or asks for what its blueprint cannot deliver, and `GET /v1/blueprints` and its knowledge pack answer over `/v1`; `POST /v1/projects` requires §24's audience, seeds the skeleton with the starter over it (the manifest's name spliced byte for byte), creates the rows in one transaction, deletes the project if its repository fails, and publishes `project.created`, `repository.seeded` and `spec.validated`. Closing P4b finding 178 took the demos' recovery with it after every `pnpm test`, so they now clear their own slug's orphaned repository when the slug check says no project holds it. AFTER IT, FOUND BY RICH IN A BROWSER: NO APP HAD EVER SIGNED ANYBODY OUT — the IdP trusted no app as a `ReturnTo`, the app never answered the IdP's `LogoutRequest`, and the strategy had no `logoutUrl` — fixed (`19fb279`, `c306520`), tested in Chrome, held by `make verify` (51) and `make demo-identity`'s new step 9; 8 findings, recorded after sitting 7's. SITTING 8 — Task 12, 2026-09-17, 15 findings — IS DONE TOO: every event type's `machineDetail` is a strict schema `recordEvent` enforces (`EVENT_DETAIL_INVALID`), the same schemas are the contract's `EventFrame` union, the stream is in `openapi.json` with its replay, ready frame and close codes, `@manifest/contract` has `subscribe`, and `make demo-journey` watches provisioning on the replay through the edge; the generated `EventFrame` narrows on `type` with no cast. The Docker tier's refusal of two fixtures that passed a git tag as a commit was the schema doing its job. SITTING 9 — Task 13, 2026-09-17, 18 findings — IS DONE TOO: `POST /v1/projects/{projectId}/builds` answers **202** with the build `running` and a `BuildRunner` built at boot finishes it on the stream (Rich's R6), a build a restart interrupted is failed at boot with `BUILD_INTERRUPTED` and published, the four build routes are definitions behind public representations (`GET /v1/projects/{projectId}/builds` is new), and **every driver's build returns §12's scan summary, stored on `builds.scan`** (migration 0011) — the scanner, its database's age and staleness, whether the base image was identified, and Critical and High counts for fixable, unfixable and base-image findings. Writing it found that the plan's `ImageRef.scan` would have put a scan on every deploy, that six-severity counts would have recorded zeros nothing counted, and that an unreadable database age is `Infinity` — which JSON cannot carry, so every such build would have answered 500. `make demo-journey` builds `journey-app` through the edge. SITTING 10 — Task 14, 2026-09-17, 10 findings — IS DONE TOO: releases, deploys and Incidents answer public representations and `api/routes/delivery.ts` is deleted, so **every `/v1` route is now a `defineRoute` definition**; a `Release` shows its build's digest and scan and, per environment, the frozen numbers and its env var **names** without their values (Decision 22), with two new reads; a deploy answers an `Instance` with no driver and no handle; and §22 step 5 became true — `deployRelease` publishes `instance.provisioning` and `instance.starting` and **stores** `starting` (migration 0012). `make demo-journey` is green through **step 6**: signed in with CWL inside the deployed app, a note written, a question answered from it. Writing it found that the OpenAPI document has said since sitting 4 that the error envelope cannot carry `launchReadiness` — while the production refusal has sent it since P2 — because nothing parses an error body through `ErrorEnvelope`. SITTING 11 — Tasks 15–16, 2026-09-17, 13 findings — IS DONE TOO: §13's first-launch checklist is **computed** by a new `launch/` module from what a project has and stored nowhere, answered by `GET /v1/projects/{projectId}/launch-readiness` and carried by the production `409` — the constant that stamped four items `deliveredBy: 'P4'` for things P4 never delivered is gone, and `scans` is computed from the release serving staging; and **the first administrator is made out of band** by `scripts/admin-grant.sh`, one transaction as the database owner appending to the append-only `audit.role_changes` (migration 0013), with a third IdP test user `operator` and §26's fleet at `GET /v1/fleet`, administrators only. Executing it found that the refusal and the read carried the same checklist as DIFFERENT BYTES — zod emits keys in schema order and a hand-built error body does not, which only `make demo-journey` could see — and that two of the plan's four controls could not fail as written. `make demo-journey` is green through **step 8**. SITTING 12 — Task 17, the acceptance, 2026-09-17, 8 findings — IS DONE, AND **P5a IS EXECUTED**: §22's journey ran green three times through the edge by nothing but the generated client — at once, on the re-use path, and **from a `make reset` machine** — `make demo-journey` is step 8 of `scripts/offline-acceptance.sh`, and thirteen of the fourteen negative controls were watched red or recorded green with the tier that does see them. **Three controls could not fail as written**: the builds route cannot leave `/v1` at all (`tsc` refuses it), a loosened `Instance` answers `500` before stripping is reached, and — the one that mattered — a `BuildRunner.start` that awaits the build still answers `running`, so the journey's R6 check passed a synchronous build; it now asserts the latency too, and goes red at 16 924 ms. The fourteenth, removing the edge's `@outside` refusal, was refused by the session's permission classifier — and was **closed on 2026-09-17 without weakening the edge at all**: `make verify`'s gateway check reads the Caddyfile on disk, so it was watched going red with no reload, and `routing/edge-source-refusal.docker.test.ts` now re-proves the causal link against a throwaway Caddy on every `pnpm test:docker`. **P5b IS NOW WRITTEN (2026-09-17)** — 13 tasks in nine sittings — and executing its sitting 1 is the next job.** Rich decided four things while it was written: builds answer `202` and finish on the stream; `openapi-typescript` + `openapi-fetch`; twelve sittings; the spec actions applied now | every §22 step driven by a script using only the generated client |
| **P5b** | 1c | **Delegated tokens and pending actions** (D24) — **EXECUTED AND GREEN — ALL 13 TASKS, IN NINE SITTINGS, FINISHED 2026-09-18. 116 findings.** Written 2026-09-17, [13 tasks in nine sittings](./2026-09-17-p5b-delegated-tokens.md), from [the P5 brief](./2026-09-16-p5-brief.md) and P5a's *What this plan does not build*. SITTING 1 (Task 1, the measurements — alone and first) IS DONE, 2026-09-17, WITH 11 FINDINGS** ([`spikes/p5b-baseline/`](../spikes/p5b-baseline/README.md)) — **and it moved the plan in five places.** `assertCapability` is NOT as central as the plan assumed: **`GET /v1/projects` escapes a token's scope entirely** (`listProjectsFor` selects by `actor.userId` alone and no capability check runs), so three route modules must change, not one. **Task 6 as drafted would have deadlocked D24's whole loop** — a refusal caught inside `app.idempotent` is cached by `replayOrStore`, and the confirmed retry, reusing its `Idempotency-Key` as D23.6 instructs, replays the cached 403 for ever while every test using a fresh key stays green; only catch PLACEMENT fixes it, not scoping the record. `secret:read` turned out not to be in the `Capability` union at all, so the privileged set cannot be four `Capability` values. **`Authorization` survives the edge on a plain request AND a WebSocket upgrade** (measured, with a negative control), so the stream stays in scope; the deploy route already branches on `kind`, so `release:promote` hangs off it. One existing defect was found and fixed in its own commit (`8d11025`): **`db/client.ts`'s error hint told the reader to connect as the SUPERUSER**, silently disabling §20's append-only audit grant for anyone who followed it. **Corrections at the top of Tasks 2, 5, 6, 7 and 11; no sitting boundary moved.** **Its four spec actions were approved by Rich and APPLIED on 2026-09-17**: §6's two rows gain the fields that make them usable, §20 records the stateless-session divergence **with its cost** and step-up's deferral, and D24's "create projects" is reconciled in **both** places it appeared — D24's own rationale column and §20's credential table — in favour of the scope rule; `manifest-decisions.html` carried the same claim in plain language and was corrected with them. **Sitting 2 is unblocked.** A second credential class: `Actor` becomes a discriminated union on `credential`, `assertCapability` refuses D24's privileged four to a token centrally, and the one route wrapper holding the request records a `PendingAction` a human confirms — which grants a ONE-SHOT retry rather than replaying the request server-side. Rich decided two things on 2026-09-17: the privileged set is named once now with §20's alignment test while **step-up re-authentication is deferred** (R1), and **Phase 1 sessions stay stateless with the spec amended to say so** (R2). **SITTING 2 (Tasks 2–3) IS DONE TOO, 2026-09-17, WITH 14 FINDINGS** (`d9de37d`, `5bccc29`, `766ac95`): D24's forbidden four are named once as `PRIVILEGED` with the alignment test §20 asks for — typed as a **superset** of `Capability`, because `secret:read` is not one and must not become one — **`release:promote` is now a capability of its own**, held by an owner and a platform admin and not a collaborator, asserted by the deploy route when the environment is production and **before** §13's launch gate, so a collaborator is refused without the project's readiness ever being consulted; and **migration 0014** adds `delegated_tokens` and `pending_actions` with the `tokens/` module that mints, hashes, parses and verifies a token. **Its headline finding is that the plan's own token parser would have refused 47.5% of the tokens the same file minted**: it split the plaintext on `_`, and base64url's alphabet contains `_`, so 949 of 2000 plaintexts were unparseable — behind a round-trip test that minted ONE token and would therefore have gone red about half the time, reading as a flaky harness rather than a credential that authenticates on a coin flip. Fixed with an anchored parse and re-measured at 5000 mints, 0 failures. **It also found that the plan's own TRUNCATE negative control cannot fail** — the statement's CASCADE reaches both new tables with neither named, and the reverse order succeeds too, so the entries are belt and braces and the comment now says so; `createToken` had to require the row id, because the plaintext names its own row; and every snippet in the plan names IdP puids (`ins000001`, `stu000001`) that are not the four `TestUserPuid` fixtures. Corrections at the top of Tasks 3, 4 and 5. **SITTING 3 (Tasks 4–5) IS DONE TOO, 2026-09-17, WITH 15 FINDINGS** (`e407ae3`, `eab5466`, `d992534`, migration **0015**): a person mints, lists and revokes a delegated token in an interactive session, and **an agent holding one can now authenticate with it** — `Actor` is a discriminated union on `credential`, the one `onRequest` hook turns either class into one, and a route D24 reserves to a person calls `requireSession` and answers a token `403 TOKEN_CREDENTIAL_REFUSED`. A token reads exactly the project it is scoped to, gets the STRANGER's `404` for any other, is refused a capability it was not minted with, and is refused the fleet, project creation and minting another token. The mint response is the only place in the API that returns a credential, and `Token` has no `secret` field at all rather than an optional one. **Its headline finding is that the contract layer could not carry a bodyless mutation**: `DELETE /v1/tokens/{tokenId}` is the API's first, and both the route wrapper and the document generator keyed the request body on `method === 'GET'`, so the route answered `400 REQUEST_INVALID` before its handler ever ran and the OpenAPI document could not be generated for it at all — both now ask the SCHEMA (`route.body !== NO_BODY`) rather than the method. **And running its own negative controls found three that answer `403` for the WRONG REASON** — CSRF applied to a token, the fleet reverted to `requireActor`, and a token allowed to mint a token all produce a `403` a status-only assertion accepts — so every refusal now asserts its CODE, which is P5a sitting 6's lesson reproduced live. It also measured that **five of Task 5's twelve tests pass before a line of it is written** (nothing reads the header, so every request is 401), that **`[M7]`'s CSRF worry needed zero lines** because `carriesSession` already expressed it, and that `tsc` named three route modules on the union change but **not** `POST /v1/projects`, which reads no session field — so Decision 13's refusal had to be added deliberately. `touchToken` was DECIDED rather than inherited: it stamps only when the stored value is older than a minute, because per-request stamping is the write-per-request cost Decision 9 rejected. `make demo-journey` was run at the end and is green, all eight steps. **SITTING 4 (Task 6, alone) IS DONE TOO, 2026-09-18, WITH 10 FINDINGS** (`11c47b9`, `f9f56f6`, migration **0016**): **D24's central refusal exists** — `assertCapability` refuses a delegated token any of `PRIVILEGED`, checking SCOPE, then the privileged rule, then the token's own set, in that order and for stated reasons; and the ONE route wrapper holding the request records a `PendingAction`, which the 403 carries as a `$ref`'d representation in the error envelope so an agent can find what it must wait for (D23.7). **The catch is OUTSIDE `app.idempotent`**, which is what sitting 1's `[M5]` correction bought, and the test that reads the idempotency table is the ONLY one of eleven that can see the difference. **Its headline finding is that the plan's own second negative control — the ordering — cannot fail against any test that existed, including the ten this task wrote.** With the privileged rule moved after the token's capability set, all 31 tests in `delegation.test.ts`, `credential.test.ts` and `tokens.test.ts` stay green, because every one of them writes a token holding the privileged capability straight to the store — correctly, since D24 says *however it was minted* — and so none exercises the branch a REAL token takes. Task 4's mint route refuses a privileged capability, so **no token the platform can mint can hold one**; measured with a throwaway probe, the swap answers `403 FORBIDDEN` instead of `403 TOKEN_ACTION_PENDING` — not a weakened refusal but a DEAD END, in which no pending action is ever written and D24's loop cannot start for any real token. A twelfth test now asserts exactly that case, and both answers being `403` is sitting 3's F13 for the fourth time. It also found that **the plan's Step 2 prediction was wrong and hid a control that could not fail** — the first case answers `400 MEMBER_USER_NOT_FOUND`, not `201`, because `bio_student` has never signed in, so *the member was NOT added* held for a reason unrelated to D24 until the test signs that person in; that **`PendingActionList`, written here, publishes a schema no route answers** and belongs to Task 8; and that the envelope-schema control is caught by **`tsc`, not by any test**. **§7e's diagnostic is satisfied**: breaking `isPrivileged` now turns **11 tests red across 4 files**, from 2 of 1088 at the end of sitting 3. Nine negative controls were watched, each restored. `pnpm test:docker` **177, unchanged for the fifth run**, and `make demo-journey` green again because Task 6 changes the wrapper every `/v1` route runs through. **SITTING 5 (Task 7, alone) IS DONE TOO, 2026-09-18, WITH 12 FINDINGS** (`7465590`, `9ac051b`, migration **0017**): **D24's loop closes.** `POST /v1/pending-actions/{id}/confirm` and `.../reject` are interactive-only, the person answering must hold the capability THEMSELVES, and a confirmation grants that EXACT request — this token, this method, this path, this body — one retry, which the agent makes itself through its normal route. The route wrapper matches the retry's fingerprint to the confirmed row and hands `assertCapability` a `grant` nothing else can manufacture; `consumed_at` is stamped AFTER the handler resolves, so a transient failure does not burn a person's decision; and a retry after a rejection is answered `403 TOKEN_ACTION_REJECTED` carrying the person's own words, so an agent stops rather than loops. **Its headline finding is that TWO of its own nine new tests were green before the route they test existed** — their confirm call answered `404 ROUTE_NOT_FOUND`, so the request that followed was refused for the ordinary reason and the assertion under it proved nothing; a precondition that is not asserted is not a precondition, and that is the fourth consecutive sitting in which a control could not fail as written. **It also found that the plan's own Step 3 snippet leaves the grant unable to grant anything** — it falls through to the token's own capability set, which no real token holds, so D24's loop would have closed for fixtures and for nothing else; that **`recordPendingAction`'s reuse lookup is a read-then-insert — five CONCURRENT identical asks create five rows**, measured, which defeats the very thing it exists for and is carried to Task 10 as a correction because the fix collides with that task's expiry sweeper; that **the plan's control for *cannot be confirmed twice* cannot fail**, because the real guard is the state clause inside the UPDATE rather than the route's read; that **`EmptyRequest` has been published in the contract with no caller since P5a**; and that **the RUNBOOK's token section had been stale for two sittings**, still saying a token cannot authenticate. Thirteen negative controls were run, ELEVEN red and the two that could not fail both findings. `pnpm test:docker` **177, unchanged for the sixth run**, and `make demo-journey` green again. **SITTING 6 — Tasks 8 and 9, 2026-09-18, 12 findings — IS DONE TOO**: §26's queue exists as two reads (`GET /v1/projects/{id}/pending-actions` and `GET /v1/pending-actions/{id}`), where a person who may read the project sees every question and a TOKEN sees only the ones it asked; **D24's fourth privileged action — removing a member — is reachable for the first time**, and it is the first privileged route written AFTER Task 6, so the test that it inherits the central refusal without doing anything is the task's real deliverable, and it passes; and **§20's per-token rate limit has a reader at last**, taken in the one credential hook after the token is verified, so a forged token spends nobody's window and no route can forget the check. **It found that the plan's `204` is not expressible** — `SuccessStatus` is `200 | 201 | 202`, so a bodyless RESPONSE would need new machinery, and the removal answers `200` with the members as they now are; that **a strict `404` for a non-member makes the authorization matrix inexpressible**, so the removal is idempotent, which is right on its own terms because the caller can already read the membership; that **`api/rate-limit.ts` DID need a change the plan predicted it would not**, because each token's limit is its own; that **`rate_limit` had no unit stated anywhere** (settled: requests a minute, now in the published contract); and — **found by reading this ledger rather than the sweep checklist — that the defect-rate table below had NO P5b rows at all, five sittings running**, while ORIENTATION §2 claimed it had every plan and sitting. **TWO of the sitting's own four rate-limit tests were green before the limiter existed**, both being *"is not limited"* claims that are true of a platform limiting nothing — the fifth consecutive sitting in which a control could not fail as written. Seven negative controls for Task 8, all seven red on the named assertion. **SITTING 7 — Tasks 10 and 11, 2026-09-18, 15 findings — IS DONE TOO** (`9d05fd9`, `dfdfe94`, migration **0018**): §6's fourth `PendingAction` state is applied by a sweeper `src/index.ts` calls at boot, with the count on the boot line — and `boot.docker.test.ts` is the ONLY test in the repository that fails if that caller goes, which is the point of a task whose whole risk was shipping a sweeper nothing runs. **Sitting 5's F10 is discharged**: a partial unique index over the token and the fingerprint `WHERE state = 'pending'` makes the database refuse the second open ask, `onConflictDoNothing` hands the loser of a race the winner's row, and only the caller that wrote the row publishes the event. **But a boot-only sweep does not make that index safe** — a row past its own `expiresAt` that still says `pending` satisfies the predicate while the reuse lookup deliberately will not reuse it, so it would block the same question for ever; measured by adding the index alone and watching a test written two sittings earlier go red. The sweep therefore also runs scoped to the token immediately before the insert, which is why `expirePendingActions` takes a scope the plan does not mention. §16's authorization matrix now has D24's second dimension — four token actors beside the five session ones, **361 tests in 3.5 s** against `[M6]`'s projection of ~310 and ~6 s, so the file is not split — and `Expectation` had to become a (status, code) pair first, exactly as the hand-off predicted: with the privileged rows asserting a bare `403`, **nine cases pass while D24's loop cannot start**, which is sitting 4's F1 arriving in the suite itself. Completeness for the actor dimension is now **`tsc`** (`error TS2739`), stronger than the runtime check the plan asked for. It also added the **production** deploy row: the suite had only ever deployed to staging, so **the one route that authorizes `release:promote` had no case in it at all**, and a collaborator's right to deploy but not promote was asserted nowhere. **Its headline finding is that `.map(toToken)` passes the array index as a second argument** — giving `toToken` a `now: Date = new Date()` parameter, the shape `toPendingAction` already has, made `now` arrive as `0` and every token in every list read `expired: false`, including one that expired an hour before; only the expired-token assertion could see it. **And the plan's own `Promise.all` control could not fail on a cold pool**: `pg.Pool` establishes a connection per acquire, so the five asks serialise and the test passed with no index and no conflict handling — the sixth consecutive sitting in which a control could not fail as written. 160 token cases passed on the FIRST run, so the bearer header was withheld: **140 go red**, and the 20 survivors are exactly the rows claiming the credential makes no difference. Nine negative controls, all watched and restored. `pnpm test:docker` **178**, up one and predicted before the run, and run TWICE. **Its thirteenth finding came from the post-sweep check**: sitting 6 had left ORIENTATION §2 and §7e stating one fact with two values — how many consecutive sittings the LiteLLM list's "held" entry has gone stale for — and the same shape sat on the `docker rmi` refusal. Both are now stated in §2 alone, structurally, which is what §9's *a document that restates a number drifts from it* prescribes. **Two more came out of being asked whether a cold agent could work from ORIENTATION alone** (F14, F15): the same restated-number defect sat on a THIRD count — how many sittings the post-sweep check has found a defect in, which §6 gave as "four" and §7e as "six" against a record of seven — so a structural fix to one instance is not a fix to the class; and **§7e's ordered run list omitted rebuilding and restarting the control plane**, which is the one step a demo-through-the-edge sitting rests on, while the fact sat in a *What will surprise you* bullet where no reader acts on it. **SITTING 8 — Task 12, 2026-09-18, 16 findings — IS DONE TOO** (`5955dd6`, `03dedc8`, no migration): **`make demo-token` runs D24's whole loop end to end through the edge**, on its own project `token-app`. An instructor signs in with CWL and mints a delegated token; an agent holding nothing but that token builds the project, releases it, deploys it to staging and is answered by the running app — while being refused the fleet, its own project creation, and a promotion to production. It then asks to add a member, is handed the question, the instructor confirms it in their own session, and the agent's own retry succeeds ONCE; a fresh ask is REJECTED in the instructor's own words and the token is revoked. **This is the first client any route in this plan has had outside `app.inject`, and both of its worst findings were in the CLIENT** — invisible to everything server-side, which is P5a sitting 10 finding 8's gap behaving exactly as §9 says it does. **Its headline finding is that `subscribe` could not carry a delegated token at all**: Task 5 gave `createManifestClient` a `token` and nothing gave the stream one, because until now no client of `@manifest/contract` held a token — so an agent could start a build through the generated client and had nothing to watch it end on, while the route had accepted a bearer all along and sitting 1's `[M3]` had already measured it surviving the edge. **And the journey's import boundary test matches English prose**: `\bfrom\s+['"]…['"]` hit *indistinguishable from "the token was minted without …"* inside a doc comment and turned `pnpm test` red on a file with no forbidden import — §4's *a `process.env` scan counts COMMENTS* in another guise, fixed with the same scanner and given two assertions that stop it passing vacuously. **THREE of its five negative controls answer `403` for the WRONG REASON** — the privileged rule disabled makes step 6 a DEAD-END `403 FORBIDDEN` (sitting 4's F1 reproduced in the acceptance), confirm reverted to `requireActor` answers `403 TOKEN_ACTION_PENDING`, and the fleet reverted answers `403 FORBIDDEN` — so a status-only demo would have passed all three. **And its own no-bearer control reported ONE red check**, because step 3's first read went through `unwrap`, which throws and ends the run before the claims underneath it are made; step 3 now reports instead, and the same control reads SIX. The demo's first assertion about the credential was also wrong — `mft_<id>_<secret>` embeds the row id with its dashes STRIPPED — which only asserting the shape could have found. It also predicts, in advance, that **Task 13's control (a) is invisible to the acceptance** for the same reason (c), (d) and (e) are: the demo mints through the route, which refuses a privileged capability by name. Six controls watched and restored; `make demo-journey` green, all eight steps. **SITTING 9 — Task 13, the acceptance, alone and last — IS DONE, 2026-09-18, WITH 11 FINDINGS, AND P5b IS EXECUTED.** `make demo-token` is step 9 of `scripts/offline-acceptance.sh` and ran green **three times** — from a truncated database, on the re-use path, and from an `echo reset | make reset` machine — with **twelve negative controls watched and restored**, the working tree proved clean between each. **Sitting 8's prediction that Task 13's control (a) would be invisible is WRONG, and in the direction that matters**: a token that does NOT hold the privileged capability is refused by a different rule with a different code, so moving D24's rule after the token's own set turns three checks red in steps 5 and 6 — and every real token is that token, which is the case sitting 4 added its twelfth test for. **Control (b) is invisible to all 1342 tests AND to the acceptance**, so the token secret's constant-time comparison — asserted by nothing — is now asserted at the source, watched failing three ways, and its first draft could not fail because a `not.toMatch` named the operands in the wrong order. **After `make reset` the host could not reach the edge while a container could** (11 of `make verify`'s 51 red, all `Recv failure`); `docker restart manifest-caddy` cleared it, and it did not reproduce under two cheaper triggers — remedy in the RUNBOOK. **One `pnpm test:docker` run recreates exactly the seven dead app networks and the volume cleared by hand the same day**, so the hand-over is now `scripts/dead-app-resources.sh`, which re-derives. **Next: P5c — the clients — WRITTEN 2026-09-18 and EXECUTING; **the P5c row below is the maintained record of how far, and this finished plan's row deliberately no longer says** — it read *"the next job is its sitting 2"* for three sittings after that stopped being true.** | a token runs the build loop and is refused the privileged four, each refusal a `PendingAction` a human confirms |
| **P5c** | 1c | **The clients** — `manifest-mock`, `console/` with its import boundary, the CI acceptance script. **WRITTEN 2026-09-18 — 14 TASKS IN NINE AGREED SITTINGS of one session each ([`2026-09-18-p5c-the-clients.md`](./2026-09-18-p5c-the-clients.md)). EXECUTED AND GREEN — ALL 14 TASKS, IN NINE SITTINGS, FINISHED 2026-09-19, 106 findings. PHASE 1c IS COMPLETE.** The per-sitting counts are in THE DEFECT-RATE TABLE BELOW AND IN THE PLAN'S OWN SITTINGS TABLE — not here, because this row said "sittings 1, 2 and 3 are done" for the whole of sitting 4 while describing sitting 4 further down the same row. Sitting 1 (Task 1, the measurements — alone and first) ran on 2026-09-18 with 19 findings** ([`spikes/p5c-baseline/`](../spikes/p5c-baseline/README.md)), **sitting 2 (Tasks 2–3, the one sitting with the network on) on 2026-09-18 with 10 findings, and sitting 3 (Task 4) on 2026-09-18 with 9 findings. Sitting 4 (Tasks 5–6 — my projects, creating one, and the project screen with its live stream) IS DONE, as are sitting 5 (Tasks 7–8, the two streaming screens) and **sitting 6 (Tasks 9–10, request production, the fleet and delegated tokens) and sitting 7 (Task 11, §26's queue) — ALL NINE ARE DONE, with 19, 10, 9, 9, 13, 12, 8, 11 and 15 findings.** See below.** **SITTING 3 SERVED THE CONSOLE AND §22 STEP 1 IS CLICKED**: `https://console.manifest.internal` is the reference console, not a placeholder, and Rich signed in with CWL in a browser and saw **Test Instructor `ins000001`** with the role and email `GET /v1/me` returned. Its sharpest finding is about the plan's own honesty: **Task 4's control table said no test sees the Caddyfile's console line — "the honest statement of this task's coverage" — and TWO OF THE FOUR PLATFORM GATES SEE IT.** `make doctor` read `CLAIMED BY SOMETHING ELSE: 7104` the moment a console ran on §21's own port, and `make verify`'s console check asserted the placeholder's literal words; both went red on their first run after the change. **The first is the identical defect this project fixed for port 7100 on 2026-09-07** — `doctor.sh` still carries the comment saying so — **and the same remedy applies: identify the process by ASKING IT, never by matching a name.** The verify check kept its question (did the HOST reach the console SITE, rather than the wildcard or `@outside`?) while losing its string, and now passes whether or not a developer's `vite dev` is running, because `make verify` is a platform check. Sitting 3 also found that **`signOut` never checked its answer** — it awaited `POST /auth/logout` and left for `/` whatever came back, so a refused sign-out reloaded the page and left the person signed in with nothing saying so — and that **`response.ok` would not have been enough**, because the console's own Vite server answers `GET /v1/me` with `index.html` and **200** when the console is wrongly reached at `127.0.0.1:7104`. It keys on `204`, and six Node tests with no DOM watch both directions.** **All ten of sitting 1's measurements ran, all nine `(T1: M<n>)` markers held, and NO task boundary moved, so the nine-sitting split stands.** **Sitting 2 made `packages/console` (React 19.3.0 + Vite 8.3.0) and `packages/mock` exist and put all four gates on them, and wrote the console's import boundary before a single screen** — two enforced rules, each read twice and each watched failing, including the half a lint rule cannot see: a screen that calls `fetch('/v1/projects')` imports nothing, and `pnpm lint` stayed green through exactly that while the test named the file. **It found that Task 2's own steps are in the wrong order** — `pnpm --filter @manifest/console add` answers *"No projects matched the filters"* because Step 2 installs into packages Step 3 creates — **and that Task 3 cannot go green as written**, because `main.tsx` is the only console file with an import and the boundary's *"read more than one file"* control therefore fails until `auth.ts` has a caller. **Nothing after this sitting may install a package.** **The headline is that §8's `stream_close_delay` question — open since 2026-09-16, across four plans — IS ANSWERED AND CLOSED: an app's WebSocket IS cut by an unrelated config reload** (`CLOSED 1001` 2 ms after an unrelated route was inserted; `SURVIVED 17971 ms` with the field), **so `routing/caddy.ts`'s `buildRoute` now sets `stream_close_delay: 3_600_000_000_000`** and a test asserts the value, not merely its presence. **And the plan's OWN snippet for that measurement would have answered Rich backwards**: it drives the Caddy admin API with node's `fetch`, which undici gives `Origin: ''` and Caddy refuses `403`, and it checks neither `r.ok` nor `r.status` — so it would have printed *"unrelated route inserted"*, then *"SURVIVED"*, and closed §8 as *not a problem* on a reload that never happened. Four more corrections landed on Tasks 2, 4, 13 and 14: `ajv-formats` must be installed in Task 2 or never (185 format assertions, and Ajv v8 implements none); the contract's `exports` map points `tsc` at `src/` and Vite at `dist/`, so a stale `dist/` ships silently; `streamProjectEvents` IS one of the document's 34 paths rather than a 35th operation beside them, which is Task 13's coverage-gate arithmetic; and `manifest_login` expires in **ten minutes**, which is a trap for Task 14's shared run where a human types the password. Written from [the P5 brief's §10, *What P5c INHERITS*](./2026-09-16-p5-brief.md), whose subsection *The one thing to get right first* says that §17's Phase 1c row is NOT P5c's scope — P5a and P5b already shipped four fifths of what that row lists, and P5c's share is the three deliverables above. **Rich decided three things on 2026-09-18 (its R1–R3):** nine sittings, the LEANER of three splits offered (eleven was recommended, and the cost was stated — sitting 5 carries both streaming screens); **§8's `stream_close_delay` question is answered by a MEASUREMENT in Task 1** rather than by reasoning, because the console's own stream is already safe behind the console site's `1h` and what the absence breaks is an app holding its own socket; and the **clicked half of the acceptance is SHARED and recorded** — the agent drives Chrome and reads every page, Rich types every password, because the Chrome extension will not (ORIENTATION §4). Its own fifteen decisions include: the console reaches the API through `@manifest/contract` and nothing else **except the two unversioned sign-in endpoints, which live in one file a test polices** (a lint rule cannot see a `fetch`); **every API call is a function in one file**, which is what makes D22's coverage gate, the import boundary and a DOM-free Node test of the console's calls all readable from one place; **no timer for the pending-action sweeper** — the decision P5b left to this plan — because the queue screen renders a lapsed question from `expiresAt` and needs no swept state; **no DOM test tier** and **no CI workflow file**, both named with what they cost. **Its self-review caught eleven**, among them a console that named CSS classes no file defined, a control listed in Task 4 that cannot fail until Task 6, and a coverage gate that can be disarmed by its own exemption list **SITTING 4 — Tasks 5 and 6, 2026-09-18, 9 findings — IS DONE TOO** (`f56409b`, `10c9c30`, no migration, no route): **§22 STEPS 2 AND 3 ARE CLICKED.** A signed-in person creates a project by typing a name checked while it is typed, choosing `node-ts-mongo@1` and the `proof-app` starter and answering §24's audience question, and lands on a project screen whose Activity panel holds a LIVE socket carrying the three events every project already has. **The liveness was proved rather than assumed** — `status: 'live'` only says a `control` frame arrived — by publishing a `token.minted` from a terminal and watching it appear in the open tab at `0s ago`, while the same event on ANOTHER project did not appear. **Its headline finding is a wrong render no gate can see**: `SlugCheck.reasons` is an array of OBJECTS, so the plan's `(check.reasons ?? []).join('; ')` puts `[object Object]` on the screen, and it typechecks, lints, formats and builds because `Array.prototype.join` accepts any array — measured against the real API before the screen was written. **Two halves of one rule disagreed**: the ESLint boundary regex allowed `./` and not `../`, so the console's first subdirectory made every screen a lint error while the boundary TEST, which resolves the target and checks containment, stayed green; widened, and the widening watched not to weaken anything (an escaping `../../../control-plane/…` import leaves `pnpm lint` exit 0 and turns the test red). **And nothing asserted that the boundary scanner DESCENDS** — with the recursion removed all three tests stayed green while every file under `src/screens/` went unread, which is sitting 2's F7 one level up; a fourth assertion now says so. **Two of the plan's own controls could not fail.** The idempotency-key row names the wrong consequence: `slug` is UNIQUE, so a double-click cannot create two projects however the key is made — measured, one project with a fresh key per submit — and what the key actually prevents is a **spurious `409 SLUG_TAKEN` shown to the person who just succeeded** (same key twice → `201` twice with the same id; different keys → `201` then `409`). And **Task 6's `stream_close_delay` row DID NOT FIRE**, measured two ways with the running config verified to hold zero occurrences of the field and `srv0` confirmed to be the only server: the console's stream stayed `live` through a full Caddyfile reload AND through the admin-API route change a deploy makes, and was proved still alive afterwards. That is in tension with P5a sitting 2 and this plan's own M8, **the difference is not isolated and was deliberately not guessed at**, and nothing in it argues for removing the field — but Task 4's row 1 has now gone unwatched for a second task running. It also found that **`POST /v1/projects/{id}/spec` publishes no event** where creation publishes `spec.validated`, so a re-validation is invisible to a console that never polls (D23.2) — a finding about the API, recorded and not fixed, because this plan changes no route; that a Caddyfile COMMENT is not a config change, so `make up` printed *Caddyfile changed — reloading the edge* while the edge logged *config is unchanged*; and that **the gates destroy the clicked state**, since the controls run after the commit and so after `pnpm test` truncates — which paid for itself, handing the plan's control row 2 honestly as `closed 1006`. **SITTING 5 — Tasks 7 and 8, the two streaming screens, the heavy one Rich was warned about — IS DONE, 2026-09-18/19, 13 findings** (`4b464d1`, `abe9e72`; no migration, no route, no spec change): **§22 STEPS 4 AND 5 ARE CLICKED, AND STEP 6 AS FAR AS THE SIGN-IN** — step 6 also says *write a note; ask the LLM*, which was not exercised and is `make demo-ai`'s ground and Task 14's. A person clicks *Build* and watches BuildKit's output arrive line by line, the build ends `succeeded` with no reload, they release it, deploy it to staging watching four states arrive live, open the app's URL and sign in to the running application with CWL. A redeploy answered 14 consecutive `200`s as the same person from the app's own tab — P4c's property, watched from a browser for the first time. **Its headline finding is that the stream alone is not the log**: `LogFrame` is never replayed, which the document says and `recentFramesFor` proves by selecting from `events`, so a screen opened after a build shows nothing unless it also reads `getBuildLog` — measured, 74 lines on screen against 0 log frames in the replay — and the plan's Task 7 never mentions that read. **Three of the plan's own claims were wrong and are corrected in place**: `<Refusal>` never rendered the envelope's `launchReadiness` although Task 4's own doc comment said it did and Task 8 relied on that sentence (6 items in the envelope, 0 on screen); an empty `StartBuildRequest` does NOT build the repository's HEAD but the last VALIDATED manifest's commit (`body.commitSha ?? spec.commitSha`); and **Task 7's control row 3 cannot fail**, two ways over — the replay/live overlap it describes cannot occur, and with the sort removed the screen was still in perfect order because nothing passes `tail`. **`createRelease` publishes no event**, the second instance of sitting 4's shape, so the Deploy panel is told by the Builds panel rather than by the platform. **The sharpest defect was the screen's own**: what is SERVING and what the last ATTEMPT did are two different facts, and the first draft got both wrong — a failed deploy is a `200` whose state is `failed` while the previous instance keeps serving, measured with the stream ending `instance.failed` while the environment answered `healthy` on the release before it. **Also measured: changing `runtime.port` cannot make a deploy fail**, because §8 injects the same port into the app, so the app listens exactly where the probe dials; the lever is the health PATH, and only because the proof app 404s where both fixture apps end in a catch-all 200. **SITTING 6 — Tasks 9 and 10 — IS DONE, 2026-09-19, 12 findings** (`1623e68`, `21d3100`, and `5d4c785` for F12; no migration, no route, no spec change): **§22 STEP 7 IS CLICKED**, and D24's credential class is operable by a person. A signed-in person reads §13's first-launch checklist with every item's state, reason, owner and the plan that builds it — seven items, because a `large_course` audience adds §24's load rehearsal — mints a delegated token and is shown its secret exactly once, lists it, revokes it, and an administrator reads §26's fleet. **The checklist's two paths were measured BYTE-IDENTICAL** — `GET /v1/projects/{id}/launch-readiness` against the production deploy's `409` envelope — re-proving P5a sitting 11's property rather than assuming it, and both now render through one component. **Its headline finding is a renderer that lied about every future instant**: `<Ago>` clamped its difference at zero, so a token expiring in thirty days read **`expires 0s ago`** beside a pill correctly reading `active`, with `tsc`, ESLint, Prettier and all 1355 tests green through it — both fields are `string`, so no gate here can tell a past instant from a future one. It is now one direction-aware `<Instant>`, because two components would put the choice back on the caller. **The D22 finding §7e predicted is confirmed**: `MintTokenRequest.capabilities` is a flat enum of eleven that marks none of D24's privileged four, naming them only in prose no client can read, so the console must restate a platform rule — the eleven ARE held to the document by `tsc` in both directions (watched failing both ways), the four are not, and the fix belongs to the document as `x-manifest-privileged`. **`revokeToken` publishes no event**, the third instance of the shape after `validateSpec` and `createRelease`. **Two of the plan's own control rows were weaker than they read**: Task 9's row 3 cannot fire, because both formulas answer `false` today AND the formula it proposes is not the plausible client re-derivation; and Task 9's row 2 appeared to be caught by Prettier until the leftover blank line was tidied, after which all four gates passed a checklist showing `not_built` with no reason at all. **Also measured, and new to §4**: Caddy's internal PKI issues a **12-hour** leaf over a **7-day** intermediate, so a browser tab left open across a longer sleep shows `ERR_CERT_DATE_INVALID` on a chain `openssl` and `curl` both accept — a new tab clears it, and the edge is not at fault; and **the console's sign-out ends Manifest's session and leaves the IdP's alive**, so the next *Sign in with CWL* silently returns the same person with no prompt. **A TWELFTH FINDING CAME AFTER THE CLOSE, FROM RICH DRIVING THE CONSOLE BY HAND**, which is what a reference console is for: he built a project, watched BuildKit print `#12 DONE`, pressed *Release* and was answered `409 RELEASE_BUILD_NOT_DEPLOYABLE`. **The platform was right** — `scanImage` runs inside `driver.buildImage` after BuildKit returns and takes no `onLog`, so §12's scan is **completely silent** and the row stays `running` for it. Measured twice: **11.29 s and 9.70 s** between the last log line and `build.succeeded`. The screen now says so while a build is not `succeeded`, reading the resource rather than the log, **with the button left enabled** because a transient `disabled` sticks if a frame is missed. **No API gap** — `GET /v1/builds/{buildId}` already answers `status` and `imageDigest` — **but the scan window is invisible to every client**, which is a platform finding recorded for whoever next opens §12. **SITTING 7 — TASK 11, §26'S QUEUE — IS DONE, 2026-09-19, 8 findings** (`aec8b90`; no migration, no route, no spec change, and no Docker tier owed or run). **D24's loop is operated by a PERSON for the first time**: an agent holding a token minted by clicking was refused `403 TOKEN_ACTION_PENDING`, the question reached the queue **576 ms later with no reload**, a person confirmed it, the agent's own retry with the same `Idempotency-Key` answered **201**, a retry with a FRESH key made a new question instead of succeeding, a rejection's sentence reached the agent **verbatim** as `403 TOKEN_ACTION_REJECTED`, and one question was left waiting. **Its headline finding contradicts both the plan and §7e**: they said Task 11 would be the first caller of `<Refusal>`'s `pendingAction`, and **it can never have one** — both envelopes carrying that field are raised only inside `assertCapability`'s `actor.credential === 'token'` branch, and the console is always a session, so the renderer would be the no-caller shape §9 names four times. It is not built, and `ui.tsx` now says why. **`consumeAction` publishes no event and neither does `addMember`** — the fourth and fifth instances of the shape after `validateSpec`, `createRelease` and `revokeToken` — so *has the agent spent its one retry?* cannot arrive on the stream, which is what gives `getPendingAction` a real caller. **The three `pending_action.*` events DO publish**, checked rather than assumed, so this is the first screen in the plan whose own writes reach every watcher. **Both of the plan's fireable controls fired**: `displayState` reverted rendered a lapsed question as `pending` with a Confirm button that answers `409 PENDING_ACTION_RESOLVED`, and with the socket closed a fourth question did not reach the screen in 18 s against 576 ms live. **Also found**: a `403 CSRF_ORIGIN_REFUSED` stood in for a capability refusal because zsh does not word-split an unquoted variable — a 403 for the wrong reason in exactly the place this project asserts 403s; `<Instant>`'s unit boundary at 86,400 s renders two questions asked 34 s apart as `1d` and `24h`; and `PendingActionResolvedError`'s hint says *somebody has already answered this one* for a row that merely expired. **SITTING 8 — TASKS 12 AND 13 — IS DONE, 2026-09-19, 11 findings** (`01225cb`, `58107aa`, and a third commit for the repair below; no migration, no route, no spec change). **A FRONT-END DEVELOPER NEEDS NO PLATFORM AT ALL**: `packages/mock` serves all 34 operations of the published contract from hand-written fixtures in one `node:http` process, with a scripted WebSocket, and the console was driven against it **in a browser** through Vite's proxy — signed in with no IdP, twenty log lines arriving, §12's silent scan window, §14's Incident, §26's queue with all four states on screen, the fleet's `403`. Its routing table's PATHS COME FROM `openapi.json` itself, compiled to regexes at startup, so the mock's idea of where an operation lives cannot drift from the contract's; every response body is validated against the document on its way OUT as well as in `validate.test.ts`; and `packages/console/src/api.test.ts` drives the console's whole data layer against it in Node with no DOM, so a fixture the console cannot consume fails a test rather than a demo. **D22's coverage gate is green with `DELIBERATELY_UNCALLED` EMPTY** — all 34 operations have a caller — and was watched failing three ways, because §7e warned it would be green on arrival and a gate nobody has seen fail is not a gate. `scripts/ci-acceptance.sh` and `scripts/demo-console.sh` are the acceptance's two halves, `@manifest/contract` is **1.0.0** (P5a Decision 8's reservation, spent), and `make ci-acceptance` was RUN: both headless journeys green over the new version. **Its headline finding is that `make doctor` failed `CLAIMED BY SOMETHING ELSE: 7102` — the THIRD time on that one check after 7100 in 2026-09-07 and 7104 in 2026-09-18 — and `doctor.sh`'s own comment had predicted it by name and said Task 12 was the task that must fix it.** It did not, until the first real `make ci-acceptance` run found it. Fixed by ASKING the mock, as both times before: it is sent a path the DOCUMENT DOES NOT DECLARE and answers `404` with its own name — `/v1/me` would not do, because the mock answers that with the same `UNAUTHENTICATED` envelope the control plane does. **Also found**: a token fixture listed `build:run`, which is not a capability, and NEITHER `tsc` NOR Ajv can see that, because `MintTokenRequest.capabilities` is a closed enum of eleven while `Token.capabilities` — the READ schema — is a bare `array<string>` (a finding about the API, the second instance of sitting 6's shape); **the same source file is typechecked under TWO module resolutions and the correct ajv import differs in each**, the named import being the only form right in both; the plan's *missing `Idempotency-Key` is `400 REQUEST_INVALID`* is wrong (the platform answers `IDEMPOTENCY_KEY_REQUIRED`, and refuses a key under eight characters); **a fixed DEADLINE made the queue screen unreachable**, because the only `pending` row had already lapsed and Decision 8's `displayState` correctly rendered it expired with no buttons; a staging Incident rendered under `sandbox` because the routing table ignored its path parameter; and the plan's own Break row 1 is caught by `tsc` too, so it proves the validator is connected to the fixtures and nothing about what Ajv adds. Eleven negative controls, all eleven watched firing — including **Decision 12's**: with one test file renamed away `pnpm test` exits **0** with seven fewer tests, which is why the CI script asserts counts. `pnpm test:docker` was OWED and run, because the doctor repair touches `infra/lib/common.sh` and `routing/edge-source-refusal.docker.test.ts` reads it. **SITTING 9 — TASK 14, THE ACCEPTANCE, ALONE AND LAST — IS DONE, 2026-09-19, 15 findings, AND P5c IS EXECUTED.** §16's Acceptance tier is met by **two independent clients over one contract**: `make ci-acceptance` ran **three times** — the baseline machine, the same machine again, and an `echo reset | make reset` machine — each `0 failed, 0 moved`, and **§22's journey was CLICKED end to end, all sixteen rows**, with the agent driving Chrome and Rich typing every password (R3), recorded as a 50-frame GIF. **Step 4's decision is Rich's and is applied**: `scripts/offline-acceptance.sh` gains a TENTH step, the console's preflight behind `MANIFEST_CONSOLE_PREFLIGHT_ONLY`, because nothing in its nine steps had ever fetched the console's own document — measured by extracting every URL the script requests. **Its headline finding is one only a person clicking could reach: signing out of a deployed app leaves you on a raw JSON `404`.** Manifest's own SP publishes `/auth/logout` as its Single Logout URL (`sso/entity.ts:117`) and that path answers **`POST` only** (`api/unversioned.ts:22`), while SAML's HTTP-Redirect logout binding sends a **`GET`** — measured both ways, `POST` → `204`, `GET ?SAMLRequest=` → `404` — so the IdP's logout chain 404s against Manifest and Manifest's own session is never ended. **1376 tests, doctor 18/0, verify 51/0 and three green `ci-acceptance` runs pass through it**, because no tier signs out of an app in a browser: Decision 7's stated cost, collected. **Step 1's own premise was overturned**: it asks for three machine states and the script normalises all three into one, because `pnpm test` truncates before the demos *by design* (`ci-acceptance.sh:117`), so all three runs produced **identical** summaries and the predicted count difference does not exist — and the runs take **228/221/225 s**, not the ~15 minutes both documents budget. **Three findings are about the checklist rather than the platform**: it names *"Instructor One"*, which is the MOCK's fixture (the platform says **Test Instructor**); row 8's *"write a note"* has **no user interface at all**, so that half is `make demo-ai`'s; and *"sign the student in before anything needs a member"* reads as though signing into the APP counts — **it does not**, the app and Manifest being different SPs with different user stores, measured as `count(*) = 1` in `users` after the app sign-in, and discharged with an incognito console sign-in. **Five of six negative controls were measured**, including the two the plan predicted invisible: `DELIBERATELY_UNCALLED` given all 34 operations leaves `coverage.test.ts` **green**, which is Decision 15's honest limit, and `stream_close_delay` deleted from the Caddyfile leaves the unit tier **1376 green**. `displayState` reverted proved load-bearing for **three** things — the pill, the buttons and §26's health number — rendering a lapsed row as `pending` while its own line read `expires 2h ago`. **(b)'s clicked half is the one control not measured**, and is recorded as such. **AND THEN F11 WAS FIXED, ON RICH'S INSTRUCTION RATHER THAN DEFERRED TO P6** (`b23674b`, 2026-09-19) — which is why sitting 9 reads SIXTEEN findings above and not fifteen. `GET /auth/logout` now answers the IdP's HTTP-Redirect LogoutRequest, validates its signature before ending anything, and returns a signed LogoutResponse; **single logout works end to end, proved in a browser against the real IdP** (`LogoutRequest arrived (536 chars)` → `ACCEPTED — session cleared`, the app landing on its own page instead of raw JSON and the console tab going to the sign-in screen). **IT TOOK TWO FIXES, AND THE SECOND IS THE LESSON (F16): the first passed every test and was still broken against the real IdP**, dying in `inflateRawAsync` with *"unexpected end of file"* — `+` is a literal character of the base64 alphabet, every FORM decoder reads it as a space, and `Buffer.from(x, 'base64')` silently drops spaces, so the deflate stream arrived short. The redirect binding's values are URI components, not form fields. **Every test missed it because they all fired GARBAGE at the route and asserted a refusal — and a route that refuses everything passes all of them.** Rich asked whether it had been tested in a browser; nothing else would have caught it. Gates after the fix: `pnpm test` **1390 in 108 files**, `pnpm test:docker` **178 in 29** run twice, doctor 18/0, verify 51/0. | the §1 journey, clickable, driven twice over one contract |
| **P6–P11** | 2 | **SEVEN plans since 2026-09-19, listed below** — P6 split into P6a and P6b on D9's own two clauses — **P6a IS EXECUTED (2026-09-22) and P6b IS EXECUTED (2026-09-23, all twelve tasks in Rich's seven sittings; its acceptance, `make demo-releases`, passed three times and was clicked by a person) — D5's GitHub source driver, next in Rich's order, IS EXECUTED (2026-09-25, [all 15 tasks in Rich's eight sittings](./2026-09-24-d5-github-source-driver.md); its acceptance, `make demo-github`, passed three times and was clicked by a person) — THE AUTHORING API, next in Rich's order, IS EXECUTED (2026-09-27, [all 13 tasks in the ten sittings Rich approved](./2026-09-25-authoring-api.md); its acceptance, `make demo-authoring`, passed three times on EACH driver and was clicked by a person) — and THE FRONT-END ENABLEMENT PLAN, next in Rich's order and folding in Spec action 1's recent-output read, IS EXECUTED (2026-09-29, [all eighteen tasks in fifteen sittings](./2026-09-27-front-end-enablement.md), its ten spec actions Rich's and applied; its acceptance, `make demo-frontend`, passed three times on EACH driver, inside `make ci-acceptance`, seven negative controls seen red, and was clicked by a person). — and THE FACULTY FRONT-END'S LAUNCH PATH (FE-6, FE-25), next in Rich's order, IS EXECUTED (2026-10-02, [all nineteen tasks in fourteen sittings](./2026-09-29-launch-path.md), its ten spec actions Rich's and applied; its acceptance, `make demo-launch`, passed three times on EACH driver, inside `make ci-acceptance`, its controls seen red, the real leg run, and a launch clicked by a person). — and *FACULTY-READY*, next in Rich's order, IS EXECUTED (2026-10-03, [all eighteen tasks in eight sittings](./2026-09-30-faculty-ready.md), its six spec actions Rich's and applied; its acceptance, `make demo-faculty-ready`, passed three times on EACH driver and inside `make ci-acceptance`, eight negative controls seen red, and was clicked by Rich). THE UBC AI GATEWAY AS MANIFEST'S UPSTREAM PROVIDER IS EXECUTED (2026-10-04, [`2026-10-03-ubc-ai-gateway.md`](./2026-10-03-ubc-ai-gateway.md)) — and MANIFEST'S DATA CLASSES AS UBC'S U1 LEVELS IS EXECUTED (2026-10-04, [`2026-10-03-u1-classification.md`](./2026-10-03-u1-classification.md)); and THE MANIFEST TEAM'S STEP — FE-46, FE-47, FE-5 AND FE-53 — IS EXECUTED (2026-10-08/09, [eleven tasks in five sittings, inline, in the coordinated run](./2026-10-03-fe46-fe47-fe5.md); its acceptance, `make demo-launch` and `make demo-token`, passed three times on each driver it runs on and from a `make reset` machine, inside `make ci-acceptance`, six controls seen red, and the team's step was clicked by Rich); A1 IS EXECUTED (2026-10-13/14, eight sittings, Rich's click included — its own section has the sittings); THE GENTLER TEST TIERS ARE EXECUTED (2026-10-14/15, three sittings, Docker Desktop at 6 CPUs — their own section); P11, THE ADMINISTRATOR'S CONSOLE, IS EXECUTED (2026-10-15/16, [thirteen tasks in nine sittings](./2026-10-14-p11-admin-console.md), a parallel lane beside B in a git worktree, three landings; its acceptance, `make demo-admin`, made a step of `make ci-acceptance` and of the offline acceptance, its controls seen red, and clicked by Rich — its row below); B is executing, then FE-32, Phase 3, A2, the vulnerability database in the console and FE-45** — the P6a row below has the record, and this cell deliberately names no sitting (it named *"sitting 8"* for the whole of sitting 9 and into sitting 10 — found by P6a sitting 10's sweep). P6a IS BRIEFED** ([`2026-09-19-p6-brief.md`](./2026-09-19-p6-brief.md)), which records the three decisions Rich made that day and sizes the whole of P6 at 18–24 tasks | P6a: an app reaches production with every blocking item honestly met |

**P1 and P2 are both EXECUTED and green (2026-09-05).** P2's 21 tasks
ran in three sittings — 1 and 9–11 on 2026-08-31, **2–8** and then **12–21** on
2026-09-05, finding **20** and **27** defects respectively.

**P3 is EXECUTED and green — all 19 tasks, 2026-09-07.** The 2026-09-04 hold was
then discharged and **P4 was split into P4a and P4b (Rich's call, 2026-09-07).**

**P4a IS EXECUTED AND GREEN: all 15 tasks, finished 2026-09-09. P4b IS EXECUTED AND GREEN:
all 16 tasks, finished 2026-09-15. P4c — zero-downtime redeploys — IS EXECUTED AND GREEN: all 11 tasks in eight agreed sittings, finished 2026-09-16, 70 findings. The platform redeploys an app without interrupting anybody or signing anybody out, and `make demo-redeploy` — 24 assertions — is green from a `make reset` machine. P5 is three plans since 2026-09-16, and the first, P5a, is WRITTEN (2026-09-16): 17 tasks in twelve agreed sittings. Its sitting 1 — Task 1, the measurements — is done (2026-09-16, 9 findings, no platform code changed), and so is sitting 2 — Tasks 2–3, the API under `/v1` and through the edge at `https://console.manifest.internal` (2026-09-16, 16 findings), and so is sitting 3 — Tasks 4–5, CSRF by `Origin`, a sign-in bound to its browser, and the error-code registry (2026-09-16, 15 findings), and so is sitting 4 — Task 6, `defineRoute`, the generated OpenAPI document and its drift test, `GET /v1/me` the first converted route (2026-09-16, 7 findings); and so is sitting 5 — Task 7, `@manifest/contract` generated from the document and `make demo-journey` at step 1 (2026-09-16, 4 findings); sitting 6 — Tasks 8–9, projects, environments, members and specs as public representations with the two missing reads, then §23's reserved labels and `GET /v1/slugs/{slug}` (2026-09-16, 13 findings); sitting 7 — Tasks 10–11, blueprints with starters (the proof app is `node-ts-mongo@1`'s first) and the knowledge pack over `/v1`, then a project created from its skeleton and a starter for a stated audience, saying so on its stream (2026-09-16, 18 findings); sitting 8 — Task 12, every event payload a schema enforced where it is written, the stream in the contract, and `subscribe` (2026-09-17, 15 findings); sitting 9 — Task 13, builds that answer `202` and finish on the stream, a build a restart interrupted failed at boot, and §12's scan recorded on every build (2026-09-17, 18 findings); sitting 10 — Task 14, releases, deploys and Incidents as representations with every `/v1` route now a definition, and `instance.provisioning` and `instance.starting` stored and streamed (2026-09-17, 10 findings), which took `make demo-journey` through §22 step 6; sitting 11 — Tasks 15–16, §13's `LaunchReadiness` computed and read-only, the first administrator out of band with `audit.role_changes`, and §26's fleet (2026-09-17, 13 findings), which took `make demo-journey` through **step 8**; and sitting 12 — Task 17, the acceptance, 2026-09-17, 8 findings — which ran it green **three times, the third from a `make reset` machine**, put it in the offline acceptance as step 8, and watched thirteen of its fourteen negative controls. **P5a IS EXECUTED.** P5b — delegated tokens and pending actions (D24) — was **WRITTEN the same day**: [13 tasks in nine sittings](./2026-09-17-p5b-delegated-tokens.md), and **its sitting 1 — Task 1, the measurements — IS DONE, 2026-09-17, with 11 findings**, which corrected five of its tasks: a token would have escaped its scope on `GET /v1/projects`, Task 6 as drafted would have deadlocked D24's confirm-and-retry loop through the idempotency cache, and `db/client.ts`'s error hint was telling readers to connect as the superuser (fixed, `8d11025`). **Its sitting 2 — Tasks 2–3 — IS DONE TOO, 2026-09-17, with 14 findings**: D24's privileged four named once with §20's alignment test, `release:promote` separated from `release:deploy` and asserted before the launch gate, and migration 0014's two token tables with the `tokens/` module — and it found the plan's own token parser would have refused 47.5% of its own tokens, and that the plan's own TRUNCATE negative control cannot fail. **And its sitting 3 — Tasks 4–5 — IS DONE TOO, 2026-09-17, with 15 findings**: a token is minted, listed and revoked in an interactive session, and **an agent holding one authenticates with it** — one `onRequest` hook, two credential classes, and `requireSession` makes an interactive-only route a `tsc` error rather than a remembered check. It found that the contract layer could not carry a bodyless mutation at all (`DELETE` was a `400` before its handler and an ungenerable document), and that three of its own negative controls answer `403` for the wrong reason, so every refusal now asserts its code. **And its sitting 4 — Task 6, alone — IS DONE TOO, 2026-09-18, with 10 findings**: **D24's central refusal exists**, with the `PendingAction` it creates carried by the `403` itself, the catch OUTSIDE `app.idempotent` so a confirmed retry can reach the handler, and migration 0016's `pending_action.created`. It found that **the ordering control the plan named cannot fail against any test that existed** — every test writes a token holding the privileged capability, which no token the platform can mint can hold, so the swapped order answers a DEAD-END `403 FORBIDDEN` for every real token with all 31 tests green. **P5b IS EXECUTED — all 13 tasks in nine sittings, finished 2026-09-18, 116 findings.** *This paragraph deliberately stops enumerating P5b's sittings: it was frozen at sitting 4 while sittings 5 to 8 executed, which is sitting 8's F14 in a second copy. The plan's own sittings table is the maintained one, and the P5b row above is the ledger's statement.* **P5c — the clients — IS EXECUTED (2026-09-18/19): all 14 tasks in nine sittings, 107 findings, and PHASE 1c IS COMPLETE.** The P5c row above is the ledger's statement of what it decided and what Rich decided in it; the per-sitting counts are in the defect-rate table below. **P6a — the first production launch — WAS WRITTEN on 2026-09-19** ([19 tasks in eleven agreed sittings](./2026-09-19-p6a-first-production-launch.md), from [the P6 brief](./2026-09-19-p6-brief.md)) **and IS EXECUTED (2026-09-22, all nineteen tasks): its sitting 1 — Task 1, the measurements, alone and first — ran on 2026-09-19 with 15 findings, and moved no task boundary. P6b, written from its record, IS EXECUTED TOO** (2026-09-22 → 2026-09-23, seven sittings; the P6b row in *Phase 2* is the maintained copy). *This paragraph deliberately does not say how many of its sittings are done — the plan's own sittings table and the Phase 2 P6a row are the maintained copies, and this is the defect that froze the P5a and P5b paragraphs above.*
P4b ran in TEN AGREED SITTINGS of one session each (Rich, 2026-09-09), the same pattern
P4a used; the table is at the top of that plan. **Its Task 1 reconciliation did not come
back clean** — six divergences from the executed P4a, two of which would have failed a
migration outright. P4a's last twelve
tasks were split into **seven sittings of one session each** on 2026-09-08 with Rich's
approval, so a session limit could not land mid-task — **1: 4–5 · 2: 6–7 · 3: 8–9 ·
4: 10–11 · 5: 12–13 · 6: 14 · 7: 15** — and all seven are done. *Sittings pace execution; they are
not this document's product Phases.* Tasks 1–3 found
**18 defects**, and the identity half of the platform now works for the first time: a
real CWL login completes end to end, against an IdP that could not issue an assertion
— or authenticate anybody — when the session started. Two findings went beyond the
plan. **§12's dependency-scan gate blocked every CWL application**, because
`passport-ubcshib` depends on a deprecated `passport-saml` carrying a critical
signature-verification advisory with no fix; §12's unwaivable gate and C6's rule that
a library change may never be a prerequisite could not both hold, and **Rich settled
it on 2026-09-08** — see *Spec action raised by P4a*. And **§8's `SAML_IDP_CERT_PATH`
named a file nothing could create**, so `InstanceSpec` gained `files`. **P4b is now
written too — 16 tasks, 2026-09-07, on Rich's instruction and ahead of P4a's
execution**; the decision it departs from, and how that departure is answered, are
in *Order of operations* step 7. P4b previously stayed
unwritten until P4a has run, for the reason *Order of operations* gives. See
*Order of operations*. Each of P1–P5 carries the required plan header, its own file-structure
map, and bite-sized TDD steps with real content — no plan may contain a step
standing in for a spike result.

### P1 — 1a-i · Local substrate

*Depends on: S7. **Written 2026-08-30**, **executed 2026-09-05** —
[`2026-08-30-p1-local-substrate.md`](./2026-08-30-p1-local-substrate.md), 13 tasks,
all 13 done. `make doctor` 14 checks / 0 failed; `make verify` 31 checks / 0 failed;
both green **offline**. Runbook: [`../RUNBOOK.md`](../RUNBOOK.md).*

**Execution found 18 defects in a plan that had already been self-reviewed** — see
*Lessons*. Six of them were **checks that passed while the thing under test was
broken or absent**, and one was a genuine platform bug the plan's own check could
never have caught. All are fixed in the code and written back into the plan with
the measurement that found each. **The one part of P1's acceptance not run is the
second-machine clean-clone test** — no second Mac was available; it is recorded as
a gap in `RUNBOOK.md` rather than marked complete.

§21's platform inventory as running infrastructure: dnsmasq with S7's resolved
split-horizon design, the custom `xcaddy` image carrying rate-limiting and
Coraza/OWASP-CRS (§20 — this is the one image built rather than pulled), Postgres
with its three databases, the registry, Verdaccio, the egress proxy, Ollama as a
host application, and `make seed` / `up` / `reset` / `doctor`.

**Why it is its own plan:** it is configuration and shell, not TypeScript, and it
is the one plan whose content S7 dictates almost line by line. It also carries C1's
real bar — *a new developer reaches a working loop from a clean checkout* — which
is a property of this plan and nothing else.

**Demo:** `make seed && make up && make doctor` on a second machine, offline after
seeding, with a placeholder served over trusted HTTPS at a `manifest.internal` name
that resolves identically from the host browser and from inside a container.

**Three decisions the plan makes**, called out here because they were open and are
now closed: `make up` re-adds the `127.0.0.2` loopback alias itself with `sudo`,
guarded so it prompts only when the alias is actually missing (a launchd daemon was
rejected — it leaves a root-owned service `make reset` would not remove); `make up`
brings up the **whole** §21 inventory including LiteLLM and the IdP, so P4 writes
clients rather than infrastructure; and `make doctor` (preconditions) and
`make verify` (properties) are separate deliverables, which is what gives an
infrastructure plan a real test cycle.

### P2 — 1a-ii · Control-plane spine

*Depends on: **S1**, for the `Driver` interface only. Executes after P1.*

*Status: **EXECUTED — all 21 tasks, 2026-09-05.** Written 2026-08-31 in two passes. Written in two passes. Tasks 1–8 landed
first and paused there: settled by §7 and §25, and safe against any spike outcome.
Tasks 9–10 were drafted at the same time but held back, because S1 existed to correct
the `Driver` interface and the contract suite P3 inherits; Tasks 11 onward were
blocked behind them, consuming their types. **S1 reported on 2026-08-30 and the
interface needed no revision**, so Tasks 9–10 were promoted rather than rewritten and
Tasks 11–21 written against them. The plan's self-review caught seven defects and
records each one.*

*Executed in three sittings: **Tasks 1, 9, 10 and 11** on 2026-08-31 (the runtime
island — no Postgres, no Docker), **Tasks 2–8 on 2026-09-05** (the `manifest.yaml`
schema, machine-actionable errors, policy validation, `isSensitiveDiff`, the
blueprint descriptor and registry, the `fixture-node` blueprint, and the database
schema against P1's Postgres), and **Tasks 12–21 on 2026-09-05** — configuration and
the dev-auth kill switch, sessions and the shim, the §13 capability model, the D5
source driver, environment resolution and immutable releases, the Fastify server with
D23.6 idempotency and the D23.7 error envelope, the project, spec and delivery
routes, the §16 authorization contract suite, and the lifecycle acceptance.*

***P2's demo holds.** `pnpm test` is **224 tests / 23 files**, with `pnpm lint`,
`typecheck` and `format:check` clean. The full lifecycle — log in, create a project,
provision a bare repository, validate the spec at that commit, build, release, deploy
to staging and reach healthy, then be refused production with its §13 checklist —
runs against the fake driver in **~300 ms** against a 1000 ms budget. The control
plane also **boots and serves HTTP on 7100**, verified with `curl` rather than only
by `app.inject`. fastify 5.12.3, @fastify/cookie 11.1.2.*

*Executing Tasks 2–8 found **20 defects**, each recorded inline at its task with what
it was measured against. The three worst were not in the code the tasks wrote but in
what the tasks assumed: `pnpm format` would have rewritten the **approved spec**,
because Task 1 shipped the script with no `.prettierignore`; Task 7's Dockerfile
called `groupadd` and `useradd`, **neither of which exists in `node:22-alpine`**, so
P3's whole acceptance would have failed at its first `RUN`; and Task 8's database
client broke `pnpm test` **for the entire workspace**, taking down eight test files
that need no database. Two more were holes in the D9 approval gate: swapping to a
different blueprint at the same major version was not sensitive, and removing a
declared resource read as a decrease to zero. **Three were checks that passed while
the thing under test was absent** — three of the four quota checks could each be
deleted with the suite still green.*

*Execution began 2026-08-31: **Tasks 1, 9, 10 and 11 are built and green** — the
runtime island, which needs no Postgres and no Docker. 19 tests. Running them found
four further defects the self-review could not have: pnpm 11 makes an un-named
dependency build script a hard error; the ESLint boundary patterns were backwards and
caught almost nothing; `typescript-eslint` does not honour an `_` prefix by default,
so the fake driver's faithful `exec(id, cmd, _opts)` failed lint; and the state
machine's unguarded table index turned drift into a TypeError in an unrelated test.
All four are fixed in the plan. **Tasks 2–8 followed on 2026-09-05** — see the
paragraphs above.*

*Executing **Tasks 12–21** on 2026-09-05 found **27 more defects**, each recorded
inline with its measurement. **Tasks 12–15 had none**; all 27 landed in the six tasks
from `releases/` onward, where the plan stopped being pure functions and started
touching a framework, a database and a process. The classes, in size order: **six**
`exactOptionalPropertyTypes` failures in six files that **no test could ever catch**,
because Vitest strips types without checking them; **five** test-isolation defects —
API tests share one real database, collide on a unique slug, and left `pnpm test`
not repeatable, while `withRollback` turned out not to isolate a suite from rows
somebody else **committed**, so three suites had been green only because the database
happened to be empty; **five** controls that were green because they were not looking;
**four** concrete values wrong on contact; **four** stated properties the code did not
have.*

***Two of them were one edit away from being live.** `/auth/dev-login` passed
`devAuthEnabled: true` as a literal, so the route-registration guard was the only
thing between that endpoint and an authentication bypass — removing it made the route
answer **200 with a real session**, not the refusal the plan's own step predicted.
And `GET /builds/:buildId` made to honour a client-supplied `projectId` let one user
read another's build with **200**. Both read, in review, as "check the project".*

***And nothing had ever executed the boot entry point.** No test imports
`src/index.ts`; the `dev` script the plan's README section names did not exist, and
would not have worked if it had, because Node resolves NodeNext `.js` specifiers
literally. **This is the same gap P3's self-review found in P3** — no task wired the
Docker driver into boot, so `make demo` would have passed against the fake one. P3
should assume its entry point is untested until something has curled it.*

Repository scaffolding (gap 1), the Fastify service, Drizzle schema for §6's
entities, and the modules that are pure functions or driver-agnostic:

- `spec/` — parse, validate, `isSensitiveDiff()`, `checkBlueprintCompatibility()`
- `source/` — the local bare-repo git driver (D5 driver 1)
- `blueprints/` — registry, descriptor parsing, version pinning, and one minimal
  blueprint (gap 2)
- `runtime/` — the `Driver` interface, the **fake driver**, the driver contract suite
- `projects/`, `identity/` — the authorization model, `ProjectMember` checks, and
  the **authorization contract suite**, against a dev-only auth shim (gap 3)
- `releases/` — Release as an immutable `Build` + `AppSpec` + resolved config
- a minimal HTTP surface sufficient to drive the above (P5 formalises it into a
  published contract)

**Why this is the interesting plan.** §16 calls the fake Driver *"the
highest-leverage decision"* in the design: it lets the reconciler, approval logic,
API and routing decisions be tested with no Docker, no network, in milliseconds.
Putting every fake-driver-testable module in one plan, before any real Docker
exists, is what cashes that in. §17's single 1a obscures it.

**Demo:** the full lifecycle — create a project, validate a spec, produce a
release, deploy it — driven end to end against the fake driver by a test suite that
runs in under a second.

### P3 — 1a-iii · Docker driver & deploy spine

**✅ EXECUTED AND GREEN. All 19 tasks, finished 2026-09-07.**

| | |
|---|---|
| **Executed in five sittings** | 1–4 (Engine client, Docker tier, §12 hardening, per-app networks) · 5–8 (egress proxy, `services/`, instance lifecycle, logs + exec) · 9 (scoped registry push tokens) · 10–12 (ephemeral builder, `build/` + its gates, SBOM and vulnerability scanning) · 13–15 (`routing/`, readiness through the edge, the `DockerDriver` assembled and wired into boot) · **16–19** (§13's promotion refusal, `make demo`, S6's probe matrix, and doctor/verify/reset) |
| **Gates** | `pnpm test` **381** · `pnpm test:docker` **89** (~5 min, needs `make up`) · `make doctor` **16 / 0** · `make verify` **34 / 0**. A different number on a clean checkout is signal, not noise. |
| **Defects** | **82 across 19 tasks — 4.3 per task**, the highest rate this project has measured and well above the 2.7–2.9 predicted. Recorded per session in the plan's *What executing this plan found*. |
| **Read first** | **Sessions 4 and 5.** Between them they establish that **no build** and then **no deploy** in this platform had ever succeeded — and that both were invisible to a green test suite, because every test constructs its own inputs while the production path re-derives them. |
| **The demo holds** | `make demo` drives the real HTTP API: log in, create the project, push the fixture app, validate its manifest at that commit, build, release, deploy to staging, be refused production, then reach the app from a container through the edge with the platform CA verified. It runs again from a **dropped database, a deleted repository root and an emptied registry**. |


*Reconciled against a running P2 on 2026-09-05, before execution.* P3 was written
2026-08-31 against an imagined P2. Every **seam** was re-checked — each place it
modifies a file P2 built, calls a P2 symbol, adds a sibling to a P2 error type, or
asserts through P2's HTTP surface — and that found **eight defects**, fixed inline.
Two would have silently reverted P2's own fixes (a `vitest.workspace.ts` rewrite that
dropped the database reset and the `.env` derivation); one sat on the single
assertion P3's self-review had already flagged as its worst (a boot check reading a
log line that `logger: false` swallows, whose negative control could not fail); and
one would have left the builder unable to obtain a registry token, because P2's D23.6
hook demands an `Idempotency-Key` that BuildKit never sends. Trying to *run* the fix
rather than reason about it also turned up **two live defects in P2** — a temp-dir
leak and an acceptance budget that was measuring `git`.

**Deliberately not re-reviewed:** the Engine API client, §12's hardening, the builder
bounds, S6's probe matrix. Reading does not find what running finds; the pass was
scoped to stale references to things that now exist.

*Depends on: S1, S7, P1, P2. **S6 runs as its acceptance**, as Task 18.*
***Written 2026-08-31*** —
[`2026-08-31-p3-docker-driver-deploy-spine.md`](./2026-08-31-p3-docker-driver-deploy-spine.md),
**19 tasks, 136 steps**, self-reviewed 2026-09-04. Written against
`../spikes/S1-controls-settled.md`, so no step stands in for a spike result. It
**proposes five spec actions and applies none of them** — those are Rich's, and they
are listed at the end of the plan.

The real Docker driver passing the same contract suite the fake driver passes, plus
everything that only exists once containers do:

- the builder — ephemeral, rootless BuildKit, credential-free, network-restricted
  to the mirror and registry (§12, D13)
- registry push and digest binding (§13)
- `services/` — dedicated per-app-per-environment containers (D3)
- `routing/` — hostname derivation from §23's zone rule, listener assignment,
  Caddy's JSON admin API
- **all of §12's cross-cutting security**: container hardening baseline, per-app
  networks, east-west denials, default-deny egress through the forced proxy
- `Driver.capabilities()` reporting honestly what it cannot enforce

**Demo:** the fixture app built from a bare repo, routed, healthy at a
`manifest.internal` URL, from a clean checkout, with the network off — plus S6's probe
matrix showing what a hostile process in that container could reach.

### P4 — 1b · Identity, secrets & AI — **SPLIT INTO P4a AND P4b, 2026-09-07**

*Depends on: S2, S3, P3. **All three have landed** — both spikes reported, and P3
executed in full on 2026-09-07.*

**Rich's call, 2026-09-07: P4 is two plans.** The scope below spans four subsystems
and would have been ~23 tasks against P3's 19-at-82-defects, and the writing-plans
scope check asks for one plan per subsystem where each still produces working,
testable software. Both halves do.

| | Scope | Demo | State |
|---|---|---|---|
| **P4a** | The IdP finished, `secrets/` envelope encryption, `sso/` SP auto-provisioning, per-app keypairs, §8's injection contract and its drift test, `node-ts-mongo@1`'s auth half, Manifest's own CWL login (deleting the dev shim), the proof app's sign-in | the proof app: CWL sign-in and a per-user note, by `curl` — and the instructor cannot see the student's note | ✅ **EXECUTED — all 15 tasks, green, 2026-09-09**, in seven agreed sittings. **80 defects**, recorded per session in the plan's *What executing this plan found*. The offline acceptance is outstanding and is Rich's to run. [`2026-09-07-p4a-identity-secrets-injection.md`](./2026-09-07-p4a-identity-secrets-injection.md) |
| **P4b** | The LiteLLM client with `allowed_routes`, the classification-gated catalogue (D17), key lifecycle, the blueprint's AI wiring, `WS /projects/:id/events`, heuristic redaction, incidents | ✅ the proof app's LLM answer, charged to the person who asked | ✅ **EXECUTED — all 16 tasks, green, 2026-09-15**, in ten agreed sittings. **140 findings**, recorded per sitting in the plan's *What executing this plan found*. The offline acceptance of `make demo-ai` is outstanding and is Rich's to run. [`2026-09-07-p4b-ai-events-streaming-incidents.md`](./2026-09-07-p4b-ai-events-streaming-incidents.md). Writing it measured **ten more facts**, one of which is a §10 requirement that **cannot be implemented at LiteLLM 1.98.0** |

**Six facts were measured on 2026-09-07 before P4a was written**, because no plan may
contain a step standing in for a spike result. Four were live defects nothing could
have noticed: **the Manifest IdP could not issue an assertion at all** (no
`saml20-idp-hosted.php`, empty `cert/`, metadata 500 — with `make verify` 34/0
throughout); `core:AttributeLimit` was not configured, so attribute release **failed
open**; `authsources.php` released `ubcEduCwlPuid` under an OID `passport-ubcshib`
does not map, so no app could read its own user identifier; and **`MONGODB_DB_NAME`
was never injected**, so every deployed app wrote to a database called `app` while
two Docker tests set the variable themselves and passed. The other two settle P4b's
inputs: `ubc-genai-toolkit-llm@0.7.0` reproduces all three of S3's findings, and
**the toolkit cannot be forced through §12's egress proxy** — measured against three
separate mechanisms. All six are written up in P4a's *Findings this plan is built
from*.

**What P4's author should take from executing P1–P3, beyond the module list below.**
Three things, each paid for:

1. **Schedule the end-to-end task early, and drive it through the real entry point.**
   P3's two worst sessions were its last two, and both for the same reason: the first
   time the parts were made to work together, and then the first time the *control
   plane* drove them, each exposed a class of defect a green test suite had been
   hiding. Seven of Session 5's twenty-one were one shape — **the test constructs the
   value correctly and the production path re-derives it wrongly**. P4 has the same
   exposure and more of it, because §8's injection contract is exactly a set of values
   two paths must agree on.
2. **A module with no call site is not built.** P3 shipped `waitForReady`/`edgeProbe`
   in Task 14 and nothing called them until Task 17; P2 shipped `isSensitiveDiff` and
   nothing has called it yet outside a test. Both had tests and both passed. **Give
   every task a step naming the caller**, not just the module.
3. **Diagnosability is a feature, and its absence hides other defects.** A failed
   build recorded no reason and an unexpected 500 left no trace anywhere, because the
   error handler used a logger the server was built without. Fixing those two took
   minutes and immediately named four more defects. P4 adds events, WebSocket
   streaming and redaction — so it owns this properly rather than by accident.

As §17 has it, with gap 2's boundary applied: SP auto-provisioning against
**whichever metadata mechanism S2 selects**, per-app keypairs, `secrets/` envelope
encryption, the §8 injection contract and its drift test, the full `node-ts-mongo`
blueprint with its knowledge pack, the LiteLLM client with the classification-gated
model catalogue (D17), events, WebSocket streaming, redaction at capture,
incidents. Deletes the dev auth shim (gap 3).

Two consequences of the revised C6 land here: the blueprint descriptor **pins exact
versions** of `passport-ubcshib` and `ubc-genai-toolkit`, and if either 0.2.0 safety
change has shipped by then, this is where Manifest adopts it. Neither is a
prerequisite — P4 must work against the currently published versions, or C6's final
clause is violated. S3 confirmed the AI half of that: `ubc-genai-toolkit-llm` 0.4.0
drives completions, embeddings, streaming and per-user attribution through LiteLLM
**unmodified**.

**Three S3 findings are P4 tasks, not notes.** The LiteLLM client mints every key
with `allowed_routes` and every agent key with a `duration` TTL; the blueprint's AI
wiring passes `encoding_format: 'float'` on every embedding call; and the end-user
identifier is `hash(ubcEduCwlPuid ‖ project ‖ environment)`, never a bare PUID hash.
Each has a §16 test attached. Read `spikes/S3-findings.md` §Evidence 8 and 11 before
writing the AI module — the two failures they describe are both silent.

**What P4 inherits, concretely.** These are the seams P4 touches, as they actually
exist after P3 — the equivalent of the *What P2 leaves you* section P3 had, and the
place to check before writing a task that assumes any of them.

| | |
|---|---|
| `identity/` | The dev shim: `session.ts` (signed, expiring cookies, no sessions table) and `dev-auth.ts` (four named test users, never arbitrary text). **P4 deletes this module** and needs an explicit task for it. Two safeguards exist and must survive the replacement: the service refuses to start if `MANIFEST_DEV_AUTH` is set outside development, and a test asserts that. |
| `POST /projects/:projectId/spec` | **New in P3 Task 17.** Re-validates `manifest.yaml` at a commit and is the ONLY thing that can change a project's spec after creation. It computes D9's `isSensitiveDiff` and **reports it without enforcing** — the escalation is P6's. P4 should not grow a half-gate there. |
| Service bindings | `deployRelease` derives a `ServiceBinding` per `resolved.services` entry, calls `ensureService`, and injects the endpoint under the catalogue's variable name. Platform bindings — including `PORT`, `MANIFEST_ENV`, `MANIFEST_PROJECT_SLUG` and `MANIFEST_APP_URL` — are applied **after** the app's own `env`, so a declared variable cannot shadow one. **§8's general injection contract and its drift test are P4's**; this is the plumbing only, and the ordering rule has a test. |
| Secrets today | `MANIFEST_MASTER_SECRET` derives every backing-service credential by HMAC (P3 Task 6). It must be STABLE — a regenerated one makes every existing database reject the process, and the failure reads as a Mongo fault, so boot warns when it generated one. `secrets/` envelope encryption is P4's and replaces this. |
| Blueprints | `blueprints/fixture-node/` is P3's minimal one and its `Dockerfile.tmpl` carries two hard-won refusals — no `# syntax=` directive, and `.npmrc` copied WITH the lockfile rather than after it. **`node-ts-mongo@1` is P4's**, and it must keep both. The blueprint registry's `pathOf(ref)` is how a reference becomes a directory; the driver takes it as `blueprintDirFor`, so a second blueprint needs no driver change. |
| The IdP | `infra/idp/` is ours, built from `php:8.3-apache` plus SimpleSAMLphp 2.x, on port **7122**, with its own `manifest_idp` database. It has **no dependency on `docker-simple-saml` running or existing**. S2 established that one `INSERT` into `saml20_sp_remote` registers an SP on the next request — no reload, no restart, no cache TTL — and that attribute release **fails open**. |
| Fixtures | `fixtures/fixture-app/` is P3's build target and stays trivial. **`fixtures/proof-app/` is P4's** and is §16's proof app — the one that goes to UBC on the external track, which is why it should be honest rather than minimal. |

**Demo:** §16's proof app — log in with CWL, write a note to its own Mongo, ask the
LLM a question, display the answer — driven by `curl`.

### P5 — 1c · Contract & clients

*Depends on: P4 — and on P4c by order rather than by code: Rich placed zero-downtime redeploys first (2026-09-14), so that the generated contract and the console describe redeploys as they will be.*

OpenAPI generation from the routes, the versioned TypeScript client,
`manifest-mock`, delegated tokens and `PendingAction` (D24), the knowledge pack API
(D25), `console/` with its import boundary, a read-only `LaunchReadiness` view, the
audience question at project creation (§24 — collected, acted on in Phase 2), **a
read-only fleet list** (§17 lists it; this section omitted it until 2026-09-16), and
the CI acceptance script.

**ITS BRIEF IS [`2026-09-16-p5-brief.md`](./2026-09-16-p5-brief.md) — READ IT BEFORE WRITING THE
PLAN.** Written from the code the day P4c finished, it finds that §17's one line hides three large
pieces of work — the public representations of every resource (routes have no schemas and return
database rows), delegated tokens with pending actions, and a browser console — and estimates **30–40
tasks**. **Five decisions are Rich's and should be settled first**: what a console-created project
contains (today it is a stub, so §22's step 6 is unreachable from a browser); whether P5 becomes
three plans (contract, D24, clients) as P4 became three; where the API is served and whether app
containers may reach it through the edge (measured: they could); the contract's version scheme; and
whether 1c's *second developer* question requires the never-run second-machine clone. **Rich decided
four on 2026-09-16** — starters; **three plans, P5a/P5b/P5c** (table above); a `/v1` prefix; no
acceptance that depends on a second machine — **and the fifth the same day: the console and the API on
one origin through the edge, refused to app and sandbox networks, with the platform's own labels
reserved as slugs. All five are applied to the spec (`1d88846`).** **P5a IS WRITTEN (2026-09-16): [`2026-09-16-p5a-the-contract.md`](./2026-09-16-p5a-the-contract.md), 17 tasks in twelve agreed sittings, with its six spec actions applied (`491f8be`). Sitting 1 ran the same day, with 9 findings, sitting 2 too, with 16, sitting 3, with 15, sitting 4, with 7, and sitting 5, with 4, and sitting 6, with 13, and sitting 7, with 18, and sitting 8, with 15, and sitting 9, with 18, and sitting 10, with 10, and sitting 11, with 13, and sitting 12 — Task 17, the acceptance — with 8. **P5a IS EXECUTED (2026-09-17), and P5b was WRITTEN the same day: 13 tasks in nine sittings, whose sittings 1 (the measurements, 11 findings), 2 (the privileged set, `release:promote` and the two token tables, 14 findings) and 3 (minting a token, and bearer authentication, 15 findings) all ran on 2026-09-17, and whose sitting 4 (D24's central refusal and the `PendingAction` it creates, 10 findings) ran on 2026-09-18. Its four spec actions were approved and applied on 2026-09-17.**

**Demo:** the §1 journey — login through to seeing the launch-readiness gate —
clickable in the console *and* driven headlessly by a script, both using nothing but
the generated client.

### Phase 2 — SEVEN plans since 2026-09-19, deliberately not written yet

§17 lists Phase 2 as one stage. It is six independent subsystems that happen to share a boundary,
and the writing-plans scope check is explicit that each should be its own plan producing working
software. **P6 became P6a and P6b on 2026-09-19** — split on D9's own two clauses, *first launch*
and *subsequent releases* — so the table below has seven rows for six subsystems:

| | Plan | Covers |
|---|---|---|
| **P6a** | *(Findings counts for every sitting are in the defect-rate table below — this row states none.)* **The first production launch** — ✅ **EXECUTED 2026-09-19 → 2026-09-22 — [all 19 tasks in the eleven agreed sittings](./2026-09-19-p6a-first-production-launch.md); no task boundary ever moved.** SITTING 1 (Task 1, the measurements, alone and first) IS DONE, 2026-09-19** ([`spikes/p6a-baseline/`](../spikes/p6a-baseline/README.md)) — **and NO task boundary moved, so the eleven-sitting split stands.** All three must-buy answers came back usable: **SimpleSAMLphp HONOURS `ForceAuthn`** (1 login form against the control's 0, with the flag proved on the wire), so Task 8 stands as written and nothing goes to §8; **R3 is a GO** — two Caddy servers in one container work, the dnsmasq split's pin-backs win, and Decision 1's fallback is NOT taken; and **Decision 13 is MEASURED** — six blocking items met reads `ready: true`, a seventh blocking item in `not_built` reads `false`, the same item non-blocking reads `true`. **Its two most expensive findings are both in the plan**: Task 5's own step would have appended a duplicate `ADD CONSTRAINT` and made **migration 0019 fail to apply**, because drizzle writes the `audit.events` CHECK itself (measured by generating one) and `events.test.ts:283` already asserts it out of Postgres — so *Read this first* 16 is wrong at both ends; and **Task 3 as written takes `edge.manifest.internal` off the internal listener**, where an unmatched Host fails at the **TLS handshake** rather than with a status, turning a `make verify` check red in a way that reads as a certificate fault. Correction blocks on Tasks 1, 2, 3, 4, 5, 7 and 12. **`[M6]` confirmed Spec action 2 is real**: a platform admin minted a delegated token holding `release:approve` through the real mint route, with `release:promote` refused beside it. **SITTING 2 — TASKS 2–3 — IS DONE TOO, 2026-09-19/20, and §12's LISTENER SPLIT IS REAL**: two Caddy servers in one container, `srv0` on `127.0.0.2` (staging, sandbox, the console, the IdP, `edge.`) and `srv1` on `127.0.0.3` (the production zone alone), with the nested-zone dnsmasq split pinning five names back. A production name on the internal address and a staging name on the public one are served by NOTHING, watched in both directions — so **§21's honest divergence 2 no longer describes this machine and Spec action 1 is unconditional in practice** (approved and applied 2026-09-22). doctor **18 → 19**, verify **51 → 54**, `pnpm test:docker` **178 in 29 → 180 in 30**. **Its headline CORRECTS sitting 1's F3**: a name the split makes unreachable answers **`200` with an EMPTY BODY**, not a TLS handshake error, because Caddy's certificate cache is app-global — **so a status assertion is green whether the split holds or leaks**, which is exactly what Task 4's control (c) exists to prove. **TWO of the plan's own controls could not fail as written**: its crossover check probed `edge.manifest.internal`, a name `[M5]`'s own repair pins to the internal listener, and was MEASURED passing through the very leak it exists for. **SITTING 3 — TASK 4 — IS DONE TOO, 2026-09-20, and §12's claim is now enforced on an APP'S OWN ROUTE rather than only in the edge's configuration**: `applyRoute` writes a production route to `srv1` and a staging route to `srv0`, five new Docker-tier cases put a REAL route on each listener and read `X-Manifest-Instance` back, `edgeIdentityProbe` and `edgeProbe` take a `port`, and the Docker driver passes `config.edgePublicPort` for `environmentKind === 'production'` and nothing else (Decision 15 — the host's split is by ADDRESS, the container's by PORT). `MANIFEST_EDGE_PUBLIC_PORT` defaults to 8443 and `make verify` now holds it equal to compose's `127.0.0.3:443:8443`. `pnpm test` **1390 → 1395**, `pnpm test:docker` **180 → 185** (the predicted 180 + 5), doctor **19/0** and verify **54/0** both UNMOVED — the new assertion went inside an existing check. **Its headline is about CONTROLS rather than the platform, and both halves matter for the rest of this plan**: control (c) went RED where the plan predicted green, because the case asserts the response BODY as well as the identity and both had to be weakened before the control fired — *a control that weakens one assertion measures nothing if a second one catches the same defect*; and **control (b) CANNOT FAIL AT ALL** — removing the driver's `port` spread leaves 1353 unit tests and all 26 driver-contract Docker tests green, because **nothing deploys a production instance through the driver until Task 15**. It also found that `[M5]` names ONE hardcoded `public: 'srv0'` and there are NINE — two of them the Docker tier's own driver factory, which is what Task 15 will use — that three doc comments still described the pre-split world, one in the file the plan calls *unchanged*, and that **`scripts/ci-acceptance.sh` is a FOURTH place the gate numbers live and went stale the first time they moved** (18 and 51 against a machine at 19 and 54), so ORIENTATION §6's sweep table now has a row for it. **SITTING 4 — TASKS 5 AND 6 — IS DONE TOO, 2026-09-20, and §13's GATE NOW HAS REAL ROWS TO BLOCK ON — which is the whole of R1**: migration **0019** adds `approvals`, `iam_registrations` and `privacy_assessments` with §9's submission states, `launch/transitions.ts` holds the two state machines as pure table-driven functions, and an administrator records a real IAM registration and a real PIA over the API with a pasted ticket reference. `launch:record` is Decision 4's new capability, granted to `PLATFORM_ADMIN` alone and **NOT one of D24's four** — so the control is `requireSession` on every route asserting it, enforced by nine matrix rows per route **and by `tsc`**, which refuses `requireActor` because `actor.puid` does not exist on the token branch. **`[M10]` is confirmed in every particular and it would have cost the sitting**: `drizzle-kit generate` emitted the `audit.events` `DROP`/`ADD CONSTRAINT` pair unprompted, so appending the plan's SQL would have made 0019 fail to apply **after its three `CREATE TABLE`s had run** — nothing was appended, and no second guard was built, because `events.test.ts:283` already asserts the constraint out of Postgres. `pnpm test` **1395 → 1449 in 110 files**; doctor 19/0 and verify 54/0 both unmoved. **Its headline is that the plan's own matrix row for `token-other-project` is WRONG** — it says `404 NOT_FOUND` and both record routes answer `403 TOKEN_CREDENTIAL_REFUSED`, because `requireSession` runs before `assertCapability` and the project is never read; that is the RIGHT order, since the alternative tells a token which projects exist, and control (a) proves the row was written for the other one. It also found that **Task 6 says "four routes" and there are three** (the plan's own *Read this first* 18 enumerates seven for all of P6a, of which three are Task 6's); that **an EVENT TYPE is published surface** — five new types turned the OpenAPI drift test red with no route added, which Task 5's file list does not mention; that **Task 6's Step 5 as written would leave `pnpm test` red for six sittings**, because D22's coverage gate wants a console caller and the records screen is Task 17's; and that **`pnpm typecheck` caught what 1449 green tests could not**, the console's `everyCapability` holding the capability list to the document in both directions. **ALL NINE negative controls fired and none could not fail** — the first sitting in this plan where that is true. **SITTING 5 — TASK 7, THE GATE THAT BLOCKS, ALONE — IS DONE TOO, 2026-09-20, AND §13's CHECKLIST IS NOW THE THING THAT GATES PRODUCTION**: `assertLaunchable` in `launch/gate.ts` is ONE evaluation over `computeLaunchReadiness`, called by the deploy route while the read route renders the same computation, so the view a person reads and the thing that refuses them cannot disagree (Decision 2) — and **BOTH** unconditional refusals are gone, the one inside `deployRelease` **DELETED** (Decision 3), which is what makes that function's production path reachable for Task 15. `iam-registration` and `privacy-assessment` read migration 0019's real rows over four and three states, with **`builtBy` gone from both**. **Measured live against `journey-app` through the edge, and this is the deliverable rather than the tests**: with nothing recorded the deploy is refused blocking on FOUR items; an administrator records an `active` IAM registration and an `approved` PIA and the same deploy is refused blocking on TWO — `rehearsal` and `admin-approval` — with the `met` reasons naming what UBC said and the ticket. `pnpm test` **1449 → 1456 passed plus the suite's FIRST SKIPPED TEST**, no new file; `pnpm test:docker` **OWED, RUN and UNMOVED at 185 in 30, 826 s**, which is itself the measurement that no Docker test deploys to production; doctor 19/0 and verify 54/0 unmoved. **Its headline is that the plan's own Steps 2 and 4 CONTRADICT EACH OTHER** — the class cannot both move to `launch/` and keep the `api` family — **and that moving it as written would have made the error code invisible to its own registry**, which is sitting 4's F5 one sitting later, in the same module: `error-codes.test.ts` scans `readonly code = '…'` only under `api/`, and Task 7 deletes the `ReleaseError` that was the registry's only other sighting of that code. It also found that **Task 7 touches five files its list does not name**, one of them `packages/journey/src/main.ts` — so `make demo-journey`, step 9 of the offline acceptance and a step of `make ci-acceptance`, would have gone red; that `releases/releases.test.ts` held the ONLY assertion that the second gate existed, and its replacement is **the first thing in the repository ever to walk `deployRelease`'s production path**; and that `lifecycle.test.ts`'s readiness assertion was true of almost any checklist. **CONTROL (b) FIRED SIX RED ACROSS FOUR FILES where the plan predicted the matrix alone and said the delivery test would stay green** — it asserts the status before the assertion the prediction reasoned about; **control (a) could not fail against all 1456 tests, predicted in advance**; and **control (d) is the second gate SEEN** — `409`, the same code, and **no `launchReadiness`**. **SITTING 6 — TASKS 8 AND 9 — IS DONE TOO, 2026-09-20, AND §20's SECOND AUTHENTICATION ROUND TRIP IS REAL AND PROVED AGAINST THE REAL IdP**: `GET /auth/step-up` sends a signed AuthnRequest carrying `ForceAuthn="true"`, told apart from a sign-in at the shared ACS by its own `manifest_stepup` cookie (Decision 17 — so the IdP's registration does not change), and the callback stamps `steppedUpAt` onto the existing session cookie only when the assertion is for the person already in hand. `assertStepUp` refuses `PRIVILEGED ∪ {release:approve}` to a session that has not re-proved itself inside ten minutes, with `403 STEP_UP_REQUIRED` — the API's FIFTH `403`. **Driven live through the edge rather than only in the tests**: an ordinary session is refused with the remedy in its hint, `/auth/step-up` makes the IdP serve a login form **on the same warm cookie jar that had just signed in** — which is `[M3]`'s control re-fired inside the real flow — the claim lands with `userId`, `puid`, `role`, `issuedAt` and `expiresAt` all unchanged, the same request then answers `201`, and a step-up in which the IdP authenticates a DIFFERENT person is refused with the session left byte-identical. `pnpm test` **1456 → 1496 passed + 1 skipped in 112 files**, two new files; `pnpm test:docker` **OWED, RUN and UNMOVED at 185 in 30, 829 s**, and unmoved is the measurement — **no `*.docker.test.ts` makes a member call over HTTP or drives `/auth/step-up`, so that tier cannot see Task 9 at all**; doctor 19/0 and verify 54/0 unmoved. **Its headline is that the plan's own `assertStepUp` KILLS D24'S CONFIRM-AND-RETRY LOOP**: its first line refuses every token on the stated premise that a token never reaches it, and a token carrying a human-confirmed GRANT does — so all four privileged capabilities became unreachable even after a person said yes, measured as four red in `delegation.test.ts`. The grant is what stands in step-up's place and is the stronger control, and everything else still fails closed, which is what refuses a token holding `release:approve`. It also found that **NEITHER of the two error-class shapes §7e offers fits**, because `error-codes.test.ts`'s scan cannot tell an EXPECTATION from a THROW — `api/authz-contract.ts`'s `{ status, code: 'X' }` constants match its `code: '…'` pattern under `api/` — so the class carries no code and `api/errors.ts` supplies it, which is `TokenCapabilityRefusedError`'s shape in the same file; and that **the guard reddened 48 tests across 7 files rather than the 4 predicted, 29 of them the authorization matrix's own fixture, which builds its collaborator THROUGH THE ROUTE and never read the answer**. **NINE of ten controls fired, four WIDER than predicted and one — Task 8's (e), which the plan calls its most important row and predicts in bold will redden nothing — turning a test red**, because `ForceAuthn` is an XML attribute the unit tier can inflate and read exactly as `[M3]` did; only whether the IdP HONOURS it stays invisible there. **Control (d) COULD NOT FAIL** — every test of the freshness window derived its instants from the constant under test — and was fixed rather than recorded. **F12 was raised open and CLOSED THE SAME DAY by Rich's decision**: a person CONFIRMING a pending action now needs step-up, because `answerable()` already requires them to hold the privileged capability themselves, so confirming is exercising it by proxy — while REJECTING stays free, since it grants nothing and stops an agent. **The exposure was re-measured before deciding and the sitting's own first framing was wrong in the direction that would have justified inaction**: a stolen session needs NO second credential to reach the confirm route, only a question already in the queue, which is the normal state of the system for a day. **A second gap was found the same way and is tracked to Task 15**: `release:promote` is in `STEP_UP_GUARDED` and NO route enforces it — unreachable today because §13's checklist refuses every production deploy, and Task 15 now carries a correction block with the exact change. **SITTING 7 — TASKS 10 AND 11 — IS DONE TOO, 2026-09-20, AND `release:approve` HAS A CALLER**: it has existed as a capability since P5b and no route had ever asserted it. Three routes now do — `POST /v1/releases/{id}/approve`, `.../reject` and `GET .../approval` — behind four guards in order: `requireSession` (D14, enforced by the return type), `release:approve`, `assertStepUp` (§20, AFTER the capability so somebody who may not approve is told THAT rather than sent on a round trip), and the BUILD's immutable image digest, which is §13's binding. The record is INSERT ONLY, the event carries the truncated digest and never the diff, and §13's `admin-approval` item reads the row across five states instead of saying `not_built`. **Decision 7 is DRIVEN rather than reasoned about**: a server whose LiteLLM client rejects every call answers the approval **`201` with `summary: null`, `summarySource: 'unavailable'` and the diff still in the record**, while the control for it answers `503 AI_BACKEND_UNAVAILABLE` — the shape Decision 7 exists to refuse, on the wire. `pnpm test` **1496 → 1544 passed + 1 skipped in 114 files**, two new files; `pnpm test:docker` **OWED, RUN and UNMOVED at 185 in 30, 823 s** — and unmoved is the measurement for the THIRD sitting running, checked by grepping all thirty `*.docker.test.ts` for the approval, which returns one hit and it is a test NAME; doctor 19/0 and verify 54/0 unmoved. **Its headline is the CONTROLS: nine run, SIX fired, THREE could not fail — and two of those three paid for themselves immediately.** Task 10's control (e) could not fail as written, because the test sent no `reason` key at all and `strictObject` refuses that whatever `min(1)` says; writing the case it was aimed at found **a live defect** — a rejection reason made of spaces satisfied the schema, reached Postgres and was refused by `approvals_rejection_has_reason`, which through `mapError` is **`500 INTERNAL`**, a client error wearing a server error's clothes (fixed: the schema trims before it counts, and `openapi.json` is unchanged because `.trim()` has no JSON Schema form). Task 11's control (c) **could not fail against the test the plan names for it** — the substituted digest differed at the first character, so a prefix comparison caught it too, and only the unit test the plan separately asks for saw the defect. Task 11's control (d) **cannot fail in this tier at all**, exactly as predicted: both sorted lists are EMPTY in the fixture, so every ordering is sorted, and the test now says so in an assertion. It also found that **the plan passes `deps.ai` to `summariseChanges` and `deps.ai` has no `post`** — it is §10's key LIFECYCLE, and the `LiteLlmClient` it is built from was on nothing in `ServerDeps`, which now carries `llm`; that **Decision 11's rebuild branch is UNREACHABLE through the platform**, because a release's `build_id` is immutable and `builds.image_digest` is written exactly once, so a rebuild is a new release reading *"has not been reviewed yet"* and never *"was rebuilt"* — the branch stays for §13's claim and for Task 15's reachable caller, and the test writes the digest directly and says so; and that **control (b) does NOT make `[M6]`'s finding live** — `tsc` refused it outright, which is **Decision 18's claim measured**, and forced past with a cast the token is still refused, `403 STEP_UP_REQUIRED`, by `assertStepUp`'s own first line, so sitting 6's *belt and braces* is now measured rather than argued. `RELEASE_NOT_FOUND` was dropped from the plan's `errors:` list because a distinct code for *"no such release"* is an enumeration oracle in the published contract. **SITTING 8 — TASKS 12 AND 13 — IS DONE TOO, 2026-09-20: R4'S SEAM HAS A CALLER AND §7'S LAST PRODUCTION CLAUSE IS ENFORCED, IN TWO PLACES.** `launch/review.ts` is Decision 12's `Reviewer` with an honest `NullReviewer` (`not_performed`, naming itself); `ServerDeps.reviewer` is typed as the interface and built once at boot; `buildDiffSnapshot` asks it about the release's OWN build and stores the verdict; and `code-review` is the checklist's LAST item, `blocking: false`. A build asking for a CWL attribute UBC IAM did not register FAILS before the driver runs, the reason its log's last line. `pnpm test` **1544 → 1565 passed + 1 skipped in 117 files**. **Its headline is a HOLE the plan's design leaves**: the build can only check a registration that exists when it runs, and §9 makes the other order NORMAL — build for staging for weeks, then IAM answers — so the release §13 would promote without rebuilding was never checked, and `iam-registration` read `met` on `active` alone (**measured `met` for a candidate asking for `sn` against `[ubcEduCwlPuid, mail]`**). The item now reads the candidate's attributes through the rule's one statement, `unregisteredAttributes`. **And §7's check was not new**: `spec/policy.ts` has carried it since P2 behind a context field no caller of `validateSpec` ever passed — the fifth *module with no caller* — so the dormant branch is deleted and the build-time error throws the code the contract has published since P2, rather than the plan's second spelling. It also found that the plan's caller calls a helper that does not exist (`repoPathFor`), that Decision 13's test cannot run until Task 14 builds `rehearsal` (so `readyOf` is exported and the other items are forced met), that `[M4]`'s missing-id failure is a silently DROPPED checklist on the `409` rather than a `500`, and that sitting 7's hand-off over-predicted `main.ts` going red. **All nine runnable controls fired as predicted; the PLAN's prediction for Task 12's (d) did not hold**, because this sitting put two more `tsc` layers under `describeVerdict`. Tasks 14 and 19 now carry a sitting 8 correction block. **SITTING 9 — TASKS 14 AND 15 — IS DONE TOO, 2026-09-20, AND THIS PLATFORM HAS PUT AN APPLICATION INTO PRODUCTION.** `journey-app` answers `https://journey-app.manifest.internal/` on **127.0.0.3**, §12's public listener, as the instance the deploy started — with all SIX blocking items honestly met, while the same name on 127.0.0.2 answers `200` with **no instance header**. Migration **0020** adds `rehearsals`; `POST /v1/projects/{id}/rehearsal` deploys the candidate into production behind the gate, reads the Service Provider values back off the `sso.registered` event the registration itself wrote, completes a real CWL sign-in from a probe container and records pass or fail with the evidence; §13's third item reads that row and says in R2's own words that it proves the registration's SHAPE and never UBC's acceptance of it. `deployRelease` verifies the approved digest **before anything starts** (`RELEASE_DIGEST_NOT_APPROVED`), and the production branch of the deploy route calls `assertStepUp(actor, 'release:promote')` — sitting 6's set member, which had no caller. `pnpm test` **1565 + 1 skipped → 1598 passed, 0 skipped, 118 files**: `api/delivery.test.ts`'s production positive control is UN-SKIPPED, and it is where Decision 13 is seen end to end. **Its headline is that §8 SENDS A PRODUCTION APP TO REAL UBC SHIBBOLETH, so R2's rehearsal could not pass on this laptop at all** — the probe followed `/login` to `authentication.ubc.ca` and failed TLS against the platform CA, which no test could have found: the Docker tier's app has no CWL login, and every unit test asserts production is UBC, which it is. `InjectionContext.purpose` makes a rehearsal deploy production in every respect but the IdP it is pointed at. **The plan's own Task 15 refuses its own Task 14** (the digest check would refuse a rehearsal that precedes an approval, which is the order §13 and Task 19 both use), so `DeployInput.purpose` defaults to the CHECKED value and the rehearsal is the one exemption. **Control (c) DID NOT FIRE and was worth all the others**: a rehearsal that deployed to STAGING recorded *"production, public listener"* and all seven Docker tests stayed green, because the evidence was derived from intent rather than from the instance — fixed, and the control fires now. **`make demo-journey` went red on three checks** the moment the step-up call site landed, which `make ci-acceptance` and the offline acceptance both run. **SITTING 10 — TASKS 16, 17 AND 18 — IS DONE TOO, 2026-09-20, AND AN APPLICATION REACHED PRODUCTION THROUGH THE CONSOLE, CLICKED**: Rich typed the password twice (sign-in, and the step-up re-prompt) and the agent drove the records along §9's arrows, the rehearsal rendered as its measurement, an approval refused `403 STEP_UP_REQUIRED` with the link that does it, and *Deploy to production* — `127.0.0.3` then answered as the healthy production instance. §13's five *Integrity of the gate* claims are all falsifiable, and **`DELIBERATELY_UNCALLED` is EMPTY — all 41 operations have a caller.** `pnpm test` **1598 → 1604 in 119**, `pnpm test:docker` **192 → 194 in 31**, verify **54 → 55** (the registry's realm), doctor 19. **Its headline is that NO CLIENT CAN SHOW THE DIFF BEFORE THE DECISION** — `buildDiffSnapshot` runs inside the approve call — raised for Rich in ORIENTATION §8 and handed to P6b. **Clicking found a live defect no gate could see**: every deploy reloaded every open `vite dev` console, so the rehearsal lost its own answer — one Caddyfile line, fixed and measured both ways. **The realm test's registry half could not fail**, signing with a key the registry never trusted. **SITTING 11 — TASK 19, THE ACCEPTANCE — IS DONE, 2026-09-22, AND P6a IS EXECUTED**: `make demo-production` is green on the fresh path, the re-use path, from an `echo reset \| make reset` machine and on the final code; it is step 11 of the offline acceptance and the last step of `make ci-acceptance`; and **Rich clicked a whole launch through the console**, typing the password twice. `pnpm test` **1604 → 1605 in 119**. **Its headline is control (e), which stayed GREEN because of a live fail-open**: `applyRoute` patched an existing route in place, so a production route kept whatever listener held it — fixed, and watched moving both ways. **Clicking found two console defects no gate could see** (a checklist that did not notice a deploy, and literal markdown), both fixed. **The builder is reproducible** — the same commit rebuilds to the same digest — so Decision 11's premise is false here and the approval is bound to a RELEASE, not a digest; P6b inherits that. **Rich decided the diff question the same day: a stored preview the approval binds, in P6b.** | the public listener made real (§12), production environments, promotion by verified digest, the `LaunchReadiness` **gate** that blocks (P5 ships only its read-only view), `IamRegistration` and `PrivacyAssessment` **as tracked objects with manual state transitions** (Rich, 2026-09-19 — generation stays P8's), the D21 rehearsal, admin approval with step-up re-auth, gate integrity (§13), and the **`Reviewer` seam** — an interface, an honest `NullReviewer` and a NON-blocking checklist item, so code review can be built in later without unpicking anything (2026-09-19). **Demo:** `make demo-production` — an app reaches production, every blocking item honestly met. **Rich chose ELEVEN sittings on 2026-09-19, the LEAN of three splits offered** (thirteen recommended, sixteen cautious), with its three costs stated: sitting 6 builds a second authentication round trip AND applies it; sitting 10 is three tasks including both console screens; sitting 9 pairs the rehearsal with the first production deploy the rehearsal depends on. **The plan raised THREE spec actions — ALL THREE approved and applied on 2026-09-22** — §21's divergence 2 (conditional on the listener split landing), §20's step-up list naming `release:approve`, and §13's *Residual risk* saying **five** sensitive fields where §7 says **seven**. **Writing it found two things from the code the brief did not have**: there are **TWO** unconditional production gates, not one — the route's and `deployRelease`'s own — so a plan replacing only the outer one ships a production deploy that still refuses; and **`release:approve` is not one of D24's privileged four**, so a platform admin can mint a delegated token holding it, which would have let an agent approve a production release the day that capability got its first route |
| **P6b** | *(Findings counts for every sitting are in the defect-rate table below — this row states none.)* **Subsequent releases** — ✅ **EXECUTED 2026-09-22 → 2026-09-23 — [all twelve tasks](./2026-09-22-p6b-subsequent-releases.md) (eleven and Task 5a) in Rich's seven sittings.** **F10 — the console's *Sign out* leaving the IdP session alive — was FIXED AFTER THE PLAN, in its own sitting (2026-09-24, `0aa1824`, at Rich's word)**, with the defect fixing it found: the SLO route accepted UNSIGNED logout messages. The findings are in the defect-rate table's row after P6b's total. **Sitting 7 — Task 11, the acceptance — RAN 2026-09-23** (`1e02844`, `6fe5279`): **`make demo-releases` passed three times** — fresh, re-use, and from an `echo reset | make reset` machine — driving a launched app's next release three ways through nothing but `@manifest/contract`: a sensitive change refused `RELEASE_REESCALATED` until an administrator approved it from a stored preview, its egress change then in force in production's proxy; a code-only release to production with no administrator under a loop that saw only the app; and §9's IAM change request refusing a build until UBC registered the attribute. **All nine controls fired**, three of them where the plan's own prediction was wrong or unreachable; **Rich clicked every row plus the stale path, never clicked before.** It found no defect in P6b's code; it found the model's summary inventing an administrator's verdict, the console's *Sign out* leaving the IdP session alive, and four console rough edges — all inherited by the next plan through P6b's *What this plan does not build*. Offline-acceptance step 12; a `ci-acceptance` step. **Sitting 1 — Task 1, the measurements — RAN 2026-09-22** ([`spikes/p6b-baseline/`](../spikes/p6b-baseline/README.md)): **all six premises measured true, all five controls fired, and it found a seventh defect the plan did not know — the egress proxy never re-renders its allowlist**, so a changed `egress.allow` never reaches a running environment (an added host refused, a REMOVED host still reachable). That adds **Task 5a** to sitting 3 (the plan's Decision 20) and corrects Task 11's leg A; **Rich's seven sittings stand.** **Sitting 2 — Tasks 2 and 3 — RAN 2026-09-23** (`5f323ef`, `9372f06`, `88fd228`): **the person-only class is one central rule** — `assertCapability` refuses a token asking for `release:approve` or `launch:record` as `403 TOKEN_PERSON_ONLY` with no pending action, the mint refuses both, and `@manifest/contract` is `1.1.0`; **and the sensitive diff is one rule over what production runs** — `isSensitiveDiff` now sees a raised production override, the re-escalation baseline is each release's LATEST decision, and a release freezes its BUILD's spec and refuses another project's build. Every one of its controls fired; its findings are mostly about the plan's controls, two of which left a guard with no witness until this sitting gave it one. **Rich confirmed on 2026-09-23 that Task 5a stays in sitting 3.** **Sitting 3 — Tasks 4, 5 and 5a — RAN 2026-09-23** (`b861294`, `ca97c2a`, `bb9d1ce`, and `a7948fd` for a Docker-tier test): **an app's launch is recorded once by the deploy that makes it true** (`projects.launched_at`, migration 0021) and a launched app is not rehearsed (`REHEARSAL_LAUNCHED`); **`deployRelease` reads ONE rule** — self-serve unless a sensitive field changed since the last approved release, fail closed with no baseline, never a rejected release; and **the egress proxy follows the release it serves**, proved through the platform on `launch-app` in both directions. The vulnerability database was refreshed at the open (Rich's yes). Four of the plan's control predictions were wrong, and the owed Docker tier found a P4c test being rate-limited by the edge it tests — fixed. **Sitting 4 — Task 6, alone — RAN 2026-09-23** (`ea76321`, and `6329275` for the test file's own hygiene): **D9.2 is reachable through the ROUTE** — a launched app's owner deploys a non-sensitive release to production with no administrator, a sensitive one is refused `409 RELEASE_REESCALATED` carrying a checklist byte-identical to the read and deploys once approved, a rejection is final, and a release that is not the one serving staging is refused `409 RELEASE_NOT_STAGED` (`[M8]`, closed). It found and fixed two defects outside the plan — **a staging whose only deploy FAILED offered the failed release as the launch candidate**, and the file's tests left a retire pass racing the next test's `TRUNCATE` (`deadlock detected` in 2 of 11 runs) — and found the plan's control (f) wrong about its mechanism: a field left out of a representation is STRIPPED from both answers, so byte-identity and `tsc` cannot see it. **Sitting 5 — Tasks 7 and 8 — RAN 2026-09-23** (`7edb819`, `bd2a00a`, `3ae1cfd`), both tasks without stopping after Task 7: **§9's IAM change request is the registration's own `change_requested` state** (migration 0022) — once UBC has registered the SP, what it registered changes only on a record that reaches `active`, so `[M9]`'s overwrite is refused and its consequence (an unregistered attribute BUILDING) watched; **one statement of *covers*** makes the first launch compare the recorded ACS and SLO (`[M10]`) and a launched app's `iam-registration` the LIVE check — an added attribute waits for UBC, a removal re-escalates and waits for nobody, a lapsed registration stops everything; and **R4(d)** — the approval snapshot names its baseline, the sensitive fields, a deterministic security note for each and D33's coverage limit, the reviewer is asked before the model, and `code-review` reads the newest verdict. Its controls found the plan's Task 8 control (a) not `tsc`-only: every success body is parsed, so a missing note is a `500` — after the decision is written. **Sitting 6 — Tasks 9 and 10 — RAN 2026-09-23** (`549dda4`, `600d9f0`, `e89c1c5`), in one sitting so the console's Approve button was never broken across a session boundary: **the stored preview** — an administrator takes a preview (migration 0023, thirty minutes, no step-up), approve and reject must NAME it (`400 APPROVAL_PREVIEW_REQUIRED`, `404` for another release's, `409 APPROVAL_PREVIEW_EXPIRED` / `APPROVAL_PREVIEW_STALE`), and the record COPIES its snapshot, so the model is asked once, when the preview is taken — measured with a model that answers differently on every call; **and the approvals screen shows the preview BEFORE the decision**, through the component the record uses, with its id in the URL so the step-up returns to the same preview. Its first suite run found a pre-existing defect — **the rehearsal compared Postgres's clock with the host's**, red 8 then 0 — fixed with a deterministic test; and clicking found **the mock accepting a decision that named no preview**, which it now refuses. **Rich answered its three questions on 2026-09-22**: **SEVEN sittings** (the lean split; eight was recommended); **removing a CWL attribute does not wait for IAM, adding one does** (which approves the plan's one spec action, on §13 D9.2's sentence, in substance — **not yet applied**); and **a sensitive change never returns an approved PIA to `draft` automatically**. **Writing it found six premises false in the code**, each now a Task 1 measurement: `isSensitiveDiff` cannot see a raised production override; the baseline counts a release approved and then rejected; a release freezes the project's NEWEST spec rather than its build's, and accepts another project's build; a rehearsal after launch puts an unapproved release on the live public listener; the gate evaluates the candidate and deploys whatever release is named; and recording an IAM change request overwrites what UBC registered. **Its design**: "launched" is stored (`projects.launched_at`, written once by the first healthy launch deploy); one rule, `approvalRequirementFor`, read by the checklist and by `deployRelease`, compares the release's frozen PRODUCTION config with the last APPROVED release; the gate answers `RELEASE_REESCALATED` or `RELEASE_NOT_STAGED` beside P6a's code; the stored preview binds facts and never the model's words; the IAM change request is the registration's own `change_requested` state; the person-only class is one central rule with its own code (`TOKEN_PERSON_ONLY`); and the contract goes to `1.1.0`, covering P6a's seven additions too. **Acceptance:** `make demo-releases`. *Its inputs, as recorded before it was written:* **It inherited Rich's 2026-09-22 decisions — build the PERSON-ONLY class (`release:approve`, `launch:record`: no token may hold them, no pending action grants them), and §13 names no number of sensitive fields — and, from P6a's execution (2026-09-22):** (1) **Rich's decision — the administrator sees the diff BEFORE deciding, as a STORED preview the approval binds** (the approve request names the preview; the platform refuses if what it would store now differs); (2) **an approval is bound to a RELEASE in code and to a DIGEST in §13**, and the builder is reproducible, so an identical rebuild is a new release needing a new approval — decide which one re-escalation reads; (3) the `code-review` checklist item never reads the reviewer's verdict, which the first real reviewer will need; (4) `make demo-production` re-uses `launch-app` and so is P6b's natural starting state. | D9.2: self-serve production redeploys, sensitive-diff re-escalation (`isSensitiveDiff` gets its first caller), the `diff_snapshot` and its **security-aware** AI summary carrying the reviewer's verdict, and the `auth.attributes` → IAM change-request path (§9). **Demo:** a self-serve redeploy, then a sensitive change refused until approved. **D5's GitHub source driver is placed immediately after this plan** — see below for why the ordering is a security argument rather than a dependency |
| P7 | Custom domains | §23 end to end: `Domain` lifecycle, CNAME + TXT verification, certificate issuance, the upload path, expiry alarms, D27's ordering constraint. **Depends on P6a's public listener.** *Can a custom domain be proved on this laptop? Read from the config on 2026-09-19 — see the note below the table: yes, cheaply, except for real ACME issuance* |
| P8 | Launch package generation — **ABSORBED BY THE LAUNCH PATH PLAN (2026-09-29), its Tasks 10–11** | §9 and D19: the IAM registration package via `saml-metadata-generator`, and the PIA draft. **The two tracked objects themselves moved to P6a on 2026-09-19** (Rich's decision, P6 brief §5 R1) — P8 GENERATES what they carry, and §9's own *"submitted by a human, with a ticket reference pasted in"* is what P6a builds first, the manual driver of the same state transition (D5, D10) |
| P9 | Audience & capacity | §24: the tiers' production effects, pre-warming for `burst: synchronised`, the load rehearsal, upgrade requests through the admin queue |
| P10 | Showcase & forking | §27: publishing, the fork operation, and D32's not-copied list — which is the whole of its security argument |
| P11 | Admin console | §26: the queue as the primary screen, fleet, people, spend, health and risk, audit; built on admin-scoped endpoints of the same public API (D31). **§26's *Scope* changed 2026-09-27 — it gets real design effort — and its DESIGN IS WRITTEN AND DRAWN: [`2026-09-27-admin-console-design.md`](../2026-09-27-admin-console-design.md), as a clickable mockup on the shared design system ([`design/admin-console.html`](../design/admin-console.html)).** NOT PLANNED AND NOT BUILT, by Rich's choice the same day (*"We're just trying to get some sense of a design"*): no `packages/admin-ui`, no plan. **PLAN WRITTEN 2026-10-14** at Rich's *"Plan + review now, build after approval"* (`3011e11`, ~18:47 PDT — *"demos need to start showing what the operator experience is going to look like"*): [`2026-10-14-p11-admin-console.md`](./2026-10-14-p11-admin-console.md), by `manifest-p11-plan` in the third coordinated run, with **the design refreshed against contract `1.9.0` and B's `1.10.0`** the same evening (its §0 and §10's statuses; A14–A19 new). `packages/admin-ui` against a demo fleet in `manifest-mock`, **built in a git worktree and fast-forward merged** (three landings), no contract change; **FRESHLY REVIEWED** ([`2026-10-14-review-of-p11.md`](./2026-10-14-review-of-p11.md), `14cffdc`: approve after the fixes — 1 Critical, 8 Important, 12 Minor) **AND REVISED TO IT THE SAME EVENING (`3d05fc8`) — NINE SITTINGS, NINE TABS. APPROVED BY RICH 2026-10-15 ~08:54 PDT** (*"Approve as revised (Recommended)"*, both flagged decisions as recommended; `ab6c7b7a`) — its build a parallel lane beside B, in the worktree `/Users/rich/Developer/manifest-p11` on branch `p11-admin-ui`. **SITTING 1 DONE 2026-10-15** (`manifest-p11-s1`: Task 1's baseline [`spikes/p11-baseline/`](../spikes/p11-baseline/README.md), `7fd25e4` on `main`; Task 2's skeleton `c2cb418` on the branch — `packages/admin-ui` on 7101, its `admin-ui` Vitest project, `make doctor` asking 7101 and 7113; no landing). **SITTING 2 DONE 2026-10-15** (`manifest-p11-s2`: Task 3's demo fleet `b289297` on the branch — thirteen projects behind `MANIFEST_MOCK_FLEET=demo`, read by id, the queue across them, their streams, every state read back as reachable; four of the table's states were not, and were built as the platform answers them — the plan's *Sitting 2*; no landing); **SITTING 3: TASK 4 DONE 2026-10-15** (`manifest-p11-s3`: the fleet's decisions `979b10f` on the branch — every request body validated, a release signed off on a stored preview, the team's step and UBC's answer written as `records.ts` writes them, an agent's question refused with §26's reason, and the replay's hash keeping that reason (I7); five findings, three of them the plan's text against the platform — the plan's *Sitting 3*) **AND LANDING 1 DONE** — `main` at **`355f612`** (12:13 PDT, the coordinator's window after W5B's walk): `pnpm test` 231 files / 3756 tests twice, `EXPECT_TESTS`/`EXPECT_FILES` 3756/231 in the landing commit, G3 cleared by W5B, the shared checkout's offline install and typecheck read back; **SITTING 4 DONE 2026-10-15** (`manifest-p11-s4`: Task 5's look `74e02bd8` on the branch — the six shared and fourteen operations components ported to TSX in `src/system/`, held markup-identical to the drawing by 103 parity cases, the drawing's stylesheets `@import`ed, the shell's rail the drawing's `ConsoleRail` and its *Sign out* working — the plan's *Sitting 4*; no landing); **SITTING 5 DONE 2026-10-15** (`manifest-p11-s5`: Task 6's queue `dc111c61` and Task 7's release approval pane `df332286` on the branch — the headline from our own band, two bands, the filter and the selection in the URL, `j`/`k`/`Esc`/`/`; a release signed off from a stored preview, its token read from the project's stream, stepped up and back with the reason kept, stale and expired said, decided elsewhere read and never re-decided — walked on the demo fleet; seven findings, one a StrictMode defect only the walk could see — the plan's *Sitting 5*; no landing); **SITTING 6 DONE 2026-10-15** (`manifest-p11-s6`: Task 8's team's step and UBC's answer `6cad9bc0` — submit, file, hand back, record, every body exactly what the operation requires (the certificate on every write, F1), a granted change in its two writes, the team's emailed `/projects/<id>/records` — and Task 9's fleet `800f3f18` — filters and sort in the URL, the set's count, an Incident after the last deploy; the demo fleet's `lastSeenAt` made the platform's, `bf980116` (F2: sitting 2's F5 premise was the mock's); walked on the demo fleet — the plan's *Sitting 6*) **AND LANDING 2 DONE** — `main` at **`6c66944e`** (16:44 PDT): `pnpm test` 244 files / 4076 tests twice, `EXPECT_TESTS`/`EXPECT_FILES` 4076/244 in the landing commit, G3 answered *"land it"* (no app worker live; carried into 1100's GO); G4 after it blocked by a peer's uncommitted file (F7); **SITTING 7 DONE 2026-10-15** (`manifest-p11-s7`: Task 10's project page `b0a96e07` (+ `3637cb9d`) — the data's U1 level from the SERVING release, each environment's two facts and its set, the Incidents by cause with their log tails, the releases, the launch with who has each record and since, tokens named by their minter, an agent's question rejected with the reason as the body and as §26's header, the events live — and Task 11's Health and Settings `23c58ea3` — five panels each saying what it cannot see, *"Read just now from 35 reads"* counted, Settings' 52 rows each held to where the platform reads it; walked on the demo fleet, both controls red as predicted, 56 files / 703 tests twice — the plan's *Sitting 7*; no landing); **SITTING 8 DONE 2026-10-15** (`manifest-p11-s8`: Task 12 `5bff2852` — `make demo-admin`, the console built and walked headless on its mock's demo fleet, nine checks each asserting a shape (the headline from our own band, a release approved through the step-up and read back through the API, UBC's answer read back with production untouched, the fleet, a project's page, Health and Settings) and nothing unexpected on the console; a step of `make ci-acceptance` (13) and of the offline acceptance (20); eight negative controls, two as the plan wrote them answered (the screen's own guard; `NO_FILTER`'s flags never reach the screen) — and **the plan's one whole-branch review**, *approve with fixes* (0 Critical, 1 Important, 6 Minor), **its fix wave `783fb175`**: a certificate expiry typed into UBC's answer is Vancouver's day both ways (it was UTC midnight, the day before), an approval leaves the queue at once, the script's stop is bounded, the walk reads the approval back — the plan's *Sitting 8*) **AND LANDING 3 DONE** — `main` at **`c64f067d`** (22:18 PDT): `pnpm test` 252 files / 4212 tests twice, `EXPECT_TESTS`/`EXPECT_FILES` 4212/252 in the landing commit, no G3 (no `packages/mock` or `packages/contract` change since L2), `make demo-admin` green from the shared checkout, G4 proved (`gpt-6.1-sol`, 0 fallbacks); RUNBOOK and WALKTHROUGH `cdbfd462`; **SITTING 9 DONE 2026-10-16 — P11 IS EXECUTED** (`manifest-p11-s9`, documents only: **Rich clicked it, 09:38–09:51 PDT** — all nine of the WALKTHROUGH's clicks as described, decisions 2 and 3 standing, *"I think this is a fantastic start, I'm sure there will be changes over time, but I really like the shape this is taking"*; one question for later, why a hand-back keeps no reason (the design's A19 — a contract change, at his call); the worktree removed and `p11-admin-ui` deleted — the plan's *Sitting 9*). Serving it through the edge on the real platform is a later plan, **P11b — WRITTEN 2026-10-16** ([`2026-10-16-p11b-admin-console-edge.md`](./2026-10-16-p11b-admin-console-edge.md), by `manifest-p11b-plan` in the fourth coordinated run; its own section below), **REVIEWED by REV4 (`2c47ba24`) and REVISED to it — ✅ APPROVED BY RICH 2026-10-16 ~20:49 (`a8f9eb15`); not started** |

Dependencies among these are real but shallow: P6 is a prerequisite for P7, P8 and
P9; P10 and P11 depend on P6 only. P8 should start earliest of the four that follow
P6, because it feeds the external track below. **P6 became P6a and P6b on 2026-09-19**,
split on D9's own two clauses (*first launch*, then *subsequent releases*) so that each
half demos on its own; only **P6a** is a prerequisite for P7, P8 and P9.

### P7's local proof — feasible and cheap, except for the half that is not

*Rich asked on 2026-09-19 whether a genuinely different URL — something outside
`.manifest.internal` — is possible locally, so that custom domains are known to be feasible
before P7 is written. **Read from the machine's configuration that day; NOT measured.** The check
is ten minutes and belongs in P7's Task 1, like every plan's measurements since P4c.*

**Three additions, and none of them is hard.** The machine already does exactly this for one
zone:

1. **A resolver file.** `/etc/resolver/manifest.internal` is two directives — `nameserver
   127.0.0.1` and `port 7153`. A custom zone is one more `install` line in
   `infra/host/host-setup.sh`, plus the matching `rm` in `host-undo.sh`, which already verifies
   its own removal.
2. **A dnsmasq rule** on `dns-host`, beside `--address=/manifest.internal/127.0.0.2`, pointing the
   new zone at **the public-listener alias P6a adds**. That is the correct target by construction:
   §23 makes a custom domain production-only and public-listener-only.
3. **Nothing at all for certificates.** Every Caddy site here is `tls internal`, and
   `make host-setup` already trusts Caddy's CA in the System keychain — so Caddy mints a
   browser-trusted certificate for *any* hostname on demand.

**THE ONE HARD CONSTRAINT, and this project already paid for it.** `host-setup.sh`'s step 2 says
in its own comment: *scoped to `manifest.internal` — **NOT to all of `.internal`**, which would
break Docker's own `host.docker.internal` and `gateway.docker.internal`.* So scope any new zone to
a **second level**, never a bare TLD. Two names on this machine are already taken: **`.test` is
Laravel Valet's and is never to be touched**, and a `vibonarium.local` resolver exists — which is
also the reason to **avoid `.local` entirely**, since macOS special-cases it for mDNS.

**Suggested name.** A second-level zone under **`.example`**, which RFC 6761 reserves permanently
so it can never be delegated to anyone — for instance `chem-labs.courses.example` beside the
canonical `chem-labs.manifest.internal`. It reads like a department vanity domain in a demo and
cannot collide with a real one. `.localprod` would work too, but an unreserved TLD is a habit that
eventually meets a real delegation.

**What this proves:** a name **outside the platform's own zone**, which the platform does not
control by construction, arriving on the public listener; the canonical hostname still serving
beside it (D26); the refusal of a custom domain on sandbox or staging, which §23 requires the API
to reject rather than quietly ignore; D27's ordering constraint; and **the certificate-upload
path**, which is fully testable locally.

**What it does NOT prove, and P7 should decide what to do about it:** D28 makes verification and
certificate issuance *the same event*, because the CNAME means the ACME challenge is reachable —
traffic already arrives at the edge. Locally there is no ACME and no public CA; Caddy's internal
CA simply issues. **So the real issuance path stays unexercised** unless P7 chooses to run a local
ACME server, which is its own decision with its own cost.

**And one part is honest theatre:** proof-of-control is circular, since we would own the zone
whose control is being proved. But dnsmasq serves TXT records, so the *code path* — the platform
asks for a token, an operator publishes it, the platform verifies it — is genuinely exercised.
**That is the same shape as P6a's rehearsal** (P6 brief R2): it proves the mechanism, never the
external fact, and it should be written down as such rather than discovered.

### Tracked hardening items — small, not a plan of their own

Security hardening the spec now *describes* but no code yet *enforces*. Each is here
so it is not lost between plans, and because a spec rule with no caller is this
project's most-repeated defect. **A plan that touches the named module should fold the
item in and delete its row.**

| Item | Spec | Enforce in | Needs | Why it is not done yet |
|---|---|---|---|---|
| **`egress.allow` may not name a platform surface** — the platform zone (`*.manifest.internal`, UBC's zones) or a `manifest-*` service. Refuse at validation as `EGRESS_ALLOW_INVALID`. | §12 *Egress* (applied 2026-09-16) | `spec/` validation, reusing the reserved-label set; the syntactic check is `runtime/docker/egress.ts`'s `renderAllowlist` today | **P5a Task 9's reserved-label loader** (`projects/reserved-labels.ts`), plus the environment zones | Rich's call (2026-09-16): its own hardening item, built **after P5a executes** so the loader exists. Measured exposure: P5a Task 1 `[M2g]` — the dual-homed egress proxy tunnels raw TCP to any name it resolves on `manifest-platform`, so a declared `manifest-postgres` reaches the platform DB across the east-west boundary. Defense in depth behind the edge's source check (§21), which already refuses the console leg. |
| **Static analysis of app code — `SemgrepReviewer`** — the second implementation of the `Reviewer` seam P6a defines. Offline (C1 forbids a cloud service), **advisory before blocking**. | **D33 and §15** (applied 2026-09-19); §12 deliberately unchanged | `build/`, beside `scan.ts` and `gates.ts` | **P6a's `Reviewer` interface**, so this is one implementation and not a new seam | Rich's call (2026-09-19): tiers 1 and 2 of the code-safety question are wanted, and this is tier 2. It is NOT P6 scope — P6a ships the seam and the honest null implementation, and §20's control map row stays *accepted, with a named plan* until something real lands. A static analyser pointed at AI-written code will find a great deal on its first run, which is why §12's own *block on what a rebuild can clear* rule applies here from the start. |
| **LiteLLM's answers name its deployments** — strip `x-litellm-model-api-base`, `x-litellm-model-name` and the provider's raw `llm_provider-*` headers, and rewrite the body's underlying `model` (e.g. `ollama_chat/qwen3.5:4b` after a fallback) to the LOGICAL name; KEEP `x-litellm-attempted-fallbacks`, which the faculty front-end reads | §7 (*logical names only*) | `infra/litellm/manifest_guard.py` — LiteLLM 1.98.0 has no setting, so by wrapping `get_custom_headers` at the guard's import (`proxy/common_request_processing.py:1087`) | A measurement first, in a throwaway LiteLLM; the front-end told (its *which model answered* reads the body's `model`) | **Rich, 2026-09-30: *"Strip two, before prod"*, then *"All four leaks"* — BEFORE ANY PRODUCTION DEPLOYMENT**; nothing depends on it on the laptop |

### Tracked tooling items — small, not a plan of their own

Work on how the platform is TESTED rather than on what it enforces, kept here for the same reason as the table above:
so it is not lost between plans. **A plan that touches the named test helpers should fold the item in and delete its
row.** It is a separate table because the one above is for security rules the spec describes and nothing enforces,
and its columns do not fit a test's speed.

| Item | Measured | Touches | Needs | Why it is not done yet |
|---|---|---|---|---|
| **A larger local model and an authoring eval** (the capable model's first piece; the front-end's message §3, placed by the front-end enablement plan's sitting 6, 2026-09-27) — an OPT-IN script that pulls a 14–32B open-weights model and adds `default-chat-large` / `-large-onprem` through LiteLLM's `/model/new` (never a `config.yaml` line, which would hand the name to agent keys on machines that never pulled it; `infra/models.txt` stays `qwen3.5:4b` only), and an eval that hands a model `make demo-authoring`'s journey as tools and records its pass rate, tool calls, tokens, cost per pass and wall time — `qwen3.5:4b`'s number first | Not yet. The spec says a 4–8B model's agent quality *"will be poor"* (§21); memory figures for 14–32B are estimates (9–20 GB) | `infra/`, `scripts/`, a new eval harness | the front-end enablement plan's sitting 7 (agent keys); Rich's placement (ORIENTATION §8 *Open*: the capable model) | After the front-end enablement plan. **Rich decided at its sitting 8's close (2026-09-27) that the capable model is OpenAI's for now, at `internal`, behind a setting — the plan's Task 12a, sitting 9a** — so this item is what a later move to UBC-hosted or local weights (options A and D) would measure against, not the first capable model **Task 12a DONE 2026-09-28** (`openai/gpt-6-luna`). **And Rich, at sitting 9a: UBC's on-premise inference already exists — Pickerel**, reachable from UBC's network or from UBC's own LiteLLM in AWS (which routes to Pickerel among other providers; Manifest's LiteLLM stands in for it) — so the on-premise side is the capable model's FALLBACK (Spec action 8, sitting 9b), and whether Manifest joins UBC's shared gateway is ORIENTATION §8 *Open* |
| **The Docker tier's speed** — `pnpm test:docker` takes ~26 min because its 31 files run one at a time over one database, edge, IdP and registry, and **four files are 60% of it**. Ranked candidates: **build each fixture image once per run and share it** (~3–5 min, estimated); **cut what `boot` and `releases/production` spend 384 s of setup on**, once it is measured (up to ~3 min); shorter never-ready and denial-probe timeouts (under a minute together); and — **Rich's call** — owing the full tier less often. **No test is recommended for deletion.** Full write-up: [`2026-09-23-docker-tier-speed-brief.md`](./2026-09-23-docker-tier-speed-brief.md) | P6b sitting 5's run, 2026-09-23: 198 tests, 1575 s; per file, split into setup and tests | `runtime/docker/testing.ts`, `releases/testing.ts`, the tier's global setup, and the four slowest files | **Its first step is a measurement**: time each phase of `boot`'s and `production`'s setup and count the builds per run — the two obvious explanations for `boot` (its compiles, a fixed drain) both measured false | Raised by Rich on 2026-09-23 as a question, and written up at his request; not scheduled. Candidates 1–4 fold into any plan that touches the Docker test helpers; candidate 5 is a policy decision |
| **The published reference's field, schema, tag and error texts still cite the spec** — ~400 references (`§n`, `Dnn`, `Cn`): 349 in schema and property descriptions, 55 in error entries, 15 in tag descriptions, 7 in the unversioned endpoints. The 66 OPERATION descriptions, the document's own, its server, its credentials and the shared parameter/response texts were rewritten in the present tense on 2026-09-30, and `api/contract/docs.test.ts` holds them | 2026-09-30 (the planning session's draft: `docs.test.ts`'s `INTERNAL` allows these by design) | `api/representations/`, `api/contract/document.ts` (`TAG_DESCRIPTIONS`), `api/error-codes.ts`, and the new test's scope | One pass in the same style — what is true now, in its own words — and the test widened to cover them | **Rich, 2026-09-30: *"Operations now, fields later"*, then the same evening, for ALL the docs (*"section or plan numbers … are irrelevant to the person reading the docs"*): PLACED in the launch path plan's merged sitting 10, Task 14's `[S10]` block**, the gate widened to every published text and the guides |
| **Code comments cite sections, decisions, plans and sittings** — across the platform and the faculty front-end, comments name `§n`, `Dnn`, plan tasks, sittings and findings (*"Rich, 2026-…"* included); Rich: *"Later there will be a separate plan to remove all of this from code comments across the app and platform as this is also unecessary"* | 2026-09-30 (not measured) | every package in both repositories | Its own plan — written when Rich places it; a measurement first (how many, where), and a rule for what a comment keeps (the WHY a reader of the code needs, in its own words) | **Rich, 2026-09-30: a separate plan, later** — not placed |

### Tracked defects found in use — small, not a plan of their own

*Added 2026-10-05 by `manifest-fd`, from Rich's own testing on the laptop: what a person met using the platform, which no plan's tests
found. Each row is measured; **Owner** is the repository whose code changes. **A plan that touches the named code folds the row in and
deletes it.** A row the faculty front-end owns is relayed to its live session (CLAUDE.md *Outstanding*) and deleted here once that session
has taken it — this repository never edits `~/Developer/manifest-app`.*

**PLACED 2026-10-13 BY RICH (16:01, answer 3, *"Fold them into A1"*, `c0f969e`): the projects list's `500` into A1's Task 7 (sitting 6), the
event replay's clock order into A1's Task 6 (sitting 5) — each row deleted when its task lands — and FE-56 stays here, its own item later.**
**And FE-59, PLACED 2026-10-13 ~18:14 BY RICH** (*"go with the recommendations"*, through `manifest-coord3`, `40c0f82`) **into A1's Task 6
(sitting 5)**: `iam_registration.recorded` carries `changeRequestedFrom` as the record holds it — a change filed with UBC and UBC's
questions on it read the same in the event today (the front end's FE-59, from its m178) — inside contract `1.9.0` (`launch/records.ts`,
`observability/event-schemas.ts`), so the front end's 1.9.0 adoption (W4) picks it up. **And FE-60, PLACED 2026-10-13 ~18:41 BY RICH**
(*"yes, put FE-60 in sitting 5"*, through `manifest-coord3`, `71928a2`) **beside it**: `iam_registration.sent` and `.submitted` carry
`requestedAttributes` as the record has them (the front end's FE-60, manifest-app `3ba0cab`, for its m177) — the same files, inside `1.9.0`.
**ONE OPEN (2026-10-14): FE-56, carried at Rich's word** (2026-10-09 11:24, *"go with your recommendations on all five"*, `6a4ae2a`).
**The project list's `500` while a project is being created is CLOSED** by A1's sitting 6 (`59a540f`: the list leaves out a project whose
repository is still being made; a read of one project still throws on a missing row), and its row deleted. **The event replay's
order following the database clock is CLOSED** by A1's sitting 5 (`68274fa`: ordered by `audit.events.seq`, migration `0055`), and its row
deleted; **FE-59 and FE-60 LANDED there too**, inside contract `1.9.0`. **And one FIXED the same day, out of plan: FE-57, every node-ts-mongo build refused on proxy-addr** — its record follows
the table.

| Item | Measured | Touches | Owner | Why it is not done yet |
|---|---|---|---|---|
| **FE-56 — a registration drafted from a version no longer on trying-out is sent as it is.** `sendIamRegistration` checks that the draft is the one held (`LAUNCH_DRAFT_CHANGED`) and that it carries the approved PIA number (`LAUNCH_DRAFT_STALE`), never that it was drawn from what a draft would be drawn from NOW (the release serving staging for production's; the newest valid manifest for staging's). The front end tells a stale draft by structure, but only as of its last reading, so a collaborator's new version on trying-out while a page stays open leaves an old draft sendable, and UBC would register what an older version asked for | The front end's F5b sitting 4 review (`manifest-app-w6`, 2026-10-08), reading `launch/records.ts` at `484a7cf`; `~/Developer/manifest-app/docs/api-findings.md`, FE-56 | `launch/records.ts` (`sendIamRegistration`), a new refusal code, the contract | platform | Carried 2026-10-09; placed with the next plan that touches `launch/records.ts` — A1 if its scope reaches the send, else its own small item |
| **D21's rehearsal reads its candidate before it holds production** — named 2026-10-16 by B's whole-branch review (sitting 7), set aside as outside B: `launch/rehearsal.ts` reads the release to rehearse before its environment lock — the pattern B's I2 fixed in `launch/load-run.ts` (`cf6f533c`) | Read, not run: a production deploy under way when the owner presses *Run the rehearsal* would be rehearsed against the release it replaces, and the rehearsal's take-down could undo it, as B's I2 did on staging | `launch/rehearsal.ts` (`runRehearsal`'s candidate read) | the platform | Found at B's last sitting, outside its plan (`manifest-coord5`); the fix is I2's — read the candidate under the environment's lock — with its own red-first test (I2's gated-ensure shape) |
| **`load.docker.test.ts`'s 1 ms case meets a status-0 result the fold does not call a timeout** — B sitting 7, 2026-10-16: *"expected 6 to be 7"* in the Docker tier | About one whole-file run in four, on the old target order as on the new (B's *Sitting 7*, its A/B); exactly ONE stray per red; never by hand in 110+ requests | `launch/load.ts`'s fold (Go's timeout words) or the case's equality | the platform | Its words are uncaptured — the fold keeps no error text. Keep a non-matching status-0's error in the fold first, then decide whether the words or the case are wrong (`manifest-coord5`'s decision 17: not relaxed, so a gap in the words is not hidden). A real run counts any status 0 as not answered — never a false pass |
| **A commit through the API can be told its sensitive change is none, on driver 2** — found 2026-10-14 by A1's sitting 8 (`make ci-acceptance` on the GitHub fake, `make demo-frontend`'s *"its sensitive diff names data.classification"* answered `{"sensitive":false,"fields":[]}`). A RACE: the push's webhook reached the source observer 120 ms before the commit route answered, the observer recorded the NEW commit's valid spec (`app_specs` `5376a13` at 16:25:12.972 UTC), and the route's own `sensitiveAgainstNewestValid` (`api/spec-validation.ts:58`) then took that same commit's row as *"the newest valid"* — the commit compared with itself. Pre-existing (A1 changed none of `api/spec-validation.ts`, `api/routes/source.ts`, `projects/source-events.ts`); driver 1 records synchronously and cannot meet it. The production gate's comparison (FE-54, against the last approved release) is separate. **The fix:** the baseline is the newest valid spec of a DIFFERENT commit (`commit_sha <> the commit's`) — or its parent's — with a route test that records the webhook's row first, red, then green | 2026-10-14, A1 sitting 8, the DB's rows for `frontend-github` | `api/spec-validation.ts`; a route test in `api/source-commit.test.ts` | the platform | **FIXED 2026-10-15 — `a4937a6`** (`manifest-fix2`, the FIX session; its record follows the table). Placed by `manifest-coord4` under Rich's delegation (`b967a8e`): out of plan, after the gentler test tiers' sitting 2, before B; no contract change |
| **A launch demo's RE-USE run right after `make demo-capacity` is red in seconds** — found 2026-10-14 by A1's sitting 8 (both `make demo-launch` re-use runs on the fake after `make ci-acceptance`: *"no call refused (getApproval) — 404 NOT_FOUND"*). `make demo-capacity` leaves its app on its own code-only, SELF-SERVE release (rightly with no approval); the re-use paths of `make demo-launch` and `make demo-production` assert *"the release production serves was approved"* (`packages/journey/src/launch.ts:1712-1722`, `production.ts:350-359`). The platform is right (P6b's self-serve); A1's new demo collides with two demos' checks; `make ci-acceptance` never meets it (it truncates first). **The fix:** the re-use check becomes *"a release of this project was approved, and what serves is it or a self-serve release since"*; then a re-use of each right after `make demo-capacity`, green | 2026-10-14, A1 sitting 8 | `packages/journey/src/launch.ts`, `production.ts` (demo code only) | the platform | **FIXED 2026-10-15 — `f57b3cb`** (`manifest-fix2`, with the row above; its record follows the table). Placed by `manifest-coord4` under Rich's delegation (`1fe7d7f`). TRAPS.md and the RUNBOOK say it is fixed |

**FIXED 2026-10-15, out of plan: the last two rows above — the FIX session** (`manifest-fix2`, the third coordinated run; its GO from
`manifest-coord5` at 00:53 PDT; placed by `manifest-coord4` under Rich's delegation, `b967a8e` and `1fe7d7f`, ordered by `9ab66d7`: after the
gentler test tiers' sitting 2, before B). Four commits, each test-first; no contract change.
- **`a4937a6` — driver 2's sensitive-diff race.** `sensitiveAgainstNewestValid` takes the commit being judged, and its baseline is the newest
  valid spec of a DIFFERENT commit (`newestValidSpec`'s `exceptCommit`, `commit_sha <>`); a dry run, whose commit does not exist yet, passes
  `null`; `secrets.ts`' reader is unchanged. **Held by** a route test in `api/source-commit.test.ts` that records the webhook's row FIRST (the
  call `processDelivery` makes, inside the commit's window) and asserts two rows and the route's own `appSpecId`: red at HEAD with exactly A1's
  answer, `{"sensitive":false,"fields":[]}`; green; red again with the exclusion removed. **A test changed what it asserts**: P5a sitting 6's
  `projects.test.ts` case read an unchanged manifest back from jsonb by validating ONE commit twice — the self-comparison this removes — so it
  now does it across two commits (a README-only commit after the manifest's) and asserts the same commit validated twice answers its change both
  times (red with the exclusion removed). **Decided:** a different commit, not *the commit's parent's* (the placement's alternative) — the
  parent needs a git read per validation and a fallback when it was never validated or was invalid; the cost is that the baseline is newest
  by TIME, so an older commit validated after a newer one is compared with its descendant, as it always was (the review's M1, now said in the
  comment). **`make demo-frontend` on the fake** (the `.env` swap, restored byte-identical by `cmp`) green in 127 s — but the race did NOT occur
  in that run (one `app_specs` row per commit: the route recorded first and the webhook's fallback skipped), so the route test is the proof.
- **`f57b3cb` — the launch demos' re-use check.** `packages/journey/src/launch-trace.ts`: what serves was approved, or nobody decided it
  (`getApproval` `404 NOT_FOUND`, by status AND code) and another release of the project was approved BEFORE the instance answering for
  production was made (among `listReleases`' newest 50, as `releases.ts`' `lastApproved` reads); a failed read throws. **Each launch demo
  collides with `make demo-capacity` on its OWN driver** — `make demo-production` on driver 1 (`launch-app`), `make demo-launch` on the fake
  (`launchpath-github`); driver 1's `make demo-launch` (`launchpath-local`) never meets it, so the GO's *"demo-capacity then demo-launch re-use
  on driver 1"* was corrected (accepted by `manifest-coord5`, 00:58). **Red first, on the old journey code:** the fake — `make demo-capacity`
  green 961 s (`make demo-launch` fresh first), then `make demo-launch` re-use RED in 5.5 s, *"no call refused (getApproval) — getApproval
  failed with 404 NOT_FOUND"*; driver 1 — `make demo-capacity` green 748 s (`make demo-production` fresh first), then `make demo-production`
  re-use RED in 4.7 s, the same. **Then green:** `make demo-production` re-use on driver 1 in 4.8 s (*"self-serve, serving since 08:37:10Z;
  44f778c7 approved at 08:25:35Z"*) and `make demo-launch` re-use on the fake in 160 s, every check (8b and steps 9–11 included).
  `launch-trace.test.ts` was red against a stub of the old rule. **Decided:** *"since"* is read from the serving INSTANCE's `createdAt` (a
  self-serve deploy is no earlier; A1's replacements only make it later), not the release's, and not launch-readiness's baseline (which
  excludes staging's candidate); no `make demo-launch` on driver 1 (it would exercise only the approved branch, which the unit test holds).
- **`1c69a66`** — the two *"three fixture users"* comments (`config.ts`, `sso/sign-in.ts`) no longer count: the IdP has five since `435fd39`.
  **The Docker tier was not owed** (`manifest-coord5` accepted, 00:58): `api/`, `packages/journey/` and `src/config.ts` are outside CLAUDE.md's
  list, and `sso/sign-in.ts`'s change is a comment — typescript 5.9.3's `transpileModule` emits byte-identical JS before and after (sha256
  `7b2c9794…dcd84c`).
- **`93a128f` — the review.** A fresh read-only reviewer read the three commits (`projects.test.ts`' change its named focus): **APPROVE,
  nothing Critical or Important**; it found no reader that relied on the self-comparison (`make demo-releases`' own `POST /spec` calls on driver
  2 were exposed to the race and are now right). M1 (the comment's overclaim) and M2 (`launchTrace` untested — three cases over a real client and
  a stubbed fetch, each throw red with the read swallowed) fixed; **M3 recorded**: the newest-50 window can false-red after ~16 `make
  demo-capacity` runs with no truncation between (the detail names the window); **M4 recorded**: the re-use check now trusts the gate's
  self-serve judgement — an unapproved SENSITIVE release in production would need a gate defect, and `make demo-releases` holds the gate.
- **Gates:** `pnpm test` 3688/224, 0 failed, 1061 s on `f57b3cb`'s tree; on the final tree (`93a128f`) twice, **3691/224, 0 failed** —
  1013 s (02:01:43–02:18:39, load median 2.65) and 1011 s (02:18:47–02:35:41, median 3.06) — through the wrapper (utility, scale 5);
  `EXPECT_TESTS` 3680 → 3691, `EXPECT_FILES` 223 → 224; the slow list GT2's four (the FE-36 pair, `truncate.test.ts`' lock budget, the OpenAPI
  document); lint, typecheck, format:check clean. **The machine at the close** (measured 02:36): the three demo apps' twenty containers
  removed by name (`docker rm -f -v`, allowed), then `dead-app-resources.sh --apply` (6 networks, 15 volumes), `litellm-orphans.sh --apply` (4
  users) and `app-images.sh --apply` (10 images), each re-measured 0; eight stale edge routes (`srv0` 5, `srv1` 3) deleted by id on 7119; the
  GitHub fake's container and volume removed (absent at the start); the 16 orphaned driver-2 mirrors as found (named, never removed); `.env`
  restored byte-identical (`cmp`); **7100 on real GitHub from `.env`** (G4: `gateway-controls.sh start real`, one call to `default-chat-large`
  answered by `gpt-6.1-sol`, attempted fallbacks 0); **0 projects** (`psql`); `make verify` 67, 0 failed, 0 warnings, per-app 0/0/0, runtime
  routes 0; Docker networks 12, as found.

**FIXED 2026-10-13, out of plan: FE-57 — every node-ts-mongo app's build refused on proxy-addr** — at Rich's word (2026-10-13 12:34,
*"Bump the lockfile now (Recommended)"*, `ccc8715`), by `manifest-p9` in `5869070`. **The defect:** from the vulnerability database of
2026-10-09 (`701d882`), every node-ts-mongo build was refused `BUILD_SCAN_BLOCKED` — *"1 high or critical finding(s) this build introduced:
GHSA-jqcg-44mw-7w3h (proxy-addr) … Update the dependency and rebuild"* (CVE-2026-90711: IP spoofing through an IPv4-mapped IPv6 trust subnet;
proxy-addr 1.1.0–2.0.7, fixed in 2.0.8; Critical in Grype v0.118.0). Its source was the PLATFORM's blueprint: `skeleton/package-lock.json`
resolved express 4.22.2's `~2.0.7` to 2.0.7, every new app copies that lockfile, and no agent may change the stack — so nothing a faculty
member or agent could do cleared it. Found when Rich's `reading-check-ins` failed three builds in A8's click (`bd9a6936`, `4a6ef907`,
`b2a0b18e`; the front end's reference 783B-300E); **the front end filed it as its FE-57**. **The fix:** proxy-addr 2.0.8 (in range, the same
two dependencies), the entry regenerated by npm 11.6.2 itself against the offline mirror (`npm update proxy-addr --package-lock-only`, an
empty cache) with only its `resolved` host put back to `registry.npmjs.org`; its integrity agreed three ways (the mirror's metadata, the
tarball in its storage, registry.npmjs.org); `fixtures/saml-sp`'s lockfile moved with it (held to the skeleton's versions; its `trust proxy`
is what the identity tier drives through the edge). **Held by** a new case in `blueprints/blueprints.test.ts` — no shipped lockfile resolves a
package below the fix of an advisory that refused its builds, and every copy's `resolved` names its `version` — seen red at HEAD on both
lockfiles, and its `resolved` half red with 2.0.7's tarball under 2.0.8's version. **Measured:** `npm ci` of the new lockfile from the mirror
alone, an empty cache: 163 packages, proxy-addr 2.0.8, the lockfile byte-identical after; Grype on the platform's own database: the old
install has GHSA-jqcg-44mw-7w3h Critical, the new one does not (two Medium `qs` 6.15.3 findings, fixed in 6.16.0, are on both — they do not
block; not acted on). **Through the edge:** `make demo-journey` on driver 1, 7100 restarted on `5869070` (the skeleton is read once at boot,
`index.ts:140`), every check passed in 52 s — journey-app's build `904f2d0f` succeeded, its scan *fixable 0 High, 0 Critical; not stale*, step
7 *"scans: met"*, and the running container's proxy-addr 2.0.8. **Gates on `5869070`'s code:** the three fast gates clean; `pnpm test` twice,
3534/212 — 1052 s with one red that is not this change (`observability/bus.test.ts`, the database clock stepping back — the row above) and
1053 s, 0 failed; the Docker tier once, 290/290 in 44 files, 0 skipped, 1538 s, unmoved (networks 16 → 23); `make verify` 67, 0 failed, 0 warnings (the mirror holds all 294 pinned tarballs); 7100 then restarted from `.env` on real GitHub (G4: the capable model registered, its fallback set, `ubc-qwen-27b` registered). **The operator's admin grant for A8's re-staged click was REFUSED by the classifier** (`[Permission Grant]`, 2026-10-13 ~13:50 PDT, tried once and not another way): `bash scripts/admin-grant.sh grant opr000001 "A8's click re-staged after the proxy-addr fix (Rich, ccc8715)"` is Rich's, handed to him through `manifest-coord2`; operator read `member` after it. **An app seeded before `5869070` keeps its own lockfile** and is refused on every build until
that lockfile moves (TRAPS, *Found in use*); since 7100's truncations no project row holds one, and `a8-clocks-1`'s repository is unowned.
**FE-57 relayed** to `manifest-coord2` for the front end's live session.

**Before it, NONE OPEN (2026-10-08).** The four rows Rich's testing of `ask-my-notes` produced (2026-10-05, `manifest-fd` — whole, with their
measurements, at `6048dac`: `git show 6048dac:docs/superpowers/plans/2026-08-29-plan-roadmap.md`) are cleared, in the coordinated run Rich
opened that morning (`~/Developer/manifest-app/docs/plans/2026-10-06-coordination.md`):

- **The two the platform owned are FIXED** — out of plan, at Rich's word (2026-10-08 09:07, answer 1, `4abbbc8`), by `manifest-p0` in
  `1e96502`. The `proof-app` starter reads `COURSE_CODE` at startup, so a `manifest.yaml` that drops its `env:` declaration fails the
  FIRST BOOT — before the app connects or listens — with *"COURSE_CODE is required and was not injected (§8). Declare it in manifest.yaml
  under `env:`, or remove every read of it"* in the deploy's output, which the building agent reads, never behind a signed-in `/api/me`.
  `AGENTS.md` now says that every variable the code reads is in the injected table or in `env:` (removing an entry removes its reads; read
  your own at startup), and that `/api/me` answering `401` is signed out while any other failure is the app's own error to show. Held by
  `blueprints/proof-app-boot.test.ts` (new: the real `server.js` booted against stub libraries in a child process) and two cases in
  `blueprints/blueprints.test.ts`, each seen red first; with `AGENTS.md` at HEAD both pack cases go red, and with the starter's page
  showing *Not signed in* for any failure only the page case does. And on the REAL image `make demo-identity` built (`43f9106c7b59`,
  network off): without `COURSE_CODE` it exits 1 at `server.js:70` with that sentence; with it, it reaches the next required read. Gates on
  `1e96502`'s code: the three fast gates clean; `pnpm test` twice, 3400/207, 0 failed (988 s, 982 s); the Docker tier once, 289/43, 0 skipped
  (1351 s, unmoved; networks 12 → 19); `make verify` 67, 0 failed, 0 warnings; `make demo-identity` (steps 0–9, 34 s) and `make
  demo-journey` (eight steps, every check passed, 83 s) on driver 1, 7100 then restarted from `.env` on real GitHub. No other defect found.
  **An app seeded from the starter BEFORE `1e96502` keeps the per-request read** (TRAPS, *Found in use*).
- **The two the faculty front-end owns were TAKEN** by its session `manifest-app-w1` (the run's A1), from the coordination plan's
  Appendix B, which carries their measurements, **and FIXED on manifest-app's `main` the same day** — `ec7cf43` (a plan on the first model
  the session offers) and `e25cdd2` (a fault's change sees the app's output); manifest-app's own records follow them. **The stop-gap
  `MANIFEST_APP_PLAN_MODEL=default-chat-large` is no longer needed** — it names only the front-end's first choice now; removing the `.env`
  line is Rich's (RUNBOOK, *The building agent's models*, corrected by the FE-46/47/5 plan's sitting 2).

### The authoring API — BRIEFED 2026-09-19, PLACED 2026-09-22: after the GitHub source driver, which is after P6b — **WRITTEN 2026-09-25: [`2026-09-25-authoring-api.md`](./2026-09-25-authoring-api.md), 13 tasks in ten sittings — APPROVED BY RICH 2026-09-25 AND BEING EXECUTED; SITTINGS 1 (THE MEASUREMENTS), 2 (F7, AND THE WRITE PRIMITIVE REBUILT) AND 3 (THE READ PRIMITIVES, AND READING OVER THE API) DONE 2026-09-25, 4 (COMMITTING OVER THE API, AND BUILDS OF THE RIGHT SPEC), 5 (APP SECRET VALUES), 6 (THE REFERENCE, COMPLETED), 7 (THE CONSOLE AND THE MOCK), 8 (THE GUIDES, SERVED, AND THE HTML REFERENCE) AND 9 (WHAT THE D5 PLAN HANDS OVER, A TOKEN'S SECRET IN NO IDEMPOTENCY RECORD, AND SPEC ACTION 4) DONE 2026-09-26; SITTING 10, THE ACCEPTANCE, DONE 2026-09-27 — THE PLAN IS EXECUTED**

**WRITTEN 2026-09-25, at `8534e2e`.** Thirteen tasks; ten sittings, **approved by Rich on 2026-09-25** (nine and eleven were offered). **Sitting 1 — Task 1, the measurements — is DONE, 2026-09-25**: every premise the plan was written against holds and no boundary moved; `[M1]` is measured in the SHIPPED driver 1 (both attacks work, and `commitFiles` throws only after the damage); the HTML renderer is **Scalar 1.72.0** (Redoc cannot be made offline); `manifest.yaml`'s JSON Schema is `zod-to-json-schema` with no v4 port; the corrections are `[M<n>]` blocks on Tasks 2, 3, 4, 9 and 11 ([`spikes/authoring-baseline/`](../spikes/authoring-baseline/README.md)). **Sitting 2 — Tasks 2 and 3 — is DONE, 2026-09-25**: **F7's fix (option (a)) was measured over 320 hand-read answers and did NOT measure better** (22 → 30 reversals), so it is not adopted — `added`/`removed` stay published (contract `1.3.0`) — and **Rich then chose option (b), applied the same evening: no model sentence for a CWL attribute change** (ORIENTATION §8, *Decided*); and **every commit, on both drivers, is now built with git plumbing and no worktree** (`source/plumbing.ts`), the symlink attacks contract cases on both — which found that a race lost inside git's receive-pack is not `[rejected]`, and that the plan's driver-2 push reader would have read a refused push as a success. **Sitting 3 — Tasks 4 and 5 — is DONE, 2026-09-25**: both drivers read a commit's tree, a text file, a first-parent history and one commit's changes (`source/reading.ts`), and the API publishes them as `getTree`, `getFile`, `listCommits` and `getCommit`, with examples, inside `1.3.0`. It found that **the plan's history cursor lost a commit across a merge** (now a first-parent walk), that **a path handed to `ls-tree` is a pathspec** (`:(top)` magic; `src/` lists what is inside), and that **four new operations turn two package gates red** until the plan's Task 10 — so `manifest-mock` now answers an operation from the document's own example (Task 10's first step, done early) and the console parks the four for Task 10. **Sitting 4 — Tasks 6 and 7 — is DONE, 2026-09-26**: `createCommit` commits writes and deletions on `main` against a named base, checked before anything is written — the path and text rules, secret-shaped values, the base and the tree, and the `manifest.yaml` the commit would leave, which must be valid — with a dry run, its own `source:write` capability, and the platform's own record of who made each commit (`repository.committed`, read back as `madeThrough`); every validation now publishes `spec.validated`; and **a build of a named commit uses THAT commit's validation** (it had used the newest), while a manifest must name the project's own blueprint. It found **a secret in a commit's MESSAGE committed and written to the audit trail unredacted** (the route now scans the message), a 413 hint made false by the new route, and three gates a new event type, capability or migration turns red that no Files list named. Driven through the edge, including a real build of a commit that was not the newest. **Sitting 5 — Task 8 — is DONE, 2026-09-26**: an app's declared secrets are set write-only per environment (`listAppSecrets`, `setAppSecret` — the API's first `PUT` — and `clearAppSecret`, names only, never a value), a token for sandbox and staging and a stepped-up person alone for production (Spec action 2's option (a)); **a deploy refuses a release that declares a secret with no value** (`RELEASE_SECRET_NOT_SET`, before anything starts), where it had dropped the variable silently. It found **the idempotency record keeping an unkeyed hash of every mutation's body — for a secret, the value** (now keyed with the server's session secret), **and `mintToken`'s record keeping the PLAINTEXT delegated token** — P5b's; **Rich chose option (a) the same day, and Task 12 builds it**: the record keeps the token without its secret and a replayed mint answers `409 TOKEN_ALREADY_MINTED` (ORIENTATION §8 *Decided*), a one-byte minimum that the redactor could never have redacted (now six characters), and a Docker-tier fixture cache macOS had half-deleted. Driven through the edge: the refusal, the value in a real container's environment, step-up, and the token refused production. **After the close, a cold-start review of Task 9 against the code found six more** — above all that **the published document never says how to use a delegated token** (it declares only the session cookie, *"Delegated tokens arrive in P5b"*), and that Task 9's red-first gate cannot be committed module by module under the four-gates rule; Task 9's second `[S5]` block carries all six. **Sitting 6 — Task 9 — is DONE, 2026-09-26: the published reference is complete, and a gate keeps it so.** Every operation, parameter, tag, schema and property is described; every JSON operation carries a request and response example that is a REAL answer captured from the route's own tests (`examples` now required and typed); every error code publishes a meaning and a remedy — the 24 codes inside `details` too — and every event type a sentence and an example; `manifest.yaml` is published as a JSON Schema held to §7's own schema by a corpus; and **the document now declares the delegated token**, with fifteen operations session-only and refused by the route wrapper itself. `api/contract/docs.test.ts` read 1079 gaps and 35 internal names at the open and reads none; an independent linter (`@redocly/openapi-core`) reports no error. It found **the API answering an internal plan name on the wire** (`builtBy: 'P9'`, which the console showed a faculty member), **`mintToken`'s published description claiming the platform keeps only a hash of the secret** (false until Task 12), **`ai.budget.per_user_monthly_usd` applied to nothing** (named for Rich, ORIENTATION §8), **the wrapper's credential refusal asserted by no test alone** (now one), and that **pnpm 11 refuses an offline add in the workspace** on a supply-chain check of the whole lockfile — so the linter is resolved through `openapi-typescript`, and Task 11's renderer add may need the network. **Sitting 7 — Task 10 — is DONE, 2026-09-26: the console reads, changes and attributes a project's source, and sets its app secrets, and every operation has a caller again.** A *Code* tab — the tree at `main` kept as the base of every edit, text files edited, created and deleted, *Check* as a dry run and *Commit*, `main` moving said and never acted on, and the history with who made each commit in the platform's own record — and a *Secrets* tab, per environment, write-only, with production's step-up link; `DELIBERATELY_UNCALLED` is empty again (51 of 51). `manifest-mock` holds all fifty document examples to the Ajv validator it answers through, and answers four keyed on what names them — unkeyed, it gave one file's text under another's name and answered a dry run as a commit. **Driving both screens in a browser against the mock found three defects no gate could see** (committed edits left on screen, a read's refusal under another file, and a misattributed section), and that the token screen and WALKTHROUGH still claim a minted secret cannot be shown again (Task 12's). **It measured that Task 11's renderer cannot be added offline**, and Rich chose the network for that one add the same evening. **Sitting 8 — Task 11 — is DONE, 2026-09-26: the API's documentation is served by the API, shown in the console, rendered as an HTML reference, and held true by gates.** Nine guides in `docs/api/`, for a developer and an agent at once, whose every code block is an `example-*.ts` file type-checked and run against `manifest-mock`; four reference pages, two tables and `llms.txt` generated from the document by `pnpm docs:write` and held by a drift gate; `GET /v1/docs`, `GET /v1/docs/{slug}` and `GET /v1/openapi.json` (byte-for-byte the published document), any credential; §22's path as data, held to the document both ways; the console's *Docs* screen and `reference.html` — Scalar's standalone bundle, which made no request to any host but its own in a browser. **The one networked add moved a control-plane resolution** (drizzle's optional OpenTelemetry peer, no runtime effect), and **a workspace link cannot be added offline either**. The mock now plays two platform refusals — a stale base, an emptied manifest — so the guides' refusal examples run. **And after its close, at Rich's request, `pnpm docs:html`** writes the whole documentation — guides and reference — as one page opened from disk, with nothing running. **Sitting 9 — Task 12 — is DONE, 2026-09-26: everything the D5 plan handed over is built, a mint's secret is kept nowhere but its answer, and §7's per-user budget says what §10 decided.** The mirror's scan reads every new commit to the end and names one too large to scan (`repository.scan_incomplete`) rather than marking it read; no event's sentence names a PUID (the plan's sweep found four of six — `tokens/pending.ts` and the approval's blank-name fallback were the other two), while the PUID INPUTS stay, because requiring one is the type-level refusal of a token actor at three routes; the D5 review's six minors are fixed, each red first; every driver-1 demo refuses a driver-2 control plane before it creates anything (`require_driver`); a replayed mint answers `409 TOKEN_ALREADY_MINTED` and no idempotency record holds a token's secret — migration 0032 scrubbed the stored ones, **measured on a real row, the token still authenticating**; and Spec action 4 is built — the per-user AI budget refused above the project's quota, and a validation's first `warnings` (`SPEC_FIELD_NOT_ENFORCED`) on the Manifest panel and under Check and Commit. **A negative control stayed green because an earlier layer refused first** (the offline sync, before the new visibility check), and **a warning wore the refusal's red** until the screen was clicked. **Sitting 10 — Task 13, the acceptance, and the plan's one whole-branch review — is DONE, 2026-09-27: THE PLAN IS EXECUTED.** `make demo-authoring`: an agent on a delegated token reads the served documentation, commits a bulletin board to the bare skeleton, is refused six ways by their codes, meets a person's symlink to `.git` with a canary that never fires, builds exactly the commit it wrote with that commit's own validation, is refused the deploy until it sets the app's declared secret, and is refused production's — then a student posts and an instructor replies and pins it; **green three times on each driver**, the seven negative controls each seen, every other demo green, and clicked on the platform. **A cold reader — a fresh agent with only the platform's address and a token — built a different app from the served docs alone, first time**, and its five gaps are fixed in the guides. The review found **no Critical and two Important: a commit that LANDED could be answered 5xx and left unrecorded, and one Idempotency-Key replayed another resource's answer** — both fixed red first — and six minors, deferred. It found **the board's first run signing nobody in, silently** (a CWL app without `express.urlencoded`; the knowledge pack does not say so) and, clicking, **a Code screen that said main had moved to the OLDER commit after every reload**. Spec actions 1 and 3 applied at its opening; Spec action 1's plan is next. **Rich decided six things the day it was written** (the plan's *Decided by Rich*): F7's fix is its first task after the measurements; the acceptance is a **bulletin board** an agent builds from the bare skeleton through the API, on both drivers; the plan covers **the full end-to-end path**, and **the documentation must let humans and agents drive the API from it alone**; **app secret values are built here**; a running app's output is **a spec action now and a later plan**; and the reference is **Markdown served and in the console, AND a rendered HTML page** (one new package, at his yes). **Writing it measured that the D5 plan's path guard does not hold against a symlink a person pushed** — a write through `meta → .git` replaced `.git/config` and its `core.fsmonitor` RAN during `git add` — latent while only a new project's seed commits, and live the day an API commits; Task 3 removes the worktree altogether (git plumbing, planned against the base tree, verified, pushed non-forced). It also found `startBuild` pairing a commit with the newest spec, and an app's declared secret dropped at injection with no refusal. **Three spec actions were drafted; one is applied**: §20/D24 (a production secret set only in a session with step-up — Rich chose option (a) at sitting 4's close and it was applied on 2026-09-26); §14 (a bounded read of sandbox and staging output — its own later plan) and §17/§22 (the slice in Phase 2; the API's documentation served by the API) wait for sitting 10.

**Rich, 2026-09-22:** its own Phase 2 plan, in the order **P6b → D5's GitHub source driver → the authoring slice** (and, on 2026-09-24, **the vulnerability database in the console after it** — its own section below); **text files only in v1**; the front-end project is specced against the slice rather than waiting for sandboxes; **S5 is not scheduled until after it**. The slice writes through `SourceDriver`, which the GitHub plan gives a second implementation and puts the build path behind, so the write path is designed once. The cost — a front-end team waits one plan longer — was stated and accepted.

**Not in the plan set, and that is the open question.** §17 bundles authoring with sandboxes in
Phase 3, and Phase 3 is blocked on S5 — but
[`2026-09-19-authoring-api-brief.md`](./2026-09-19-authoring-api-brief.md) measured the split and
found that **most of what a front end needs does not touch S5 at all**: committing files to a git
repository and writing `manifest.yaml` are control-plane git operations, not sandbox operations.

The brief's finding in one line: **an app can be deployed through the API and cannot be created
through it.** The contract is 23 `GET`, 9 `POST`, 2 `DELETE` and **zero `PATCH`/`PUT`**; it carries
no repository reference at all; and `validateSpec` reads `manifest.yaml` rather than writing it.
The write primitives mostly exist and are unexposed — `commitFiles` is traversal-safe, D13's
overwrite of an app-supplied `Dockerfile` is tested with a hostile fixture, and `exec` is
implemented in both drivers, **called by nothing and not covered by the driver contract suite**.

**Sized at 8–14 tasks for the no-S5 slice.** Five decisions are Rich's (the brief's §6), the first
being whether it becomes its own plan and where it sits. **One ordering dependency is real**: a
spec write path makes D9's sensitive-diff re-escalation load-bearing for the first time, and P6b
is what builds it. **This is one of two instances of the same rule** — see *D5's driver 2* below:
*anything that widens who can change a spec goes after the gate that inspects spec changes.*

### D5's driver 2 — the GitHub source driver. PLACED AFTER P6b, 2026-09-19 — **WRITTEN 2026-09-24: [`2026-09-24-d5-github-source-driver.md`](./2026-09-24-d5-github-source-driver.md), 15 tasks in Rich's eight sittings. SITTING 1 — THE MEASUREMENTS — SITTING 2 — THE BUILD PATH AND THE KEY'S CUSTODY — SITTING 3 — THE FAKE, ITS CONTAINER AND THE CONFORMANCE RUN — SITTING 4 — THE DRIVER AND ITS WIRING — RAN 2026-09-24, SITTING 5 — WEBHOOKS AND ENFORCED-PRIVATE — RAN OVER MIDNIGHT INTO 2026-09-25, SITTING 6 — PUSH-TIME SECRET SCANNING, `main` PROTECTED AND THE REPOSITORY LINK — SITTING 7 — P6b's INHERITED FINDINGS — AND SITTING 8 — THE ACCEPTANCE AND THE PLAN'S FINAL REVIEW — RAN 2026-09-25. ✅ EXECUTED 2026-09-25, ALL 15 TASKS IN RICH'S EIGHT SITTINGS** *(which sitting is next: the plan's sittings table, and ORIENTATION §7e)*

**WRITTEN 2026-09-24, at `7045a99`.** Fifteen tasks in the eight sittings Rich chose. The conformance run is placed in sitting 3 as the fake's own check, with an overflow rule that moves it to sitting 4 if sitting 3 runs long. **Writing it measured, on this machine, the facts its *Read this first* lists** — each re-run by its Task 1 into `spikes/d5-baseline/` — and the ones that shaped it are:
- Gitea (1.27-dev, 342 paths) and Forgejo (16.0-dev, 326) expose **no** GitHub App endpoint.
- Git over HTTP needs only core git's `--stateless-rpc`; Alpine's git 2.49.1 has no `git-http-backend`, and none is needed.
- **A token handed to git in argv or in the URL leaks into the `SourceError` message that goes on the wire**; only `GIT_CONFIG_*` in the environment does not.
- **The build's secret gate misses GitHub's stateless `ghs_APPID_JWT` installation token** (rolled out from 2026-04-27), which this plan puts into circulation.
- A platform container reaches `127.0.0.1:7100` through `host.docker.internal`, and is refused `403` at the edge, so webhooks take the edge's own route and the edge does not change.
- **A free organisation cannot protect a private repository's `main`** (GitHub's own description), and **an installation token cannot create a repository on a personal account** — so `Manifest (local dev)` must live on a free ORGANISATION.
- A non-forced fetch refuses a rewritten upstream `main` and keeps the mirror's history.
- **F9 reproduces on the real model: 4 of 10 summaries had Markdown, and 3 of 10 an invented or misattributed verdict, every one after the prompt's own instruction to state the verdict.**

**Its three spec actions were approved and APPLIED the same day** (the section *Spec actions raised by the D5 plan*, above). One follow-up is open: a §19 row for the production GitHub organisation.

**SITTING 1 — Task 1, the measurements, alone and first — RAN 2026-09-24** ([`spikes/d5-baseline/`](../spikes/d5-baseline/README.md); the count is in the defect-rate table). **Every premise above held**, most of them exactly — and driving them found what the plan did not know: **after ONE rewrite of GitHub's `main`, every later non-forced fetch reports the same refusal, so a normal push is never an update** — never scanned for secrets, validated or reported — and the driver's `headCommit` would answer the frozen `main` as current for ever. The fix (a second, forced refspec into `refs/manifest/upstream/*`) is measured and corrects Tasks 7, 9 and 11. **Task 13's check withholds 7 summaries in 10 under Task 13's own prompt, and none of them states a verdict** (backticks round a hostname; *"previously blocked"* describing egress) — over the plan's own line. **Rich decided it the same day: the summary becomes STRUCTURED OUTPUT** — the model fills a JSON schema with one sentence per change and no field a verdict could go in (measured 10 of 10 in shape, 0 decision words), and Task 13 is rewritten for it, with Decision 22 making a schema the rule for every platform model call whose answer is read. **He also switched the chat model to `qwen3.5:4b`**, a thinking model run with thinking off — Ollama's `think: false` pinned in the LiteLLM mapping, which a request cannot override, without which it streams no content at all — and added `default-chat-reasoning` and `default-chat-onprem-reasoning`, the same model with thinking on. Its two spec actions are listed above, approved and APPLIED the same day. F9 itself reproduced (3 in 10, twice). **The contract first moves in Task 2, not Task 8**, which takes the `1.2.0` bump. The rest: Fastify is 5.12.3; a bare `compose down` exits 0 with the profiled fake still running (so `make down` and `make reset` name the profile); two of GitHub's schemas do not compile in Ajv without a `nullable` normaliser; an inherited `GIT_TRACE_CURL` file can hold a token. **No sitting boundary moved; Rich's eight stand.**

**SITTING 2 — Tasks 2 and 3, the build path behind `SourceDriver` and the App key's custody — RAN 2026-09-24** (`5758330`, `ef464a3`; the count is in the defect-rate table). **The roadmap's finding 2 is closed by the compiler**: `RepoRef` carries no path, so the builder and the code reviewer ask `SourceDriver.localGitDir` for the commit, and `startBuild` refuses one the repository lacks with `409 SOURCE_COMMIT_NOT_FOUND` rather than a build that fails at `git archive`. `describeSourceDriver` is D5's contract, eleven cases; driver 1 passes it and driver 2 must pass it unchanged. **§20's *same custody class* is one rule with two callers** — a control plane handed a `644` master key refuses to boot, measured — and `make up` mints the fake App's four credentials beside the master key. The contract is `1.2.0`. What executing found: the plan's driver left `SOURCE_FOREIGN_REPO` registered and unthrowable (retired); **registering an error code moves `openapi.json`** (the `ErrorCode` enum is the registry — sitting 1's F8 in a second shape); two pieces of the plan's code let a raw `TypeError` or `node:crypto` error escape where a coded refusal belongs; its mint script contradicted its own Step 5; and the approval preview can now answer a code its operation does not list, reachable only after a force-push on driver 1, which Task 12 closes. **No sitting boundary moved.**

**SITTING 3 — Tasks 4, 5 and 6, the fake, its container and the conformance run — RAN 2026-09-24** (`038cdf4`, `f10f895`, `a874895`; the count is in the defect-rate table). **Rich's decision is built**: `@manifest/github-fake` answers App JWTs, stateless installation tokens scoped to repositories and permissions, an organisation's repositories and git over HTTP; every JSON answer it gives is held to GitHub's OWN schemas; it runs as `manifest-github-fake:local` behind `--profile github` on `127.0.0.1:7110` (`make seed` builds it; `make down` and `make reset` name the profile), and `make doctor` and `make verify` grew to 20 and 57. **The real leg ran, at Rich's yes** — `Manifest (local dev)`, App 5068172, both repositories deleted — and `golden.json` now holds GitHub's MEASURED answers: three differed from the documentation and the fake was corrected (a token's permissions answer adds `metadata: read`; a read-only push is refused *"Write access to repository not granted."*; and creation needs `administration: write` alone). **That last one met Spec action 3's condition: a token SCOPED to another repository CREATED a repository** — offered with three options, and **Rich chose (b) the same evening: §20's bullet 1 is corrected** (the section above). What else executing found: the plan's code had a `tsc`-only error and a `500` where a `401` belonged; GitHub's schema does not require `visibility`, so one of the plan's controls could not show what it claimed; the fake's base is Alpine 3.24.1, so its git is 2.54.0, not 2.49.1; and `[M19](f)` has no step in the conformance script (owed to sitting 8). **No sitting boundary moved.**

**SITTING 4 — Tasks 7 and 8, the GitHub driver and its wiring — RAN 2026-09-24** (`ac96f7b`, `f51bd54`, and the fix `c47bdf0`; the count is in the defect-rate table). **D5's driver 2 exists and boots**: `createGithubSourceDriver` keeps a mirror at driver 1's path, fetched with two refspecs so one rewrite of GitHub's `main` no longer freezes it, holds installation tokens per repository and purpose in memory and hands them to git only through its environment, creates repositories private or deletes them, never adopts one, and answers `503 SOURCE_UNREACHABLE` offline while a mirrored commit still builds — **Task 2's contract suite passes unchanged against the fake**. `MANIFEST_SOURCE_DRIVER=github` boots it; `source_repositories` (migration 0024) records every project's provider, and `repositoryOf` refuses another driver's project `409 SOURCE_PROVIDER_MISMATCH` — **measured: without it, a GitHub-mode control plane BUILT a driver-1 project from its bare repository**, because both drivers keep repositories at the same root. A real BuildKit build ran from the mirror of a repository in the fake's image, and again with the fake stopped, to the same digest — and through the edge on a booted driver-2 control plane. **One defect of the sitting's own, found by measurement and fixed in its own commit: concurrent reads of one project after a push failed five times in six** until `sync` ran one fetch at a time per mirror. **No task boundary moved**; nothing of Rich's was needed.

**SITTING 5 — Tasks 9 and 10, webhooks and enforced-private — RAN 2026-09-24/25** (`786cc80`, `3cbf937`; the count is in the defect-rate table). **A push to GitHub now reaches Manifest verified first, recorded once and reported once**: `POST /webhooks/github` checks the HMAC over the raw bytes before it reads anything, refuses an absent, a malformed and a wrong signature each by its own `401` code beside an accepted delivery, records the delivery id once and syncs off the request; driver 2's sync reads what moved from the shadow refs, so a rewrite is reported once and the next push is a push, and every advance goes to ONE required observer that publishes it; a push whose `main` moved is validated, never built. **And a repository found public is made private again, reported, and never built while public** — offline too. **Task 9's Step 1 case found a `500`**: a form-encoded delivery reached the handler as an object because the webhook plugin inherited the registry realm's form parser; it now reads exactly one content type. The fake's image had to be rebuilt to carry the webhook code — offline, from BuildKit's cache. No boundary moved; nothing of Rich's was needed.


**SITTING 6 — Tasks 11 and 12, push-time secret scanning, `main` protected and the repository link — RAN 2026-09-25** (`3a890ee`, `089ebdf`; the count is in the defect-rate table). **§20's push-time sentence is built on every path Manifest can see, from ONE list of rules**: the build gate's seven plus GitHub's stateless installation token — which the gate missed, and which this plan puts into circulation — and the fine-grained PAT, read four ways: the build gate; Manifest's own commits before they leave (`409 SOURCE_SECRET_DETECTED`); driver 1's `pre-receive`, rendered from the list and re-rendered at every boot by the new `SourceDriver.prepare()`; and driver 2's mirror, which scans every commit it learns of and reports each finding at least once (`repository.secret_detected`). **`main` is protected on both drivers** — by git on driver 1, by GitHub on driver 2 where GitHub will, and recorded honestly where it will not (a private repository on a free organisation: `mainProtected: false`, GitHub's words, `repository.protection_unavailable`) — and **`Project.repository` is required** in the contract and shown in the console. Executing it found that the plan's walk could not see a merge's own additions (`--cc` now), that its scan input could not keep its own at-least-once promise, and that its `prepare()` would have given every mirror on a laptop that switched drivers the scanning hook; both Step 4 checks ran by hand on this machine's six real repositories. **One cost is Rich's to weigh: the unit suite is ~55% slower** (240 s → 372 s), because every driver-1 push now runs the hook — kept, because the hook is the backstop for Manifest's own commits too. No task boundary moved.

**SITTING 7 — Tasks 13 and 14, P6b's inherited findings — RAN 2026-09-25** (`f771b66`, `eead192`; the count is in the
defect-rate table). **The approval summary is structured output** (Rich's decision of 2026-09-24): the model is handed
the diff's facts and fills a schema with one sentence per change and no place for a verdict, and an answer that breaks
it or uses decision words is withheld with its rule — 40 of 40 kept on `qwen3.5:4b` through the shipped function, 5 of 5
withheld with `response_format` removed. The code-review item names where its verdict was recorded (F13) and the feed
names the approver (F14); in the console a decision names its preview and disarms its buttons (F11), a rejection reason
survives the step-up (F12), and a self-serve release offers no approval link (F15) — **all clicked on driver 1**, Rich
typing the passwords. Executing it found two readers the plan did not name: the stale-preview comparison, which would have
refused every decision after a model-written preview, and the acceptance's closed vocabularies, which would have turned
`make demo-releases` red on an honest `withheld`. **Rich decided its one question the same day**: 5 of 40 model sentences reversed a removed CWL attribute into an added one — they stay shown under the deterministic line and labelled, and the fix (the attribute's added and removed halves as their own facts, measured) comes after the plan; he also approved §19's row (Spec action 4) and one fresh reviewer agent for the plan's final review (ORIENTATION §8, *Decided*). No task
boundary moved.

**SITTING 8 — Task 15, the acceptance, and the plan's final review — RAN 2026-09-25** (`cc27486`, `843fb3c`, `61c9d54`,
`501dc41`; the count is in the defect-rate table). **`make demo-github` drives D5's driver 2 end to end against the
GitHub fake, offline, through nothing but `@manifest/contract`** — a person's push reaching Manifest by a signed webhook,
validated and never built; a build from the mirror deployed to staging with the pushed page; the same commit built again
to the same digest with GitHub stopped while HEAD answers `503`; a repository made public and made private again; two
secret-shaped values found and never quoted; a force-push refused `GH006`; and the receiver's refusals each by its own
code beside GitHub's redelivery recorded once — **green three times on the final tree** (fresh, re-use, and from a `make
reset` machine), **all seven controls as predicted** (the plan's own (e) could not happen). **The plan's one fresh review
found two Important defects, both fixed red-first**: a path into a worktree's own `.git` could be written on both
drivers, and a push a read synced first was never validated; a third (the mirror scan's cap) is ruled for the authoring
API plan. **Running `make demo` and `make ci-acceptance` on driver 1 found `make demo` and `make demo-token` red since
P6a's step-up, five days unseen** — both fixed; `make ci-acceptance` then green in every step, `make demo-github`
reading `NOT RUN` on driver 1. **Then, at Rich's yes, the real conformance leg — seventeen of seventeen as golden, C9r
measured against github.com for the first time — and a person clicked both halves**: driver 1's six P6b rows on
`launch-app`, Rich typing the operator's password twice, and driver 2's project page, the fake's own *"This is not
GitHub."* page and its feed, no secret's text anywhere on it. The click found one more sibling of P6b's F14 — a PUID in
`iam_registration.recorded` — named for the next plan. **THE PLAN IS EXECUTED.** Its *What this plan does not build* is
the authoring API's input list, and the authoring brief's head carries what it hands over.

**ITS TWO QUESTIONS ARE DECIDED (Rich, 2026-09-24; ORIENTATION §8):** a GitHub-compatible FAKE in a container for the acceptance, plus an opt-in conformance check against a real GitHub App; **eight sittings**. And the console's sign-out (P6b's F10) is fixed in its own sitting first, not in this plan.

*The gate this section waits for now exists and is proved end to end (`make demo-releases`). The plan that writes this driver should inherit P6b's* What this plan does not build *— above all its sitting-7 findings, since a GitHub push is exactly the path that will put an unreviewed `manifest.yaml` change in front of the summary F9 found unreliable.*

**Fully specified, and until now owned by no plan.** D5 names it (*"driver 1 is local bare repos,
driver 2 is a UBC GitHub org"*), §5's module map lists `source/  git provider drivers (local,
github)`, and **§20's *Git driver* subsection specifies its security properties in detail**:
a **GitHub App** whose private key is held *"in the same custody class as the master key"*, with
**installation tokens that are short-lived and scoped per repository**; webhook payloads verified
by HMAC; **repositories private by default and enforced private**; push-time secret scanning on
both drivers; and a sandbox git credential that can push to exactly one branch of one repository
and never `main` (D14). Nothing about the mechanism is an open question — only its placement was.

**PLACED AFTER P6b (Rich, 2026-09-19), and the reason generalises.** There is **no technical
coupling in either direction** — measured: `isSensitiveDiff(before: ManifestSpec, after:
ManifestSpec)` works on parsed specs, and `releases/`, `launch/` and `spec/` do not import
`source/` at all. The ordering is a security argument instead. **GitHub widens who can change
`manifest.yaml`**: today that needs filesystem access to the bare repos on one laptop, and
afterwards it is everyone with write access in the org — the faculty member, their agent, a TA, a
leaked token — any of whom could change `auth.attributes`, `egress.allow`, `services`,
`data.classification` or `ai.models`, five of §7's seven sensitive fields. **P6b's sensitive-diff
re-escalation is the control that catches exactly that**, so shipping this first would open a
window in which the exposure is real and the gate is absent.

> **The rule this establishes, because it is the second instance and not the first:** *anything
> that widens who can change a spec goes after the gate that inspects spec changes.* The
> [authoring API brief](./2026-09-19-authoring-api-brief.md) reaches the same conclusion from the
> opposite direction — a spec WRITE path wants P6b first for the identical reason. Two unrelated
> features, one ordering constraint.

**THREE FINDINGS THAT MAKE THIS SMALLER THAN IT SOUNDS**, read from the code on 2026-09-19:

1. **The builder does not use the source driver.** `ContextInput` is
   `{ repoPath: string, commitSha, blueprintDir, workDir }` and `assembleContext` runs
   `git archive` against a bare repository on disk; nothing under `build/` imports `source/`. So
   **a GitHub driver that keeps a LOCAL MIRROR leaves the build path untouched** — offline builds
   keep working, C1 holds, and §13's *same source → same digest* determinism is undisturbed.
   GitHub becomes the durable, reviewable copy and the CI trigger rather than the build's source
   of truth. *Rejected alternative:* growing `SourceDriver` an "export tree at commit" method and
   downloading a tarball, which is a cleaner abstraction and puts the network on the build path.
2. **The interface exists but the build path is not behind it**, which is the seam to fix
   whichever option is taken. "We already have a driver interface" is true and slightly
   misleading.
3. **Use TWO App registrations, not one.** An App's private key mints tokens for **every**
   installation of that App, and generating a second key does not isolate anything. So a single
   "Manifest" App installed on both a developer's account and the UBC org means **a laptop key
   that can mint tokens for production repositories**. One registration per deployment —
   `Manifest (local dev)` owned by the developer with its key in `infra/secrets/`, and `Manifest`
   owned by UBC with its key in Vault/KMS — makes that impossible by construction rather than by
   policy, and matches what §20 already says about where the master key lives in each environment.

**Two more things settled on the way.** **A dedicated GitHub org for manifested apps** rather than
UBC's main one: 500 course repositories would drown it, the App needs `administration: write` to
create repositories and that is far safer scoped to a purpose-built org, slug collisions stay
contained, and archival policy for finished courses can differ. And **the GitHub driver must stay
OPTIONAL locally** — C1 requires the platform to run on one laptop offline after `make seed`, so
driver 1 remains the default and `make demo` must keep working with no GitHub at all. That also
disposes of webhooks: the local App registration has no webhook URL and builds stay **pull-based**
through the API exactly as they are today, which C1 requires anyway since there is no public URL
to deliver to.

**When it becomes load-bearing rather than merely useful:** §13 says *"Everything reaching UBC
staging or production is built by CI on the target architecture"*, because laptops are arm64 and
UBC is x86-64 — and CI needs a git host. So this and *Toolchain decisions*' GitHub Actions row are
effectively one milestone; that row calls CI *"the only legitimate source of promotable images"*
(this document's phrasing, not the spec's) and says it *"binds at Phase 5"*. **The local proof needs none of it**: the platform
already goes bare repo → build → release → deploy → URL, offline, end to end.

**The one argument for doing it EARLIER, recorded rather than hidden:** §13's `diff_snapshot`
would naturally carry a commit or PR link if GitHub already existed, and an approver would want
one. Building GitHub afterwards makes that one field added later — minor and retrofittable, and
not worth reordering for.

### The front-end enablement plan — WRITTEN 2026-09-27, OVERNIGHT, WITH RECOMMENDATIONS: [`2026-09-27-front-end-enablement.md`](./2026-09-27-front-end-enablement.md), 15 tasks in 12 sittings — **and a sixteenth, Task 12a (the capable model), as sitting 9a, added by Rich at sitting 8's close, and a seventeenth, Task 12b (its fallback), as sitting 9b, added at 9a** — SITTING 1 (THE MEASUREMENTS) RAN 2026-09-27, BEFORE RICH'S REVIEW; **REVIEWED AND APPROVED BY RICH THE SAME DAY — the plan as written, the twelve sittings, binary files, and all four spec actions (APPLIED)**; **SITTING 2 (Tasks 2–3, recent output), SITTING 3 (Task 4, binary files), SITTING 4 (Task 5, what the authoring API handed over, and every quadratic line reader), SITTING 5 (Tasks 6–7, a project's name and people by CWL login), SITTING 6 (Task 8, the `app` origin — and the faculty front-end's message recorded, with Spec actions 5 and 6 drafted), SITTING 7 (Tasks 9–10, agent sessions, with FE-23 and FE-1 — Spec actions 5 and 6 applied first) SITTING 8 (Task 11, archive and restore) and SITTING 9 (Task 12, delete) DONE THE SAME DAY, and SITTING 9a (Task 12a, the capable model) DONE 2026-09-28**; **a fourteenth, SITTING 9b (Task 12b, the capable model's fallback), ADDED by Rich at 9a — Spec action 8 applied at 9a's close — DONE 2026-09-28, SITTING 10 (Task 13, the console and the mock, with FE-24's code, FE-17, FE-18, FE-26 and FE-27) DONE 2026-09-28, and SITTING 11 (Task 14, the guides — with Spec action 9, from the front-end's FE-37) DONE 2026-09-28; and a fifteenth, SITTING 11a (Task 14a, the building agent's models — Spec action 10), ADDED by Rich at sitting 11's close — DONE 2026-09-28/29** — **and SITTING 12 (Task 15, the acceptance, and the plan's one whole-branch review) DONE 2026-09-29 — ✅ THE PLAN IS EXECUTED** — *which sitting is next is always the plan's sittings table and ORIENTATION §7e*. It REPLACES *A running app's recent output — Spec action 1's plan* (placed 2026-09-26), whose paragraph follows as the record

**Rich, 2026-09-27, after reading the review of whether a real faculty front-end can be built:** option (b) — agent model keys brought forward from Phase 3 and charged to the person (a spec change); the front-end's origin is `app` (`app.manifest.internal`); and **one plan for all of it** — Spec action 1's recent-output read and the list of an environment's instances, the `app` origin, agent sessions, a project's name, people by CWL login name or email, binary files (reversing *text files only in v1*), archive/restore/delete, and what the authoring API handed over (its sitting 10's F1, F4 and F7–F12). Going to bed, he asked for it to be written *"with your recommendations for any items that come up"* and reviewed in the morning. **So its thirty-one decisions are recommendations, and its FOUR spec actions are drafted with exact wording and options and NOT applied** (the section below lists them). Its order puts the spec-action-dependent sittings last (5–9), so sittings 1–4 can run before any of them is decided. Its acceptance is `make demo-frontend` (either driver). **Same position in the order as the plan it replaces**: after the authoring API, ahead of the vulnerability database in the console.

**SITTING 1 — Task 1, the measurements, alone and first — RAN 2026-09-27** (`e459f63`; [`spikes/frontend-baseline/`](../spikes/frontend-baseline/README.md); the count is in the defect-rate table), **at Rich's instruction before his review** — he asked, going to bed, for a second session to execute sitting 1 once the plan was written. **The split stands**: the one measurement that could re-cut it, `[M3]`, held — SimpleSAMLphp answers an AuthnRequest at the assertion-consumer URL it names when the row lists it (index 1), so Decision 17 stands and Spec action 2's option (b) is not needed. What the plan did not know: **Docker's `tail` counts 16 KiB `json-file` entries, not lines, each entry carries its own timestamp, and an unterminated line is withheld until the process exits** — Task 2's tail rule, per-frame stamp and Docker case are corrected; **an AuthnRequest naming an unlisted URL is not refused — the IdP posts to index 0** (fail-safe; Task 8's control asserts that); **`git diff` has no `--pathspec-from-file`** (exit 129; Task 5 passes literal arguments); **today's `buildCommit` turns an 18,403-byte PNG into a 33,360-byte blob** (Task 4 carries bytes); every LiteLLM mechanism Decisions 20–21 rest on held, each with its own code, and an empty model list reaches every model. Two probe defects would have read wrongly — one breaking Decision 18, one "confirming" Decision 12 with the time `git` takes to print its usage — and both were caught by checking the answer's shape.

**RICH'S REVIEW — 2026-09-27, after sitting 1:** *"I've read the plan, all seems good. 12 sittings is fine. I do mean binary files, not just text files only."* — and, the four spec actions explained to him one by one, *"I am happy to go with all of your recommendations."* So all thirty-one decisions stand as written, the split is the schedule, Task 4 is built, and **Spec actions 1–4 are APPLIED as option (a)** (`1d1afd7`; the section above). **He also took the design mockups out of the gates** — `docs/superpowers/design/**` in `eslint.config.js`'s `ignores` (`aad1a7e`) — so `pnpm lint` is green again. Nothing in the plan waits on him until sitting 12's clicked half. The plan's record: *Between sittings 1 and 2*.

**SITTING 2 — Tasks 2 and 3, recent output end to end — DONE 2026-09-27** (`f07cdd8`, `e33f3bb`, `2e6737c`, `d18dbfa`; the count is in the defect-rate table). `readRecentOutput` is THE reader of an app's output, the Incident's log tail included; `listInstances` and `getInstanceOutput` (`output:read`) serve it; the contract is `1.4.0`. **The sitting's one fresh whole-branch review found a Critical** — a key printed line by line was redacted line by line, so its body was readable through the new route while its Incident hid it — and three Importants (a secret across the runtime's cut, a removed instance answering `200` with no lines, a fragment rule that could empty the answer); all four fixed red-first, and the reviewer's own remedy for one was ruled against because it could cut a whole secret. `makeRedactor` now answers a `LineRedactor` (lines redacted joined).

**SITTING 3 — Task 4, binary files — DONE 2026-09-27** (`f8c7154`, `26f7101`, `bdb3afa`; the count is in the defect-rate
table). `createCommit` writes an image, a PDF or a font as `encoding: base64` — canonical, at most 2 MiB, never text, named as
one of the ten kinds and one of them by its first bytes — and `getFile?encoding=base64` reads any file up to 2 MiB; `Change`
carries BYTES, so the blob is git's own id for them on both drivers, and a real PNG and TTF were built, deployed and served
byte-exact through the edge. **A binary write's secret scan reads its printable runs, and is the only layer it meets** (measured:
driver 1's hook let a PDF carrying a key land when the pre-write scan was blinded). **The sitting's one fresh whole-branch review
found three Importants**: a crafted PDF-headed `manifest.yaml` and a PDF-headed `<script>` page each committed `201` — a media
type is a byte PREFIX — both closed by one rule (a binary write is NAMED as one of the ten kinds, which narrows Decision 9 on
the path only); and the scan's blind spots (text a PDF compresses, UTF-16) were unnamed. **Its fourth, `scanText` quadratic on
one long line (pre-existing: ~100 s of blocked event loop for a 1 MiB line), is handed to Task 5**, sitting 4.

**SITTING 4 — Task 5, what the authoring API handed over — DONE 2026-09-27** (`a968a97`, `c1aff90`, `2db40dc`; the count is in
the defect-rate table). **`[S3]` fixed, and its CLASS found in four more places**: the secret list's JWT and `ghs_` rules (a
crafted 1 MiB line: 100.3 s) now begin at the token's first dot and read back with a lookbehind — one regex source, so driver
1's hook inherits it — and **§14's redactor** (PEM 11 s, JWT ~100 s, URL ~280 s for 1 MiB; `trimCut`'s tail 10.9 s at 128 KiB —
reached by this plan's own output read, Incidents and every build log) and **the unauthenticated `GET /auth/logout`** (node-saml
inflates with no bound and parses twice before the signature — an 8 MiB bomb inside a 16 KiB query held the control plane 1.5 s)
read a line once or are bounded; every rewrite held to its old expression by an oracle. **The sitting's one fresh whole-branch
review found a Critical** — node-saml reads `SAMLRequest` whenever present, so a small response beside a bombed request bypassed
the bound — fixed red-first (`2db40dc`). The eight handed-over items: `express.urlencoded` in the knowledge pack, pinned by a
test (F1); the seed commit's wording (F4); a file and a directory at one path in one commit (F7); a commit message's text rules
(F8); `getCommit` at most 1000 changes with a published `truncated`, and numstat for the listed paths only (F9); no repository
path on the wire (F10); the docs loader's two refusals (F11); a real gitlink in the contract (F12). **Named, not fixed**: a
≥5.33 MiB run overflows V8's backtrack stack in the new lookbehind forms (a person's push only), and the review's eight other
minors — the alternates path's scrub handed to Task 12, the message refusal's wording to Task 13.

**SITTING 5 — Tasks 6 and 7, a project's name and people by CWL login name or email — DONE 2026-09-27** (`186fa34`,
`e832bd5`, `3bc386d`, `5ba2fa3`; the count is in the defect-rate table). **A project has a `name`** — the slug when none is
given, one visible line, renamed by `PATCH /v1/projects/{projectId}` (`updateProject`, the API's first `PATCH`) and published as
`project.renamed`; it reaches nothing §23 derives. **The control plane asks the IdP for `uid` and keeps it as
`users.cwl_login`**, and an owner adds a colleague by exactly one of PUID, CWL login name or email (`MEMBER_USER_AMBIGUOUS` for a
shared address; the lookup after `members:manage` and step-up); `member.added` and `member.removed` name the person as
`memberId`. **The sitting's most useful finding was the plan's own**: a unique login written on every sign-in locks out the new
holder of a login UBC reassigns — a `500`, measured — so a login now follows whoever signed in with it last, and an assertion
without `uid` leaves a stored one alone. **Its one fresh whole-branch review found two Importants** (a login miss whose hint
looped an agent where `uid` was never released; the only owner able to make themselves a collaborator — pre-existing) **and two
minors re-graded Important** (bidi marks and line separators in a name; no test holding CSRF on the first `PATCH`), all fixed
red-first. **`make verify` then found what no test could**: its audit probe could no longer seed a project, and read the no-op
as the audit log being editable — repaired. `docs/external-track.md`'s list of the control plane's own attributes, wrong since it
was written, now reads `ubcEduCwlPuid`, `mail`, `givenName`, `sn` and `uid`.

*The record of the placement it replaces:*


**Rich, 2026-09-26, at the opening of the authoring API plan's sitting 10, taking the recommendation:** Spec action 1 (§14, applied the same hour) gets its own small plan, placed **directly after the authoring API and AHEAD of the vulnerability database in the console** — `make refresh-vulndb` already meets the laptop's need, and an agent debugging a running app is blind today: an Incident's `log_tail` arrives only when an instance fails, and nothing on a `500`. The words it builds are §14's: a member, or a delegated token holding the capability for it, reads the last lines of an instance's output in sandbox and staging — bounded in lines and bytes, on request, never streamed, redacted at read by the rules that redact `Incident.log_tail`; production's is not readable. **Not yet written.** Its inputs: §14 as amended; the authoring API plan's *What this plan does not build*; the redaction `Incident.log_tail` already uses (`observability/`); `runtime/`'s driver, which reads a container's output for an Incident today.

**SITTING 6 — Task 8, the `app` origin — DONE 2026-09-27** (`f1e3908`, `8bb6b22`, `3c38199`; the count is in the defect-rate
table). **Manifest signs a person in on either of its two origins**, each request judged by the origin it ARRIVED on (its
`Host`, never its own `Origin`): CSRF, the sign-in, the step-up, the cookies and the sign-out; one SP entity lists an
assertion-consumer URL per origin and one SingleLogoutService; one SAML client per origin, so an assertion answering one
origin's request is refused on the other. **The plan's Decision 18 could not work as written** — a sign-out's request sits in
the asking origin's client's cache, and the IdP answers at the console's SLO — so the IdP-signed `RelayState` names the client
that checks the answer and the origin the browser returns to. The edge serves `app.manifest.internal` as it serves `console.`;
`make verify` **61**; and **a real sign-in on `app` in a browser, Rich typing**. **The faculty front-end's message** (Rich's
decisions of 2026-09-27, made in its own session) is recorded in the plan's *Decided by Rich*, ORIENTATION §8 and here (the
section below), and **Spec actions 5 and 6 were drafted** — approved by Rich as drafted and applied the same day (`25e7445`), in sitting 7's first message.
**SITTING 7 — Tasks 9 and 10, agent sessions, with FE-23 and FE-1 — DONE 2026-09-27** (`25e7445` Spec actions 5 and 6
applied, at Rich's yes in its first message; `b3d22f4`, `313075d`, `3cb6c82`, `52b4daf` and `498b427` (the review's Important: a token revoked while its session was starting); the count is in
the defect-rate table). **An agent working outside Manifest is given a model key charged to the person it works for** — a
LiteLLM user per person carrying their month, a key per session with a cap, a life never past the credential that asked (a
token's, or the signed-in session's) and D17's models for the project with production as a floor, named by an alias derived
from its row and answered ONCE; ended with its session, the token that started it (on a retry too) or, from sitting 8, its
project; its spend readable per session (FE-23) and per person, null with a reason — never 0 — when the gateway cannot say.
**And a person describing a new app is given an intake key the platform pays for** (FE-1): one model, a key of cents and
minutes, a few a person a Vancouver day under a per-person lock, inside the platform's month. The orphan script holds a
budget user while it holds a live key. **Found by the sitting's own Docker case**: a cap floored to four places read the plan's
own $0.00002 as $0 and refused it as a spent month.

**SITTING 8 — Task 11, archive and restore — DONE 2026-09-27** (`ce96baa`, `50bf47e`, `2ff30d0`, `8b690fc`; the count is in
the defect-rate table). **An owner switches an app off and gets it back** (§11's *Ending an app*, Spec action 3): archive —
person-only, with step-up — marks the project archived, revokes its tokens and expires its questions in ONE transaction, then
points every name at a `410` page saying the app was switched off by its owner (a new `Driver.switchOff`, under the name's own
route id, so the next deploy replaces it in place), retires every instance, stops each environment's services KEEPING their
data, removes sandbox's and staging's SP registrations, and ends its agent sessions last; a step that fails is `500
PROJECT_TEARDOWN_INCOMPLETE`, and the same request retried — or the next boot — finishes it. An archived project can be read and
restored and nothing else (`409 PROJECT_ARCHIVED`); a token of it authenticates nothing. **Decision 27's *"a token cannot reach
an archived project"* was false in three race windows** — a mint, an agent start and a deploy that authorized before the archive
and committed after — each closed as sitting 7's I1 was, and each held by a control. **The sitting's one fresh whole-branch review
found two Importants**, fixed red-first: the gateway's step stood first, so with LiteLLM down an "archived" app kept serving
students and a restore revived its tokens; and an instance whose deploy never recorded its handle kept its model key for ever.
The Docker tier measured every property where it lives: the name through the edge (`410`, never the wildcard), the key at the
gateway, the kept volume (the restored app's boot count read `2` on the same data), the IdP's rows.

**SITTING 9 — Task 12, delete — DONE 2026-09-27** (`bfae957`, `88df89a`, `83e6079`, `3349b6c`, `da8cfff`, `0837dda`; the count
is in the defect-rate table). **An owner deletes an app that never launched** (§11's *Ending an app*, Decision 31): `DELETE
/v1/projects/{projectId}`, person-only with step-up, refused before anything is touched for a launched project (`409
PROJECT_LAUNCHED_NOT_DELETABLE`) or one whose repository another source driver made; then the app is switched off exactly as an
archive does it, KEEPING everything, `launched_at` is read again, and only then are its data volumes, the Manifest IdP's
production row (a laptop rehearsal's), its names, its three LiteLLM users, its repository and its secrets destroyed.
`project.deleted` once; the row stays — the audit trail references it (`23503`, measured) — as a tombstone, `state =
'deleted'`, and **`projects_slug_key` is partial** (migration `0038`), so the slug is free and a new project of the same name was
deployed cleanly on a new, empty database in the Docker tier. A deleted project is `404` to everyone and absent from every read,
the lookups by slug and repository name included. **The sitting's one fresh whole-branch review found four Importants**, fixed
red-first: a production launch in flight when a delete began would have been recorded launched and then had its data destroyed
(the reason the switch-off now keeps everything and `launched_at` is read again after it); an interrupted delete's boot would have
recorded *"its data is kept"* after destroying it; a build queued before a delete put this machine's paths into the audit trail;
and every `422` at GitHub's token mint was read as the repository gone. **The close's `make verify` found the migration's last
consumer**: the audit probe's `ON CONFLICT (slug)` is `42P10` against a partial index. The contract moved (additive, `1.4.0`):
66 operations, 90 schemas, 126 codes, 46 event types.

**SITTING 9a — Task 12a, the capable model — DONE 2026-09-28** (`54ec514`, `e47eff3`, `7ad1cce`, `5df6322`; the count is in the
defect-rate table). **`default-chat-large` is registered by the control plane at every boot from `MANIFEST_CAPABLE_MODEL`** —
`openai/gpt-6-luna`, Rich's choice, at `internal` — through LiteLLM's admin API under an id it chooses (an unknown provider is a
`500` whose row LiteLLM saves anyway, measured), **pinned at the price LiteLLM itself reported** (`gpt-6-*` is priced only by the list
LiteLLM downloads at its own start online, so an offline restart would otherwise have served it at $0 — the review's I1), a repoint
created before the old one goes and a setting LiteLLM will not serve or cannot price refused with the working model KEPT (I2), and
only once the control plane serves (I3). The provider's key is LiteLLM's alone, and is now scrubbed from the control plane's
environment with `MANIFEST_APP_PASSWORD` (unscrubbed since P4a) and `MANIFEST_REHEARSAL_PASSWORD`. **Live on Rich's key** (about
$0.00004): an `internal` project's agent session listed it, one chat answered, `spentUsd` read. F12 closed: the faculty front-end
serves a marker on 7105 that `make doctor` asks. The contract did not move. **Rich then made the fallback the ON-PREMISE model**
(Pickerel at UBC, Ollama here), named by a catalogue entry — **Spec action 8, drafted from 9a's measurements of LiteLLM's
`/fallback`, was approved as drafted — option (a), `default-chat-onprem` — and applied at 9a's close; sitting 9b builds it.**

**SITTING 9b — Task 12b, the capable model's fallback — DONE 2026-09-28** (`28d76da`, `2ab13ca`; the count is in the defect-rate
table). **`default-chat-large` is answered by the on-premise model when its provider fails, the network off included**:
`MANIFEST_CAPABLE_MODEL_FALLBACK` names a CATALOGUE entry — `default-chat-onprem` by default, EMPTY none — which the control plane
sets straight after the capable model with LiteLLM's own `POST /fallback` (measured: DB-held, an in-place update, surviving a LiteLLM
restart and a repoint), **removes by `DELETE` whenever the capable model is absent** (measured: the entry is keyed by name and
outlives its primary, so it would re-attach to the next registration), and **refuses unless every deployment of the name is a
classified chat entry ranked at least the capable model's** — because the gateway falls back without consulting a key's list of
models (measured again). A call the fallback answers is charged to the same key at the fallback's price — proved in the Docker tier
through a key holding only `default-chat-large`, its primary at an address nothing listens on (no network, no money). **The
review's one Important was the tests' own**: run alone on this machine, the new Docker cases would have chatted on a name that can
hold the owner's real OpenAI model — they now clear the name, asserted, first. **Measured for the review**: a request's OWN
`fallbacks` cannot reach a model outside the key's list (`403`), and 1.98.0 refuses `mock_testing_fallbacks` itself; the router does
follow a fallback's own fallbacks (a hand-set chain — deferred, a master-key holder's). The contract did not move. **And the faculty
front-end's second message** — FE-26 to FE-32, relayed as Rich's decisions of 2026-09-28 — is placed below.

**SITTING 10 — Task 13, the console and the mock — DONE 2026-09-28** (`bb32fa6`, `46399c5`, `18f3214`, `c944a71`, `a97604e`, `59eb75f`,
`63437d5`, `c33d4df`; the count is in the defect-rate table). **Every operation has a caller in the console again — 66 of 66** —
instances and the sandbox's recent output, binary files previewed and uploaded, a name and a rename, members by CWL login name or email,
agent sessions with the key shown once and the month's budget, the intake key, and archive, restore and delete; **clicked against the
mock and on the platform**, Rich typing the sign-in and one step-up. **Rich confirmed FE-26 and FE-27 at the open**, and both are built:
the mock trusts only the session it issued, refuses a Bearer where an operation names the session alone, answers `404` for an id it does
not hold and each environment's own instances, times keys from now, scripts its refusal states as options, and starts from source.
**FE-24's code** — a staging instance's output is refused `403 INSTANCE_OUTPUT_STAGING`, decided by the kind; **FE-17** — a browser refused
at `/auth/*` sees a page; **FE-18** — the contract's `dist/` type-checks on its own; **sitting 6's M2** — the single-logout answer's
`RelayState` is the one the signature covers. **Clicking found a console `<p>` holding lists since P5c** (React's warning, no gate reads it)
and four wordings; **the review's two Importants** were a restore promised to keep what a half-finished delete had destroyed, and a mock
state the platform cannot produce — both fixed red first. `pnpm test:docker` 246 in 41, green first run. `[S6]` (5), M3 (a non-canonical
configured origin), is carried: the plan built it only if config was touched.

**SITTING 11 — Task 14, the guides — DONE 2026-09-28** (`8ef685d`, `08df532`, `e90de38`, `c90f571`, `d82b3a2`; the count is in the
defect-rate table). **`docs/api/frontend.md` — *Building a front-end*** — is served beside the other guides, and *For an AI agent*,
*Authoring*, *Authentication*, *Conventions*, *Getting started* and the index are brought up to the API, every code block a run
example (six new, twenty cases against the mock). **FE-2's rule is in the page's words** — a front-end's server may replay the
person's cookie to `getMe` and for nothing else — **and the one fresh review found the page's own examples breaking it**: the
person's actions (intake, switch-off, delete) were written as server code holding the cookie, now BROWSER code on the page's own
client, held by a gate (its Critical). Its Importants: a `confidential` project's agent key left live when the example could not
choose a model; `agent:session` and `output:read` named nowhere; the `SLUG_*` codes still calling the slug *"the name"* — all fixed
red first, with five of the sitting's own sentences corrected. **The plan predicted *Conventions* needed nothing new; four rules were
missing.** **Paused for Rich's bus ride; while paused the front-end's session fixed FE-37 at his word** (`c4e10cc` — a sandbox app
given its SP key, so draft apps can sign in), which owed both tiers and put §8 out of step: **Spec action 9, drafted and approved by
Rich as drafted, applied** (`d82b3a2`). Contract text only, still `1.4.0`.

**SITTING 11a — Task 14a, the building agent's models — DONE 2026-09-28/29** (`e0d9abf`, `ad4e94c`, `4f261e9`, `38c2ade`, `5b41ba8`,
`ab4e672`, `9c9c500`, `8c7eb5e`; the count is in the defect-rate table). **Rich's FE-35 and FE-36 decisions, as Spec action 10 wrote
them.** `qwen3.8:27b` MEASURED first — it answers non-thinking with the same pin and fits beside Docker, but **Ollama will not hold it
beside `qwen3.5:4b`** on this 36 GiB laptop (one evicts the other; ~12 s cold) — told to Rich, then made the laptop's on-premise model.
**`MANIFEST_AGENT_BUILDER_MODELS`** (`capable` by default): a confidential project's agent session lists `default-chat-large` beside
the on-premise models, for building the app and never for its own `ai.models`. **FE-36**: every valid manifest, every production
deploy and every boot end the sessions holding a model the project no longer allows (`models_withdrawn`, the key refused at the
gateway), and a session start re-reads the classification under the project. **The safeguard**: a token is refused a confidential
project's staging and production Incidents (`INCIDENT_LOG_CONFIDENTIAL`). **The one fresh review found the safeguard falling to a
manifest the agent's own token lowers** (now decided by every release that ran in the environment) **and a production deploy that
raised the floor ending nothing** — both fixed red first, with the guides' overclaim and three re-graded minors. Contract `1.4.0`, one
enum value and one code.

**SITTING 12 — Task 15, the acceptance — DONE 2026-09-29; THE PLAN IS EXECUTED** (`600ac3c`, `2090a00`, `d55b1f1`, `d160010`, `101fbf3`,
`16c3357`, `c5f1493`, `11f2526`; the count is in the defect-rate table). **`make demo-frontend`** — a front-end's server on `app` drives
the whole plan for a signed-in instructor, on either driver, the fixture `confidential` (Rich's) — green three times on EACH driver
(fresh, re-use, from a `make reset` machine, Rich allowing the resets), a step of `make ci-acceptance` and the offline acceptance's
step 15. **Seven negative controls seen red** — five of them RUN BY RICH from a script, because the auto-mode classifier refused them
even after his yes (security weakening, a DNS change), and one (a) red for the wrong reason first (the edge's public listener broken
after a `make up`, seen only by `make verify`). **Clicked by a person** on `app`, Rich typing the sign-in and a step-up (the first
expired in its 600 s). **The plan's one whole-branch review** (over all 98 commits) found what no sitting's review could: **`409
PROJECT_ARCHIVED` answered by 23 operations and declared by none of the 66**, and the launch rehearsal skipping FE-36's sweep (sitting
11a's ruling, reversed) — both fixed red first with a promoted swallowed cause, a stale retirer on a deleted project, and a test that
would have gone red on 2026-11-01. Contract `1.4.0` (declared lists only). **M4 — a removed member's tokens and sessions — DECIDED by Rich
after the close: removal revokes them** (ORIENTATION §8 *Decided*; a spec action first, in the next plan). **Next in his order: the faculty front-end's launch path (FE-6, FE-25) — WRITTEN 2026-09-29, below — with, added by Rich after the
close, the GitHub driver run against REAL GitHub (`Manifest-local-dev`) as one of its tasks, and a withdrawn session's key TRIMMED in
place rather than the session ended (measured first; a spec action for §7's sentence)** (ORIENTATION §8 *Decided*).

### The launch path — WRITTEN 2026-09-29: [`2026-09-29-launch-path.md`](./2026-09-29-launch-path.md), 15 tasks in 12 sittings (proposed; and Task 8a in a sitting 5a, FE-39, relayed after the close and confirmed by Rich) — SITTING 1 (TASK 1, THE MEASUREMENTS AND THE FIRST RUN ON REAL GITHUB) DONE THE SAME DAY, BEFORE RICH'S REVIEW — APPROVED BY RICH AS WRITTEN, THIRTEEN SITTINGS — SITTING 2 (TASKS 2–3: WHAT REAL GITHUB FOUND, AND F26) DONE 2026-09-29 — SITTING 3 (TASKS 4–5: FE-38'S `createdAt`, CONTRACT `1.5.0`, AND FE-33'S STREAM REGISTRY) DONE 2026-09-29 — SITTING 4 (TASKS 6a AND 6: FE-41 — REAL GITHUB REFUSES A REPOSITORY IT MADE SECONDS AGO, NOT THE STARTER — AND FE-34'S FALLBACK GUARD; SPEC ACTION 6 APPLIED) DONE 2026-09-29/30 — SITTING 4a (TASK 6b: FE-42 — THE OWNER AND A COLLABORATOR MAY RUN D21'S REHEARSAL, `launch:rehearse`, PERSON-ONLY; SPEC ACTION 8 DRAFTED, ITS PREMISE RE-ASKED — THE REHEARSAL LEAVES AN UNAPPROVED CANDIDATE ON PRODUCTION'S PUBLIC LISTENER) DONE 2026-09-30 — **SPEC ACTION 8 DECIDED BY RICH 2026-09-30: (b) AND (c) TOGETHER — TASK 6c IN A NEW SITTING 5b, AFTER 5 AND BEFORE 5a; 19 TASKS IN 15 SITTINGS** — SITTING 5 (TASKS 7 AND 8: A SESSION NARROWED IN PLACE; REMOVING A MEMBER REVOKES THEIR TOKENS, CLOSES THEIR STREAMS AND ENDS THEIR SESSIONS; SPEC ACTIONS 8, 1 AND 2 APPLIED) DONE 2026-09-30 — **SITTING 5 (TASKS 7 AND 8) DONE 2026-09-30 — AND, AFTER ITS CLOSE, RICH'S DECISIONS (`manifest-00`): SPEC ACTIONS 3–5 AND A NEW 9 APPLIED; TASK 9 GAINS UBC'S ORDER (`[S9]`); TASK 11 KEPT; SITTINGS 10 AND 11 MERGED — 19 TASKS IN 14 SITTINGS** — **SITTING 5b (TASK 6c: A REHEARSAL NEEDS A STEP-UP AND TAKES ITS PRODUCTION INSTANCE DOWN BEFORE IT RECORDS; FE-43'S `409 REHEARSAL_RUNNING`; A DEPLOY THAT THROWS AND A STOPPED CONTROL PLANE LEAVE NOTHING SERVING EITHER) DONE 2026-09-30 — THE FRONT-END'S 7100 WINDOW DONE** — **SITTING 5a (TASK 8a, FE-39: ONLY FACULTY BUILD — `eduPersonAffiliation` READ AT EVERY SIGN-IN, `Me.mayBuild`, `403 BUILDING_NOT_OPEN`, `409 MEMBER_MAY_NOT_BUILD`, `MANIFEST_ADMIN_PUIDS` AUTHORITATIVE WHEN SET) DONE 2026-09-30 — MAILPIT (`manifest-60`) DONE** — **SITTING 6 (TASK 9: THE THREE CLOCKS' RECORDS — A REGISTRATION PER ENVIRONMENT, AN OWNER'S *"I'VE SENT IT"* (`launch:submit`, PERSON-ONLY) GATED IN UBC'S ORDER — THE ASSESSMENT FIRST FOR EITHER REGISTRATION, STAGING BEFORE PRODUCTION — ONE LOCKED TRANSACTION; THE BUILD READS ONLY PRODUCTION'S REGISTERED ROW; `LaunchReadinessItem.since`) DONE 2026-09-30/10-01** — **SITTING 7 (TASK 10: D19'S REGISTRATION PACKAGE — `draftIamRegistration`, `launch:draft` MINTABLE; THE ENVIRONMENT'S CERTIFICATE'S PUBLIC HALF, ONE MINT PER ENVIRONMENT UNDER A LOCK; EVERY ATTRIBUTE JUSTIFIED BY THE LINES THAT READ IT; THE METADATA IN UBC'S STRUCTURE; WHAT IS SENT IS THE DRAFT READ, CARRYING THE PIA NUMBER — `LAUNCH_DRAFT_STALE`, `LAUNCH_DRAFT_CHANGED`) DONE 2026-10-01** — **SITTING 8 (TASK 11: D19'S PRIVACY-ASSESSMENT DRAFT — `draftPrivacyAssessment`, `launch:draft` MINTABLE; §9'S SIX ROWS AS FACTS WITH THEIR SOURCE AND THE GAPS THE OWNER FILLS, A TEXT TO PASTE; DRAWN FROM THE LAUNCH CANDIDATE'S MANIFEST; SAYING ONLY WHAT THE PLATFORM DOES — A DEFAULT NAMED AS ONE, NO BACKUP OR SCHEDULED DELETION CLAIMED, MANIFEST'S OWN INCIDENT LOGS; THE CHECKLIST SAYS WHEN THE DRAFT IS NOT WHAT LAUNCHES) DONE 2026-10-01 — RICH ANSWERED `change_requested` AT ITS CLOSE: (a), RECORD THE ORIGIN (SPEC ACTION 10)** — **SITTING 9 (TASK 12: FE-25 AND §26'S QUEUE — `requestApproval`, `approval:request` MINTABLE, ONE REQUEST PER RELEASE, `RELEASE_REJECTED` NEW, THE NOTE THE ADMINISTRATORS' ALONE; `listQueue` — EVERYTHING WAITING ON AN ADMINISTRATOR, OLDEST FIRST, ACTIVE PROJECTS ONLY; `change_requested_from` BUILT, A CHECK BOTH WAYS; THE CHECKLIST'S `admin-approval` DATED FROM THE REQUEST; THE FLEET'S NAME AND STATE) DONE 2026-10-01** — **SITTING 10 (TASKS 13 AND 14, MERGED: THE CONSOLE'S OWNER HALF OF THE LAUNCH RECORDS, *ASK AN ADMINISTRATOR TO SIGN THIS OFF*, AN ADMINISTRATORS' QUEUE SCREEN, THE FLEET'S NAME AND STATE; THE MOCK PLAYING UBC'S ORDER BY STAGE AND FE-40'S FOUR SWITCHES; *LAUNCHING* REWRITTEN; AND RICH'S PUBLISHED-TEXT PASS — NO PUBLISHED TEXT CITES A SECTION, DECISION, CONSTRAINT OR PHASE, HELD BY A WIDENED GATE) DONE 2026-10-01 — **SITTING 12 (TASK 15: THE ACCEPTANCE — `make demo-launch` ON BOTH DRIVERS, ITS CONTROLS, THE REAL LEG, RICH'S CLICKED LAUNCH; THE PLAN'S ONE WHOLE-BRANCH REVIEW AND ITS FIX WAVE — THE ADVISORY LOCKS ON POOLS OF THEIR OWN, A LAPSE ENDS A REGISTRATION) DONE 2026-10-02 — ✅ THE PLAN IS EXECUTED**

*Which sitting is next is always the plan's sittings table and ORIENTATION §7e; the findings count is in the defect-rate table.*

**Approved by Rich as written, thirteen sittings (2026-09-29, sitting 2's first message)** — and, the same message: FE-28 to FE-32 are
not in this plan; **FE-30 and FE-28 get a sitting of their own after it**. **FE-40** (the mock cannot play a launch) was relayed as his
during sitting 2's close and CONFIRMED by him at sitting 3's open (*"Confirm"*) — Task 13 carries it. **FE-41** (a project created with a starter fails on real GitHub) and **FE-42** (the owner may run the rehearsal) were
relayed as his after sitting 3's close and CONFIRMED by him to that session: FE-41 is Task 6a in sitting 4, FE-42 Task 6b in a new
sitting 4a — **18 tasks in 14 sittings** — and, after 4a's close, Spec action 8's (b) and (c) as Task 6c in a new sitting 5b — **19 tasks
in 15 sittings**. **Sitting 4 found FE-41's premise false** (the cause is GitHub's first seconds after a create, with or without a
starter — its record and `spikes/launch-baseline/`'s *Sitting 4* section). **For 4a, relayed by `manifest-73` as Rich's answer (a): a
delegated token may NOT run the rehearsal** — persons only; a D24 clause to be drafted as a spec action.

**Written from ORIENTATION §7e at Rich's word** (*"write the plan, then run its Task 1 (including the real-GitHub run) in the same
session"*), carrying FE-6 and FE-25 — which absorbs **P8, launch package generation** (the Phase 2 table) — and his additions of
2026-09-29:
- the GitHub driver on REAL GitHub (Tasks 1–2);
- a withdrawn session's key trimmed in place (Task 7);
- a removed member's tokens revoked and sessions ended (Task 8);
- FE-33, FE-34 and FE-38 (Tasks 5, 6 and 4);
- F26's test fix (Task 3).

**The design**:
- The staging registration is a second kind of `IamRegistration`, keyed by environment.
- An owner drafts (`launch:draft`, mintable) and says *"I've sent it"* (`launch:submit`, person-only), and a record reads *waiting
  since* through `LaunchReadinessItem.since`, a new FIELD (never a new state).
- D19's package is SAML metadata in the structure UBC's `saml-metadata-generator` produces — the structure reused, never the code —
  with the environment's own RSA-4096 certificate, and every attribute justified by the lines of the app's code that read it. No
  model is asked.
- The privacy-assessment draft is §9's six rows, with its gaps named.
- An owner's sign-off request is its own row, feeding `listQueue`, §26's queue, derived and oldest first.
- A draft never gates a build.

**Eight spec actions drafted — the seventh APPLIED at Rich's word (Rich, 2026-09-29: *"apply 7"*), 6 DECIDED (option (a), after sitting 3's close) and APPLIED by sitting 4 (`0ebe514`), the eighth drafted by sitting 4a (2026-09-30), its premise RE-ASKED and DECIDED and APPLIED the same day — (b) and (c) together, *"apply 8"* — 1 and 2 APPLIED at sitting 5's open (2026-09-30), 3–5 not** (the seventh, FE-39's, added after sitting 1's close with Task 8a in a sitting 5a — relayed, then CONFIRMED by Rich the same evening: administrators by PUID, a person who stops being faculty keeps their projects and starts nothing new, exactly `faculty`): §7's trim; §10/§6/§20's member rule; §9/§6/§13/§19/D24's staging kind and owner
submission; §9's package wording; §6/§13/§26's `ApprovalRequest`; and §7's *"fails"*.

**Sitting 1 — Task 1 — ran 2026-09-29, in the same session** ([`spikes/launch-baseline/`](../spikes/launch-baseline/README.md)):
- **The control plane ran on the real `Manifest (local dev)` App for the first time.** `lp-real-a`, created through the platform, is
  a real private repository holding a commit made through the API; it was built from its mirror and served in the sandbox. A
  scratch project was deleted, and its repository is gone from GitHub.
- `/key/update` narrows a live key by its alias, refused at once.
- FE-33 reproduced.
- Every provider error falls back on LiteLLM 1.98.0 — and **a `422` answers `200` with a `null` body**; a trace-id guard in a LiteLLM
  callback is buildable (**Task 6 is Branch G**).
- An administrator's draft registration fails a SANDBOX build, measured with its positive control.

**No task boundary moved. Rich's review is next**: the plan, its thirteen sittings and its seven spec actions.

**Out of plan, between sittings 5a and 6 — ✅ MAILPIT, §21's TENTH CONTAINER, LANDED 2026-09-30 (`8155bcf`)**, at Rich's word (*"(a)
Mailpit in the platform now"*; the spec's row `50425de`; his words in [`../2026-09-30-decisions.md`](../2026-09-30-decisions.md), 6, 12c
and 17): the laptop's mail sink on `127.0.0.1:7111`/`7112`, always on, nothing leaving the laptop (no relay, no reverse-DNS query, no
version check, `/tmp` a tmpfs, a Host allowlist — each measured), by the planning session `manifest-60`. `make doctor` +1, `make
verify` +2 (`scripts/ci-acceptance.sh`); all three new checks watched red with the cause named, then restored. No plan task moved.

### The faculty front-end's message — RICH'S DECISIONS OF 2026-09-27, AND WHAT FOLLOWS THE FRONT-END ENABLEMENT PLAN

The faculty front-end is its own project, `~/Developer/manifest-app` (§5), begun 2026-09-27; it designed the faculty
experience with Rich and listed every gap as `FE-1`…`FE-25` (`manifest-app/docs/api-findings.md`). **Rich decided, in that
session, and the front-end enablement plan's sitting 6 recorded**: FE-2, FE-1, FE-23, FE-24, FE-17, FE-18 and FE-5's
sentence go INTO the current plan (its *Decided by Rich*, and `[S6]` blocks at Tasks 9, 10, 11, 13 and 14); FE-1 and FE-24
need **Spec actions 5 and 6** (above); and the rest is placed here.

- **✅ FE-29, FE-31 AND FE-32 CONFIRMED BY RICH 2026-09-30, AND ALL OF FE-28 TO FE-32 PLACED** (*"Confirm all three"*; *"(a) Faculty-ready → FE-32 → vuln DB"*): FE-28 (widened to the login and step-up cookies), FE-29, FE-30 and FE-31 in [`2026-09-30-faculty-ready.md`](./2026-09-30-faculty-ready.md); FE-32 in the plan after it. *As recorded before:* **THE FRONT-END'S SECOND MESSAGE — FE-26 TO FE-32, RELAYED 2026-09-28** (from its session, *"for your plan, not for 9b"*; recorded
  in `manifest-app/docs/api-findings.md`, *Carried 2026-09-28, at Rich's word*, as **"Decided by Rich (2026-09-28), each its option
  (a)"** — relayed, so the next PLANNING session confirms it with him; **FE-26 AND FE-27 CONFIRMED BY RICH AT SITTING 10's OPEN AND
  BUILT THERE**, `18f3214`): **before faculty use it for real**, FE-28 (the session cookie
  becomes `__Host-manifest_session`, so no app on a sibling `<slug>.manifest.internal` can plant one — the front-end has done its
  half: it refuses two `manifest_session` cookies), FE-31 (`listBlueprints` offers only blueprints meant for people; the fixtures,
  `fixture-node@1` with `auth_providers: [none]`, only to tests, by a setting — a faculty project was once made from one), and FE-30
  (a request id on every answer, as a header and as `error.requestId`, and a log line for every refusal — id, time, operation, code —
  not only a 5xx); **when the error envelope is next touched** (additive), FE-29 (a refusal's facts as fields: `error.limit { scope,
  period, resetsAt, amountUsd? }` on `INTAKE_DAILY_LIMIT_REACHED`, `INTAKE_BUDGET_EXHAUSTED` and `AGENT_BUDGET_EXHAUSTED`, and
  `error.session { id, name }` on the two `*_ALREADY_STARTED` — Rich's case: British Columbia has legislated an end to the clock
  change while Node's tz data still falls back on 1 November, so a `resetsAt` from the platform leaves one clock to get right);
  **before a change after launch meets it**, FE-32 (an agent cannot add a dependency — the build runs `npm ci` and nothing an agent
  can call regenerates `package-lock.json`; recommended, an operation that takes a `package.json` and answers the lock resolved
  through the mirror); and **the mock's** FE-27 (answers per what is asked, `404` for an unknown id, times from now) and FE-26 (refuses
  a session it did not issue, and a credential an operation does not list) — which ORIENTATION §7e asks Rich to confirm for the
  current plan's Task 13. On FE-20, Rich's word relayed: a sign-in limited to a class is coming, through the Academic API or Canvas,
  both runnable locally as fakes.
- **THE ORDER SINCE 2026-09-30 (Rich), AS RE-CUT 2026-10-03 at 15:28 (*"FE-46/47/5 → A1 → B → FE-32 → Phase 3 → A2 is good"*, and the UBC AI Gateway *"Right after faculty-ready"*) AND AT 21:48 (the U1 plan *"Right after the gateway plan"*): THE LAUNCH PATH → *FACULTY-READY* → *THE UBC AI GATEWAY AS MANIFEST'S UPSTREAM PROVIDER* (✅ EXECUTED 2026-10-04, [`2026-10-03-ubc-ai-gateway.md`](./2026-10-03-ubc-ai-gateway.md)) → MANIFEST'S DATA CLASSES AS UBC'S U1 LEVELS (decided 2026-10-03 21:48 and 22:21, written and APPROVED 23:22, [`2026-10-03-u1-classification.md`](./2026-10-03-u1-classification.md); ✅ EXECUTED 2026-10-04, 8 tasks in 3 sittings, contract `1.7.0` since its Task 1) → THE MANIFEST TEAM'S STEP (FE-46, FE-47, FE-5, FE-53; placed 2026-10-02, written and approved 2026-10-03, [`2026-10-03-fe46-fe47-fe5.md`](./2026-10-03-fe46-fe47-fe5.md); ✅ EXECUTED 2026-10-08/09, contract `1.8.0`) → A1, PRODUCTION INSTANCES BY AUDIENCE (§24; *"Build §24's capacity first"*, then *"A1 → B → A2"*; [`2026-10-03-production-instances.md`](./2026-10-03-production-instances.md)) → THE GENTLER TEST TIERS (Rich's 1–4, 2026-10-14 ~08:12, `abdd01e`: *"as the next thing to do so we can stop this"*; [`2026-10-14-gentler-test-tiers.md`](./2026-10-14-gentler-test-tiers.md), 7 tasks in 3 sittings; his Docker Desktop step in sitting 3; ✅ EXECUTED 2026-10-15, Docker Desktop at 6 CPUs) → B, THE LOAD REHEARSAL (§24, FE-44; *"Build the load rehearsal first"*; [`2026-10-03-load-rehearsal.md`](./2026-10-03-load-rehearsal.md)) → FE-32, WITH §12'S ALLOWLIST (written 2026-10-03, [`2026-10-03-fe32-dependencies.md`](./2026-10-03-fe32-dependencies.md); the allowlist *"Yes, in this plan"*) → BYOA ON THE LAPTOP (the MCP server at `/mcp` beside `/v1`, FE-19's toolkits, token controls — a rate at mint, per-token daily quotas, an owner or administrator revoking any token (FE-11 (b)); SPLIT OUT OF PHASE 3 by Rich 2026-10-13, `0b17f87`, answer 2; [`2026-10-13-byoa-on-the-laptop.md`](./2026-10-13-byoa-on-the-laptop.md), APPROVED 2026-10-13 (`2b3dd6d`), inline, one session per sitting, 10 tasks in 9 sittings, contract ~1.12.0) → PHASE 3, SANDBOXES (§17: agent `exec` with a real harness — S5's *"yes, on the capable model"* — per-session keys inside the sandbox, preview routes, the console's chat pane; unwritten) → A2, HIBERNATION AND WAKE-ON-REQUEST (§11, §24; *"Build hibernation in Plan A"*; [`2026-10-03-hibernation.md`](./2026-10-03-hibernation.md)) → THE VULNERABILITY DATABASE IN THE CONSOLE → FE-45 (an app that has been live, put away; placed 2026-10-03) → the FE-19…FE-3 plans below.** *As recorded before:* **AFTER THE FRONT-END ENABLEMENT PLAN, IN RICH'S ORDER: THE LAUNCH PATH FIRST — WRITTEN 2026-09-29 as [`2026-09-29-launch-path.md`](./2026-09-29-launch-path.md) (its section above), carrying FE-33, FE-34 and FE-38 at Rich's word.** **FE-6** — the three clocks (the staging
  registration, the production registration, the privacy assessment): D19's generated drafts, an owner's *"I've sent it"*, a
  state that can say *waiting since*, and the staging registration as a tracked object like `IamRegistration`; **FE-25** — an
  owner's *"please sign this off"* for a release, feeding §26's queue (today no administrator is told and nothing records it).
  **Then**: toolkits' know-how served like knowledge packs (FE-19 — PLACED in BYOA on the laptop, `2b3dd6d`); Canvas and the academic API, `integrations` being reserved
  (FE-20); Qdrant in a blueprint for RAG apps (FE-21); the rule for course material given to an agent session (FE-22); events
  after a cursor (FE-7; the replay is 50); the sandbox's pretend people as a read (FE-3, with FE-24). FE-8 to FE-16 are smaller.
  **Unwritten plans, each** — sized when written. **✅ DECIDED 2026-09-27 (Rich, the front-end enablement plan's sitting 7,
  first message: *"Launch path first"*)**: the launch path comes BEFORE *The vulnerability database in the console*, which moves
  one place later; `make refresh-vulndb` covers it by hand meanwhile (ORIENTATION §8 *Decided*).
- **FE-4 — nothing notices a live app that has died — STAYS IN PHASE 4, as specified** (Rich). Health is read only inside a
  deploy, an Incident only on a failed deploy, and `RestartPolicy: 'no'`; a crashed live app reads `healthy` while students get
  the edge's `502`. **Meanwhile the front-end's server requests every launched app's production address once a minute through
  the edge** (the public listener) and emails its owners, offering a fresh `deploy` of the same release with step-up.
- **THE CAPABLE MODEL — Rich decided one is added; which provider is UBC's** (ORIENTATION §8 *Open* has the options: A,
  open weights on UBC GPUs, `confidential`; B, a Canadian-region commercial API, `internal`; C, no residency, `public`,
  rejected; D, a larger local model, opt-in, for development). **Placed in three pieces**: the question to UBC is a new
  external-track item when Rich starts the track; **a larger local model and an authoring eval** is a tracked tooling item
  (the table above), one or two sittings AFTER this plan (it drives agent keys, which sitting 7 builds); and the provider's
  entry, credential and two small spec edits (§7's catalogue listing, a §19 row) are one sitting once UBC answers. This plan
  owes one check only (sitting 7): nothing hard-codes a chat name.
- **Keeping in step**: every sitting's close-out lists what it changed in the contract, which Rich relays; `packages/contract`
  stays buildable at every commit, because the front-end links this working tree.

### *Faculty-ready* — "before faculty use it for real" — ✅ EXECUTED 2026-10-03 (approved 2026-09-30; ALL EIGHT SITTINGS DONE, 2026-10-02 and 2026-10-03 — 6 pulled ahead of 5 by Rich; SITTING 7, THE ACCEPTANCE, CLICKED BY RICH): [`2026-09-30-faculty-ready.md`](./2026-09-30-faculty-ready.md), 18 tasks in 8 sittings, after the launch path

*Which sitting is next: its sittings table, and ORIENTATION §7e.* **Sitting 1 (Task 1, the measurements) is DONE, 2026-10-02** (`3c80587`, inline
at Rich's word; five findings, each written into the head of the task it changes; no split moved). Its *Sitting 1* is the record. **Sitting 2
(Tasks 2, 3, 4, 12 and 14 — FE-31, FE-30, FE-29, FE-51/FE-50, F7) is DONE, 2026-10-03** (`manifest-71`, after the front-end's F6b sitting 6 held
7100; `3d73adf`…`e355d10`, the review's fixes `70c3964`): **contract `1.6.0`**, a required `requestId`, a limit's facts as fields; all four spec
actions APPLIED at its open. Its *Sitting 2* is the record. **Sitting 3 (Task 5 — FE-28) is DONE, 2026-10-03** (unattended, a background
agent of the night-shift coordinator `manifest-3d`; `7b85326`, the review's fix `d4291dd`): **`__Host-` session, login and step-up cookies on
https** (`Path=/`, every clear Secure), the plain names on loopback http, `sessionCookieFor` in `@manifest/contract`, still `1.6.0`. **Its
Step 6 (the demos through the edge) was REFUSED by the classifier** — a restart of 7100 — and is a script for Rich
(`.superpowers/sdd/2026-09-30-faculty-ready/s3-edge-proof.sh`). Its *Sitting 3* is the record. **Sitting 4 (Tasks 6, 8 and 13 — F8, `Init: true`,
FE-52 and FE-49) is DONE, 2026-10-03** (unattended, a background agent of `manifest-3d`; `5effd5e`, `2dd6fdd`, `0d5a743`, the review's fix
`d8ce094`): **a provider's `422` answers `422`, streamed too** (`manifest-litellm` restarted on the guard's two new hooks — allowed); **app
containers run an init**; **a token's questions end when it does** — revoke, removal or archive, one `pending_action.expired` each, a question
capped at its token's life, an ask racing the end refused `401` — and **`Token.mintedBy`**; migration `0049`; still `1.6.0`. **Its driver-1 demos
(`demo-redeploy`, `demo-token`'s new step, `demo-frontend`) are a script for Rich** (`s4-edge-proof.sh`). Its *Sitting 4* is the record. **By
Rich's night order, sitting 6 (Task 10) ran BEFORE sitting 5** — no task moved. **Sitting 6 (Task 10 — §26's administrator reason) is DONE,
2026-10-03** (unattended, a background agent of `manifest-3d`; `beb4827`, `1312504`, the review's fixes `8481440`, the whole suite's `efcaaeb`): **a platform administrator
who is not a member, using an owner's capability, sends `Manifest-Admin-Reason` or is refused `400 ADMIN_REASON_REQUIRED`** (in
`assertCapability`; the 24 operations `[M5]` measured declare it); `audit.events` gains `actor_user_id`, `actor_token_id`, `acted_as_admin` and
`reason` (migrations `0050`, `0051`); **`EventFrame.actor` on every frame**; deploy, build and validate name who acted; the console's reason
field; still `1.6.0`. **Its through-the-edge half is a script for Rich** (`s6-edge-proof.sh`), and **its review's I2 — an administrator who is a
collaborator — is his question** (ORIENTATION §8), drafted as **the plan's Spec action 5, PROPOSED and HELD FOR RICH** (`manifest-3d`
judged it not minor: it changes §26's WHO). Its *Sitting 6* is the record. **Sitting 5 (Tasks 7, 9, 15, 16 and 16b) is DONE, 2026-10-03**
(`manifest-b9`, inline, coordinated by `manifest-94`; `56c614a`, `9b216d3`, `7d789b3`, `af99b80`, `16ac01c`): **faculty apps build FROM
`node:24-alpine`** (`make seed` with the network on, pre-authorised; 0 Critical where 22 carries 5 — which closed §8's apk mirror); **the IdP's
session store is `ssp_store`'s own schema**, never the superuser (`EXPECT_VERIFY` 66; everyone signed in again); **an administrator who is a
collaborator gives a reason beyond their role**; **a question's end — and, by Rich's word at ~13:34 (Task 16b), `member.removed` — is recorded in
the transaction that ends it**, and a removal locks its project row first (a deadlock with a racing role change, measured). Still `1.6.0`.
Its driver-1 demos Rich ran as `s5-edge-proof.sh` the same afternoon, green. Its *Sitting 5* is the record. **Sitting 5b (Task 17, added
~14:24 by Rich) is DONE, 2026-10-03** (`1dcb905`, a fresh session, `manifest-9d`): `node-ts-mongo@1` and `fixtures/saml-sp` pin
`passport-ubcshib` 0.1.7-rc.1 (published by Rich at 14:30 under `next`) — off the deprecated `passport-saml`, `npm audit` 5 (2 critical) → 2
moderate — and **an app tells the IdP it signed the person out** (the new library answered `UnknownPrincipal` by default; fixed in the
blueprint and asserted by the Docker tier; upstream as `0.1.7-rc.2`, Rich, 15:20). Rich ran `s5b-edge-proof.sh`, green. Its *Sitting 5b* is the
record; its Spec action 6 Rich applied himself (`984b09b`). **Sitting 7 (Task 11, the acceptance) is DONE, 2026-10-03** (`manifest-80`): `make demo-faculty-ready` — Task 11's seven phases and, at Rich's word (17:21), Tasks 15, 16b and 17's — green three times on EACH driver (fresh, re-use, from `make reset`, which Rich let it run once), its eight negative controls red exactly where predicted, headless Chrome 20 of 20 first, and **Rich's click, ~18:19: *"all done, all looked good"***; the plan's one whole-branch review found one Important — Task 15 had left the published contract stating Task 10's rule — fixed in `6b5d471`. Its *Sitting 7* is the record. **THE PLAN IS EXECUTED.** **Written by the planning session `manifest-00` in parallel
with the launch path's sitting 5, at Rich's word** (*"Now, in parallel"*), from two read-only code surveys; **approved** (*"plan looks good"*);
**the execution method is his, at its sitting 1's open** (*"Probably not subagent driven though"*). Its scope, each his decision of 2026-09-30
([`../2026-09-30-decisions.md`](../2026-09-30-decisions.md)): FE-28 widened (`__Host-` session, login and step-up cookies by origin scheme),
FE-30 with FE-29 (contract `1.6.0`, once), FE-31 (`listed: false`), F8's `422` hook (streamed too, or stop and ask), `node:24-alpine`,
`Init: true`, the IdP store's own role, and §26's administrator reason (alone and last). **Added 2026-10-02 at Rich's word** (*"add them
to the faculty-ready plan"*): FE-51, the pending-action hint names the request rather than its key (Task 12, sitting 2), and FE-52, a
token's questions expire when it ends (revoked by its minter, its minter removed, its project archived, or run out), with a
`pending_action.expired` event when a person ended it (Task 13, sitting 4); both measured on 7100 by the front-end's F6b sitting 1, no spec action. **And at its sitting 1's open** (Rich, *"All into faculty-ready"*):
FE-50 with Task 12 (who answers), FE-49 with Task 13 (`Token.mintedBy`), and F7 as Task 14 (driver 1 refuses a create over an existing
repository). **FE-46, FE-47 and FE-5 go AFTER it** (*"After faculty-ready"*), before FE-32. **Execution: inline.** **Four spec actions drafted** (§26/§6, §25, §20,
§12), **ALL FOUR APPLIED 2026-10-03** at sitting 2's open (Rich: (a) for each; 1 with the quota duty added). **A fifth** (§26, an
administrator who is a collaborator; sitting 6's I2) **DECIDED (a) AND APPLIED 2026-10-03, ~12:50 PDT**, and **two tasks added to sitting 5**
the same morning at Rich's word: Task 15 (that rule's code) and Task 16 (sitting 4's M1, a question's end recorded in the transaction
that ends it). **Sittings 3, 4 and 6's through-the-edge halves were run by Rich the same morning** (the plan's addendum after *Sitting 6*). **Then FE-32** — an agent can add a dependency (an operation that resolves a `package-lock.json` through the mirror).

### UBC's AI Gateway as Manifest's upstream provider — ✅ EXECUTED 2026-10-04: [`2026-10-03-ubc-ai-gateway.md`](./2026-10-03-ubc-ai-gateway.md), 7 tasks (0–4, 6, 6a — Task 5 dropped, 6a added) in 3 sittings, RIGHT AFTER *FACULTY-READY* — **SITTINGS 1 (TASKS 0, 1), 2 (TASKS 2–4) AND 3 (TASK 6 AND 6a, THE ACCEPTANCE — LiteLLM RE-PINNED TO 1.102.0) DONE**

**Why.** Rich, 15:28: Manifest should reach good models — OpenAI's and UBC's on-premise ones — *"through the LiteLLM 'AI Gateway' hosted at
UBC"* (`https://ai-gateway.apps.ltic.ubc.ca`), not straight to OpenAI. **Decided** ([`../2026-09-30-decisions.md`](../2026-09-30-decisions.md), 15:28,
15:42, 15:57, 16:13, 16:23): Manifest KEEPS its own LiteLLM (per-person keys, budgets, the guard) and names the gateway as its UPSTREAM
provider, with one virtual key (`UBC_AI_GATEWAY_API_KEY`, **30 USD** — not the 20 first recorded (Rich, 20:56) — expiring 2027-01-01 15:23); `default-chat` stays the laptop's Ollama
(C1); the gateway's on-prem models arrive as new catalogue names from `MANIFEST_GATEWAY_MODELS`; agent keys gain `/v1/responses` only if Task 1
measures it needed (it measured NOT: **Task 5 DROPPED**); `OPENAI_API_KEY` stays as a backup. This closes ORIENTATION §8's *"should Manifest use UBC's existing LiteLLM?"*.
**Written** by `manifest-b7` (`f5faf87`), **reviewed** by a fresh read-only agent ([`2026-10-03-review-of-ubc-ai-gateway-plan.md`](./2026-10-03-review-of-ubc-ai-gateway-plan.md):
one Critical — a key reference resolving to nothing would send the real `OPENAI_API_KEY` to the gateway and fall back silently), its fixes
applied by `manifest-cd` (`61d4557`), **APPROVED with them** (Rich, 16:13). **Executed inline, a fresh session per sitting** (15:57). **Two spec
actions drafted: 1 APPLIED 2026-10-03, 20:03 (Rich; its price sentence reads "a `confidential` one")**; 2 **NOT NEEDED**. **The gateway key's `.env` line was
uncommented after Task 0 scrubbed it** (`90bca1e`, 20:34). **Sitting 1 DONE 2026-10-03** (`ec8a755`; the plan's *Sitting 1*, F1–F18;
[`../spikes/gateway-baseline/README.md`](../spikes/gateway-baseline/README.md)): hop 1 charges the gateway's reported cost; UBC's key's budget and
spend reach every caller (to Rich before sitting 2); Task 4 writes no guard code (Rich, 21:17); and **Rich's binding Phase 3 rule** (20:52).
**Sitting 2 DONE 2026-10-03, 21:27–23:10** (`manifest-61`; the plan's *Sitting 2*, F19–F31): the capable model through the gateway — the key by
reference, failing closed, `make verify`'s fingerprint and `make doctor`'s expiry warning (Task 2, `3c05c7f`); `MANIFEST_GATEWAY_MODELS`, the
gateway's models registered before the capable model (Task 3, `475dfcb`, `13f351c`); the witness that the gateway's own `403` and `429` fall back,
and F5's strip of the gateway key's budget, spend and address from every caller, after costing (Task 4, `a1fad27`, `f439fc6` — Rich, 21:25). Contract
`1.6.0` kept (two new config codes became `CONFIG_INVALID`). **Rich's lines at its close (22:08):** `MANIFEST_CAPABLE_MODEL=ubc-ai-gateway/gpt-6-luna`
and `MANIFEST_GATEWAY_MODELS=ubc-qwen-27b=ubc-ai-gateway/qwen3.8-27b@confidential` — both registered, one call on each answered via the gateway.
**Sitting 3 DONE 2026-10-04** (`manifest-be`; the plan's *Sitting 3*, F32–F38): `make demo-gateway` (Task 6, `239c69d`), its five controls seen red;
its own comparison with the GATEWAY's spend found **F32 — LiteLLM 1.98.0 charged a STREAM by its own count of the visible text** (the gateway's
usage arrives on a chunk with a choice), so **LiteLLM was RE-PINNED TO 1.102.0** (Task 6a, `32e9b7a`; Rich, 23:31 and 23:40, with a stop rule);
the tier on 1.102.0, 286 green after one §16 mapping row was fixed forward (F33, `a84c856`; Rich, 00:01); the plan's one whole-branch review —
*"with fixes"*, I1–I4 taken red first (`6565a10`: fail closed whatever the setting, an allowed fallback logged, the pin held for an unpriced
stream); Spec action 3 (§21 names 1.102.0) applied, `b0bd6a7` (Rich, 23:47); the acceptance green three times on 1.102.0, ratio exactly 1.

### Manifest's data classes as UBC's U1 levels — ✅ EXECUTED 2026-10-04: [`2026-10-03-u1-classification.md`](./2026-10-03-u1-classification.md), 8 tasks in 3 sittings, RIGHT AFTER THE UBC AI GATEWAY PLAN (Rich, 21:48), BEFORE FE-46/47/5 — **SITTING 1 (TASKS 0–3, `manifest-41`): the spec action applied (`ad35ef9`), contract `1.7.0`; SITTING 2 (TASKS 4–6, `manifest-5b`): the capable model's level a setting, the token rule at `high`, the boot's app-key sweep; SITTING 3 (TASK 7, `manifest-9f`): `make demo-levels` on both drivers and from a `make reset` machine, eleven controls as predicted, the one whole-branch review's fix wave (`4273aed`), Rich reading a `high` app's privacy assessment**

**Why.** Rich, 2026-10-03 20:42, classifying the gateway's models: *"there's a difference between high risk and very high risk data at
UBC … So as long as the app isn't very high risk data, using the off-prem models should be fine"* (UBC's Information Security Standard
U1). Manifest's three classes mapped to no U1 level. **Decided** ([`../2026-09-30-decisions.md`](../2026-09-30-decisions.md), 21:48 and 22:21):
`data.classification` becomes U1's own levels, `low | medium | high | very-high`, with `very-high` on-premise only. `public`, `internal` and
`confidential` stay forever as aliases (`low`, `medium`, `very-high`), so the change is ADDITIVE (contract `1.7.0`). OpenAI through the gateway
(zero data retention for UBC's organisation, per Rich) and `llama3` on Bedrock may be `high`. The spec action is
[`2026-10-03-u1-spec-action.md`](./2026-10-03-u1-spec-action.md): S1–S11 decided as recommended (S9: delegated tokens refused `high` projects'
staging and production log tails; S10: the building agent keeps the capable model), **DECIDED, and APPLIED by the plan's Task 0 on 2026-10-04 (`ad35ef9`), E3's last sentence in Rich's 13:53 words (a running app's key follows the level of the release it runs)**.
**Written** by `manifest-17` (`b2bb975`), **reviewed** fresh ([`2026-10-03-review-of-u1-plan.md`](./2026-10-03-review-of-u1-plan.md): approve with
fixes, C1 task order), **APPROVED with its fixes** (Rich, 23:22; applied by `manifest-17`, `eb5b82a`; C1's re-cut checked by `manifest-af`). The
question that led here is [`2026-10-03-u1-classification-question.md`](./2026-10-03-u1-classification-question.md). **Not Rich's alone, for
the external track (deferred):** whether High may reach OpenAI and Bedrock is the Privacy Office's last word, and under U1 §3.2.4 Manifest
itself is likely a Very High Risk Electronic Service needing an STRA and a Shared Responsibility Model.

**The front-end NOTICE — DELIVERED.** The plan's notice to the faculty front-end (contract `1.7.0`; the levels and their aliases; the token
rule at `high`; `ai.models_withdrawn`; the mock's `MANIFEST_MOCK_LEVEL`; and its ask, the front-end's agents and words in U1's names) went
nowhere through the plan's three sittings, no `manifest-app-*` session being live. It was read by `manifest-app-2e` on 2026-10-06 ~12:15 PDT,
copied whole into the coordination plan's Appendix A (`~/Developer/manifest-app/docs/plans/2026-10-06-coordination.md`), and is adopted in
the coordinated run by `manifest-app-w2` (its A2). Recorded by `manifest-p0`, 2026-10-08.

### The Manifest team's step — FE-46, FE-47, FE-5 and FE-53 — ✅ EXECUTED 2026-10-08/09 (all eleven tasks in five sittings) — WRITTEN AND APPROVED 2026-10-03: [`2026-10-03-fe46-fe47-fe5.md`](./2026-10-03-fe46-fe47-fe5.md), 9 tasks in 5 sittings, AFTER THE U1 PLAN (Rich, 21:48; it was after the UBC AI Gateway plan, 15:28), BEFORE A1 — **ITS CONTRACT BECOMES `1.8.0`**, the U1 plan taking `1.7.0` first — **EXECUTING SINCE 2026-10-08, INLINE, IN THE COORDINATED RUN: SITTING 1 (TASK 1, THE MEASUREMENTS, `manifest-p1`), SITTING 2 (TASKS 2, 2b AND 3 — FE-5, FE-53, FE-54, THE MAILER; CONTRACT `1.8.0`, `manifest-p2`) SITTING 3 (TASKS 4, 5 AND 8a — THE GAPS' IDS, THE MANIFEST TEAM'S STEP, ITS SCREENS, `manifest-p3`) SITTING 4 (TASKS 6, 7 AND 8b — WHO HAS IT, FE-47 WITH FE-55, THEIR SCREENS, `manifest-p4`) AND SITTING 5 (TASK 9 — THE ACCEPTANCE, THE ONE WHOLE-BRANCH REVIEW AND ITS FIX WAVE, THE CLICKED HALF, `manifest-p5`) DONE 2026-10-08/09 — THE PLAN IS EXECUTED**

*Which sitting is next: its sittings table, and ORIENTATION §7e.* **Sitting 1 (Task 1, the measurements) is DONE, 2026-10-08** (`d83be81`, inline — Rich, 2026-10-08 09:07 — by `manifest-p1`, the coordinated run's job P1; [`../spikes/fe46-baseline/`](../spikes/fe46-baseline/README.md); the count is in the defect-rate table): **neither of the plan's stops fired** — `ADD VALUE` with a `::text` CHECK commits inside `drizzle-kit migrate`'s one transaction, and **nodemailer's add needs no network** (10.0.13 is in the shared store, the front-end's pin; its own types, no install script); FE-55 measured and written into Task 7 (Rich placed it there); the record routes' request enums would offer `sent` (Task 5's note); nothing compares a commit with the last approved release (Task 2b's note); the plan's `1.7.0` lines corrected to `1.8.0`, its probe migration to `0053`. **Sitting 2 (Tasks 2, 2b, 3) is DONE, 2026-10-08** (`manifest-p2`, the run's job P2; the count is in the defect-rate table): **contract
`1.8.0`** — a question names what it would act on (`PendingAction.object`; a person by name only when already a member) and its event says when
it stops waiting (`7a0e47c`, FE-5, FE-53); a commit's sensitive change against the release last approved for production, by the gate's own
comparison (`b29700b`, FE-54); and **the platform's first email** — nodemailer 10.0.13 pinned exactly, added OFFLINE (no network used), the
Manifest team told when a sign-off is asked for, never the note (`b8fdeab`). Each contract commit landed on the coordinator's word after its
notice; `make demo-token` green through the edge on both paths; one sign-off email read back from Mailpit and deleted. **Sitting 3 (Tasks 4, 5
and 8a) is DONE, 2026-10-08** (`manifest-p3`, the run's job P3; the count is in the defect-rate table): every gap of the privacy assessment
has a stable id (`b3751db`); **the Manifest team's step** in ONE commit (`1d4c8da`) — the owner SENDS each record to the team (`sent`, every
gap answered, `400 LAUNCH_GAP_ANSWERS_INVALID`), the team's submission (`launch:record`, the team's day and UBC's reference) and hand-back,
four events, the team emailed on every send, migration `0053`; and its screens and the mock's `with-team` stage (`dba83b0`). `make
demo-launch` green FRESH on both drivers — the sends, a hand-back and second send, the team's submissions, five team emails read from
Mailpit — and the console walked headless. **Sitting 4 (Tasks 6, 7 and 8b) is DONE, 2026-10-08** (`manifest-p4`, the run's job P4; the count is in the defect-rate
table): every record says who has it and since when — the checklist dated on its holder, the queue's `iam-registration-to-submit` and
`privacy-assessment-to-submit`, a record with UBC naming who sent it (`3504f7c`); **FE-47** — a live registration drafted again from the newest
valid manifest and sent as a change, `409 LAUNCH_CHANGE_EMPTY`, filed by the team as `change_requested` from `active`, `iam-change-to-file` —
**and FE-55** — a CWL manifest asking no attribute refused at validation (`SPEC_CWL_NO_ATTRIBUTES`) and at deploy, typed (`409
RELEASE_CWL_NO_ATTRIBUTES`; it was `500`) (`8fe6593`, `d83f795`); their screens — *Ask for a change*, the team's words for a change, the mock's
`change-with-team` stage, the guide (`484a7cf`). `make demo-launch` green on both drivers, fresh and through the re-use path's new change leg;
the console walked headless. **Sitting 5 (Task 9) is DONE, 2026-10-08/09 — THE PLAN IS EXECUTED** (`manifest-p5`, the run's job P5; the count is in the defect-rate
table): `make demo-launch` green three times on each driver (driver 1: fresh, re-use with the change leg, re-use again; the GitHub fake the
same) and from a `make reset` machine; `make demo-token` fresh, re-use and from reset (driver 1's alone); every other demo and `make
ci-acceptance`; six controls, one per Review Focus line; **the one whole-branch review** — *"with fixes"*, no Critical — and its **fix wave**
(`154f220`): a change UBC sent back with questions drafted again as the change it is (I1), an empty answer naming its gap (I2), a first launch's
change saying where it is (sitting 4's F16 — its GATE Rich's question, open, recommended (b) as a spec action placed with A1), the assessment's
record locked against an owner's send (m5), and the acceptance's own *"since the SECOND send"* check, which could not fail; **and Rich clicking
the team's step on 2026-10-09** — *"All the steps worked as you described, all of the text is as you said it should be for both operator and
instructor, including the email. Great work."* (`18c6f55`). The close fixed `scripts/dead-app-resources.sh`, whose `--apply` deleted an ARCHIVED
project's data (F19). **A1 is next.** **Written 2026-10-03 by the
planning session `manifest-c7`** (Rich spawned it; `manifest-94` coordinated) from the spec as `8def435` left it — **the three spec actions
APPLIED that afternoon** (*Spec actions raised by the faculty front-end's FE-46, FE-47 and FE-5*, above) — and two read-only surveys of the
code; nothing executed. **What it builds:** the owner SENDS each launch record to the Manifest team (LTIC) — a state `sent`, with `sent_from`,
`sent_at`, `sent_by` and, for the assessment, an answer to every gap (stable ids; *"does not apply"* is one); an administrator records the
team's SUBMISSION to the Privacy Office or UBC IAM (the day and UBC's reference) or HANDS IT BACK to the state it was sent from; the team is
EMAILED on every send and every sign-off request, never with anything a person wrote; the checklist and the queue say who has each record
and since when; FE-47's change to a live registration goes the same way (`active → sent`, filed as `change_requested` from `active`); FE-5's
pending action names what it would act on (a person as the request named them, by name only if already a member); FE-53's
`pending_action.created` carries the question's and the token's `expiresAt`. Contract **`1.8.0`**, once, the breaks stated. Its acceptance
is **`make demo-launch` and `make demo-token`, extended**, on either driver, and a clicked half.

**Rich's four answers** (2026-10-03, ~13:27 PDT, through the question tool, relayed by `manifest-94`;
[`../2026-09-30-decisions.md`](../2026-09-30-decisions.md)): **five sittings**, the alternative offered, over the six recommended — the
clients folded into sittings 3 and 4 (Tasks 8a, 8b); **Decision 5 (a)** — an owner sends from `change_requested` only when UBC asked them
(`change_requested_from = 'submitted'`); **Decision 4 (a)** — the administrator's direct `draft → submitted` record stays; **nodemailer**,
over the hand-written SMTP client first proposed. **Then APPROVED AS REVISED, ~13:37 PDT**, with *"Yes, as described"* (the plan's one
networked command: `pnpm --filter @manifest/control-plane add --save-exact nodemailer`, tried `--offline` first, and `@types/nodemailer`
only if the release ships no types) and *"Task 3, after the add"* (where nodemailer is first measured against Mailpit). **No spec action is
owed.** **And FE-54** (the front-end's m104: a commit's sensitive change, read against the last approved release) — added by Rich as **Task 2b,
in sitting 2, beside FE-53**; additive, no spec action (`15b0e77`).

### A1 — production instances by audience (§24) — ✅ EXECUTED 2026-10-13/14 (all ten tasks in eight sittings, Rich's click included) — WRITTEN 2026-10-03: [`2026-10-03-production-instances.md`](./2026-10-03-production-instances.md), 10 tasks in 8 sittings, AFTER THE MANIFEST TEAM'S STEP — REVISED TO A FRESH REVIEW (`2d74a5d`) AND APPROVED BY RICH 2026-10-03, 15:20 ([`2026-10-03-review-of-four-plans.md`](./2026-10-03-review-of-four-plans.md))

*Which sitting is next: its sittings table — **sitting 1 DONE 2026-10-13** (`manifest-a1-s1`, the second coordinated run, inline — Rich's answer 6, `c0f969e`): Task 1 `a70b94b`, [`../spikes/instances-baseline/`](../spikes/instances-baseline/README.md); **`[M3]`'s stop FIRED** — a CWL sign-in cannot cross instances — and **Rich chose the SAML request cache in the app's own Mongo, built in sitting 3 beside Task 4** (`3487e68`); F16(b)'s Spec action applied (`daf2ad0`). **Sitting 2 DONE 2026-10-13** (`manifest-a1-s2`): Task 2 `98a9a9f` (an app's route dials every instance — round robin, the health policy a parameter, each answer naming its instance; a two-upstream route applied to the real edge and read back), Task 3 `941789c` (`routes` keyed `(hostname, instance_id)`, migration `0054`, `replaceRouteSet` — the deploy's writer too, since Postgres refuses the old upsert), F16(b) BUILT (`3bcb269`, the mock `0c7a2a3`); the Docker tier 293/293. **Sitting 3 DONE 2026-10-13** (`manifest-a1-s3`): Spec action A APPLIED (`49b9a83`, by Rich from the session's staged script after the classifier refused its edit), Task 4 `a991345` (the driver runs a set — started beside what serves, moved once, each member proved; destroy withdraws only its own upstream and throws a refused change; the health path a container label; both drivers), Task 8a `0ba9af8` (the skeleton's SAML request cache in the app's own Mongo — a CWL sign-in crosses two instances, both orders, a replay refused). **Sitting 4 DONE 2026-10-13** (`manifest-a1-s4`): Spec action B APPLIED (`3d57fc3`, applied and committed by Rich from the session's staged scripts — the classifier refused its run and its commit) with the schematic's sweep (`6eb15e0`), Task 5 `163f42c` (production runs its audience's count — `shapeFor`; a deploy of N, a key per member, one Incident for a failed set; boot recovery by hostname; `Environment.instances`; every production reader of `X-Manifest-Instance` reads the set) — **contract `1.9.0`**; `launch-app` launched on two through the edge, `make demo-production`, `make demo-releases` (the self-serve loop across two: the set changed once) and `make demo-redeploy` green. **Sitting 5 DONE 2026-10-13** (`manifest-a1-s5`): Task 6 `68274fa` (a production member that exits is replaced — the set watcher, `instance.exited`, an Incident per exit and `Incident.cause`, at once then 1 and 4 minutes, stopped after three in an hour until a person deploys; the approval check kept for a replacement; the event replay ordered by `audit.events.seq`; FE-59; FE-60; migration `0055`) and its fix `cef3421` (the watcher reads only its own driver's members — `pnpm test` beside 7100); through the edge, a member of `launch-app`'s two `docker kill`ed and replaced with no request failing. **Sitting 6 DONE 2026-10-14** (`manifest-a1-s6`): Task 7 `59a540f` (every reader of what serves an environment reads the set — the fleet's `instances`, the set's first HEALTHY member answering for it; the projects list's `500` fixed; the set watcher reads only launched projects; the console's *"2 instances, healthy"*; the mock's production set of two — the last of contract `1.9.0`), Task 8b and the skeleton's error page `1d40042` (the knowledge pack's several-copies rule; `errors.js` mounted last and `NODE_ENV=production` in every image). **Sitting 7 DONE 2026-10-14** (`manifest-a1-s7`): Task 9 `a336119` — **`make demo-capacity`**, either driver (`launch-app` on driver 1, `launchpath-github` on the fake through the `.env` swap): two instances serve; a same- and a new-release redeploy across them under two loops with no failed request; a never-ready release changing nothing; a member killed, recorded and replaced; a crash loop stopped at its cap; green on both drivers, five controls red as predicted. **A launched app signs in only against UBC's own IdP**, so the demo's signed-in half and its sign-in across instances are NOT RUN, held by Task 8a's Docker case (`manifest-coord3` under Rich's delegation, `ede301c`) — and **sitting 8's clicked sign-in is Rich's to re-decide** (ORIENTATION §8 *Open*). **Sitting 8 DONE 2026-10-14** (`manifest-a1-s8`): **the plan's one whole-branch review** (no Critical; I1, I2 Important, M1 raised by effect) and its fix wave with Task 10's acceptance steps, **`745def2`** — the edge never ejects a member for a `502`/`504` the app answered, a replacement that fails before it starts is retried, a deploy's identity window `16 × N`; every launch demo on two instances green on driver 1 (fresh, re-use, re-use, from `make reset`) and on the fake; **`make ci-acceptance` green on driver 1** with its new step 12, `make demo-capacity`, **and on the fake one failed check** — `make demo-frontend`'s sensitive diff, a PRE-EXISTING driver-2 race (Tracked defects; placed `b967a8e`), `demo-frontend` re-run alone on the fake beside it; everything else green, `demo-capacity` included; the Docker tier 305/305; `pnpm test` 3654/220. **Rich dropped the clicked sign-in** (*"drop it."*, `da77f93`); **Rich clicked it** (~10:23, *"all of that happened, both new instances serving"*) — **A1 IS EXECUTED**, and **the gentler test tiers are next** ([`2026-10-14-gentler-test-tiers.md`](./2026-10-14-gentler-test-tiers.md), approved `b492e31`), **then B** (ORIENTATION §7e).* **Rich, 2026-10-13 16:01 (`c0f969e`):** inline; the three tracked defects and F16(b)'s build folded in (F16(b) sitting 2, the projects list's `500` Task 7, the replay's clock order Task 6, FE-56 later); **Spec actions A and B APPROVED as drafted**. **The review (`21dc368`): approve with fixes — REVISED to it (`2d74a5d`, a fresh session, `manifest-27`) and APPROVED as revised: *"A1 and FE-32 now; B and A2 later (Recommended)"* (15:20).** **A member that exits is replaced automatically** (Rich, *"Replace it automatically"*, ~14:33): the set watcher, an Incident and `instance.exited` per exit, backing off and stopping after three in an hour; a replacement skips §13's checklist and keeps the approval's digest check (*"Skip the checklist"*, 15:20), and a running member unhealthy for a minute counts as an exit (*"Yes, after ~1 minute"*, 15:20). **Written 2026-10-03 by `manifest-c7`**
from the code at `e969f9d`; nothing executed. **What it builds:** production runs **`solo` 1, `class` 2, `large_course` 3, `public` 3**
instances behind ONE edge route — round robin, actively and passively health-checked, `X-Manifest-Instance` from the upstream that answered,
still deferred; **§11's `Driver` handles a SET per hostname** (`ensureInstances` moves the route once; `servingInstances`; `restoreRoute(ids)`;
`destroyInstance` removes only its own upstream); `routes` one row per (hostname, instance); deploy, retire and boot recovery across N, with an
AI key per instance; D21's rehearsal stays one; the knowledge pack's *keep nothing in memory* rule. Contract **`1.9.0`** (it read `1.8.0`, before FE-46/47/5 took that). Its acceptance is
**`make demo-capacity`**, and every launch demo — all `class` apps — on two instances. **Two spec actions, APPROVED AS DRAFTED 2026-10-13** (answers 4 and 5): A (§11, the
set — sitting 3 applies it), B (§24, the counts and *headroom* — sitting 4). **Rich's** (2026-10-03, through `manifest-94`): *"Build §24's capacity first"* (~13:52), *"Two plans:
A then B"* (~13:56), *"A1 → B → A2"* (~13:58).

### The gentler test tiers — ✅ EXECUTED 2026-10-14/15 (all seven tasks in three sittings, Rich's Docker Desktop step included) — WRITTEN 2026-10-14: [`2026-10-14-gentler-test-tiers.md`](./2026-10-14-gentler-test-tiers.md), 7 tasks in 3 sittings, AFTER A1, BEFORE B — APPROVED by `manifest-coord3` under Rich's delegation (`028bb94`), `b492e31`

*Which sitting is next: none — **THE PLAN IS EXECUTED. Sitting 3 (Task 7) is DONE, 2026-10-15** (`manifest-gt-s3`, the third coordinated run): Rich set Docker Desktop's CPU limit to 6 (~08:57; its restart also updated Docker Desktop 4.87.0 → 4.95.0, Engine 29.7.2 → 29.8.2), the Docker tier at 6 CPUs read 305/305 in 1502.7 s against 1977.1 s at 12 (wrapped both; no red), and **Rich chose *"keep 6"*** (~09:33, `d2e2d77`; rejected: 8, back to 12). The out-of-plan FIX session is DONE (2026-10-15, `a4937a6`, `f57b3cb`). Sitting 1 (Tasks 1–3) is DONE, 2026-10-14 (`manifest-gt-s1`): the baseline (`adf9127`), the timeout scale (`44b4e49`) and the wrapper (`a2060ce`). **Sitting 2 (Tasks 4–6) is DONE, 2026-10-14/15** (`manifest-gt-s2`, the third coordinated run): `resetDatabase` survives a deadlock (`09f2f0b`), the load on ci-acceptance's line and the documents (`977b1e7`), the plan's one whole-branch review and its fix wave (`07c4601`), and **the utility scale 3 → 5** (`f43f894`, `manifest-coord5` under Rich's delegation) — green under ten CPU burners, the heaviest load the gate admits, and background green at 7 under six; `make ci-acceptance` 0 failed on driver 1; the Docker tier at 12 CPUs 305/305 in 1977 s through the wrapper (Task 7 compared 6 CPUs with that). The plan's *Sitting 1* to *Sitting 3* are the record.* **Rich's words** (2026-10-14 ~08:12, `abdd01e`): *"yes to 1–4, can you get a separate agent to write that up as the next thing to do so we can stop this (and include in the plan the reminder for me to change Docker Desktop's settings)."* **What it builds:** `pnpm test` and `pnpm test:docker` through `scripts/test-gently.sh` — utility priority (`MANIFEST_TEST_QOS=background` on a call), a timeout scale for the unit and packages tiers reaching all 58 explicit limits (`scaled()`; `slowTestThreshold` 5 s, the slow list read at every close), a load gate (above `hw.ncpu` refused, exit 75, unless forced; the load on ci-acceptance's test line), and `resetDatabase` retrying `40P01`/`55P03` under a lock budget; measured before and after. **Rich's step, sitting 3:** Docker Desktop → 6 CPUs after A1's click, the Docker tier before and after. No spec action; no contract change. *Not built:* fewer runs at agreed times, the Docker tier's speed, CI off the laptop, the in-test drain bounds. **Between its sittings 2 and 3 (or after it), and before B:** the small out-of-plan fix session — the driver-2 sensitive-diff race and the launch demos' re-use check after `make demo-capacity` (*Tracked defects*, placed `b967a8e`, `1fe7d7f`) — **DONE 2026-10-15** (`a4937a6`, `f57b3cb`); then W5's 7100 walk (`9ab66d7`).

### B — the load rehearsal (§24, FE-44) — ✅ **EXECUTED 2026-10-16** — WRITTEN 2026-10-03: [`2026-10-03-load-rehearsal.md`](./2026-10-03-load-rehearsal.md), 8 tasks in 7 sittings (Task 8 as 8a and 8b), AFTER A1 — REVISED TO A FRESH REVIEW (`2d74a5d`, [`2026-10-03-review-of-four-plans.md`](./2026-10-03-review-of-four-plans.md)) AND TO ITS SECOND ([`2026-10-14-second-review-of-load-rehearsal.md`](./2026-10-14-second-review-of-load-rehearsal.md), `6f99611`, RB, 2026-10-14: approve with fixes, 10 Important, 17 Minor) — REVISED `b25d7e3`; **APPROVED as revised by `manifest-coord3` under Rich's delegation, for his review, `0e9db93`**

*Which sitting is next: none — **THE PLAN IS EXECUTED. Sitting 7 (Task 8b) is DONE, 2026-10-16** (`manifest-b-s7`, the third coordinated run's B7, inline): `make demo-load` a step of both acceptances (`17a6f1d8`); every other demo and `make ci-acceptance` green on both drivers (`pnpm test` 4240/253 in each; the count moved by `06faa7cf`); the one whole-branch review *with fixes* — **I1 = F3 FIXED** (`108f4e30`: the generator's paths in a Latin square; the fall-over demo now 82%, not 72.3%) and **I2 FIXED** (`cf6f533c`: the candidate read and the row written under staging's lock) — M1–M10 deferred (the plan's *Sitting 7*); the Docker tier 315/316, its one red pre-existing (an A/B on the old order; a tracked-defect candidate); Rich clicked it — his run passed, the item met (14:40–14:48). Before it — **sitting 1 DONE 2026-10-15** (`manifest-b-s1`, the third coordinated run's B1, inline): Task 1 `a46bdad9`, [`../spikes/load-baseline/`](../spikes/load-baseline/README.md) — a container through the edge (Caddy sees its platform address), a rate-limit zone whose `match` excludes one address (counters survive a PATCH), a production-shaped set granted in 3.6 s and given back in 1.4 s, an out-of-memory exit (`OOMKilled` sticky), `pnpm test` once 231/3756 on Docker Desktop 4.95.0 at `NCPU` 6; **Spec action D RE-WORDED by Rich** (`624deb66`: `make seed` builds five images, so *"one of two"* was false). **Sitting 2 DONE 2026-10-15** (`manifest-b-s2`, B2, inline): Spec actions C and D applied in the session (`a5c44838`; D in Rich's words); vegeta v12.13.0, both checksums matched; Task 2 `3205b956` (the generator, built by `make seed`, a new doctor check, `EXPECT_DOCTOR` 23), Task 3 `fff41f8c` (`Driver.setRateLimitExemption`, `InstanceStatus.outOfMemory`); composed through the live edge `d33d950f` (exempted 750/750 at 30.04/s, p95 2.8 ms; not, 600 + 150 × `429`); `[M3b]` 400/s with 0 errors — no stop for Rich; `pnpm test` twice 233/3800; the Docker tier 315/315 (45 files, 1,940.7 s at utility, 12 → 19 networks, 7100 stopped). **Sitting 3 DONE 2026-10-15** (`manifest-b-s3`, B3, inline): Spec action A applied in the session (`2cdf6baf`; the stories page's l.130 `9ebd087b`, `manifest-coord5`'s minor wording); Task 4 `af407a46` — the run (`launch/load-run.ts`), `load_rehearsals` with one running row platform-wide (migration `0056`), the profile's settings, the boot's pass 2⅞; one run through the edge on driver 1 PASSED at the default profile (19,500/19,500, p95 12.4 ms, 75.02/s then 50.00/s, 367.2 s); five controls; `pnpm test` twice 245/4112 (`afbf95c0`); the Docker tier 316/316 (46 files, 2,401.7 s). **Sitting 4 DONE 2026-10-15** (`manifest-b-s4`, B4, inline): Spec action B applied in the session (`cc7ef710`; its read-back refused by the classifier and allowed on one retry at Rich's own word) and the decisions page's l.172 (`9c12c8ec`, the draft's *"unchanged"* wrong; `manifest-coord5`'s minor wording); **Task 5 `2258937e` — contract `1.10.0`**: `runLoadRehearsal` `202` and polled, `getLoadRehearsal`, `listLoadRehearsals`, `409 LOAD_REHEARSAL_BUSY`/`_RUNNING`/`_NOT_NEEDED` declared where answered (`deploy` and `runRehearsal` too), `load_rehearsal.completed` (migration `0057`), FE-62 and FE-63; one run through the API on driver 1 PASSED (19,500/19,500, p95 12.4 ms) with a staging deploy refused `409 LOAD_REHEARSAL_RUNNING` mid-run; four controls; `pnpm test` twice 246/4152 (`201a67b0`); the Docker tier 316/316 (46 files, 2,016.9 s). **Sitting 5 DONE 2026-10-15** (`manifest-b-s5`, B5, inline): Task 6 `30aa3528` — the checklist's `load-rehearsal` item met by a passed run of the candidate covering the audience's scale AND burst (after launch, any covering pass), the gate reading it; Task 7 `7235b692` — the console's *Run the load rehearsal* (polled), its three parks gone, the mock's `MANIFEST_MOCK_LOAD`, the guide; the console walked headless through a real run on driver 1 (passed, 371 s), which found a run dated by its UTC day — fixed `3e4926a4`; the guide's example run by `journey`'s gate (`bde79b62`); four controls; `pnpm test` twice 253/4238 (`eb5506e3`); the Docker tier 316/316 (46 files, 2,003.3 s). **Sitting 6 DONE 2026-10-16** (`manifest-b-s6`, B6, inline): Task 8a `948ea409` — `make demo-load` (`fixtures/load-app/`, `journey/src/load.ts`, `scripts/demo-load.sh`) green three times on each driver (fresh, re-use, from `make reset`; 789–796 s each: a pass at 19,500/19,500, p95 ~12 ms, and a fall-over failing *"72.3% of requests were answered (14101 of 19500); the mark is 99%"*); nine controls, one per Review Focus line, each red where predicted; **F3 — the edge's round robin and the generator's align, so each member sees one path (a false fail, never a false pass) — recorded, and put to sitting 7's whole-branch review** (`manifest-coord5`'s ruling under Rich's delegation, for his review); `pnpm test` twice **253/4238** (the `EXPECT_` lines unchanged); the Docker tier not owed. **Sitting 7 (Task 8b, `manifest-b-s7`, alone and last, Rich's click) NEXT**.* **The second review's top finding: a failed grant is ANSWERED, not thrown, so the run reads back what serves before loading.** **The review (`21dc368`): needs rework — REVISED to it (`2d74a5d`)**: the run answers `202` and is polled; the exemption is a `Driver` verb (a third spec action, C, §11); staging deploys are refused while a run holds it; vegeta is built locally from its official release binary, checksum-verified (Rich, *"Build it locally"*, ~14:33). **A second fresh review before approval** (Rich, 15:20: *"B and A2 later"* — when it is next in line). **Written 2026-10-03 by `manifest-c7`** from the code at
`e969f9d`; nothing executed. **What it builds:** the owner's `runLoadRehearsal` (`launch:rehearse`, person-only, stepped up; one at a time
platform-wide): staging granted **production's N-instance shape** for one run, **vegeta** (built here from its checksummed release — the download a
Rich-step at sitting 2) putting the audience's arrival on it through the edge — **500 people**: `synchronised` 75 a second for a minute then 50 a second for
five, `steady` a five-minute ramp — with the generator's own address exempt from the per-IP limit for that run; judged (≥ 99% answered, p95
under 2 s, every instance healthy; a generator-bound run a FAILURE), recorded, and staging given back its own shape in a `finally` and at boot.
The `load-rehearsal` item is met by that measurement at the first launch, and again only when the audience is raised. Contract **`1.10.0`** (A1 took `1.9.0`).
Its acceptance is **`make demo-load`**. **Four spec actions DRAFTED, none applied**: A (§24, what the rehearsal is, with Rich's numbers), B
(D24's person-only list; §26's settings), C (§11, the exemption's `Driver` verb), D (§20's *"the one image built rather than pulled"*). **Rich's** (2026-10-03): FE-44 *"Build the load rehearsal first"* (~13:46); *"As proposed"* and
*"First launch + audience raised"* (~13:52); *"vegeta"* and *"Exempt the generator's IP"* (~13:56).

### A2 — hibernation and wake-on-request (§11, §24) — WRITTEN 2026-10-03: [`2026-10-03-hibernation.md`](./2026-10-03-hibernation.md), 8 tasks in 6 sittings, AFTER PHASE 3 (Rich's re-cut, 15:28: *"… → FE-32 → Phase 3 → A2"*; it was after B) — REVISED TO A FRESH REVIEW (`2d74a5d`); A SECOND FRESH REVIEW BEFORE APPROVAL ([`2026-10-03-review-of-four-plans.md`](./2026-10-03-review-of-four-plans.md))

*Which sitting is next: its sittings table, once its second fresh review is answered, Rich approves it, and B has closed.* **The review (`21dc368`): needs rework — REVISED to it (`2d74a5d`)**: S4's stand-in waker on the host; the waker's route with no health checks, known by a secret; three `Driver` verbs (a third spec action, C, §11) and a wake that starts the same instances; the intent written first; class apps woken at term start (Rich, ~14:33); the sweep bound at boot only with everything that keeps an asleep app asleep and launchable. **A second fresh review before approval** (Rich, 15:20: *"B and A2 later"*). **Written 2026-10-03 by `manifest-c7`** from the code at
`e969f9d`; nothing executed. **Its Task 1 is spike S4** (§11: *"the spike decides it"*), with a real cold wake measured. **What it builds:**
`solo` production hibernates after a day idle, `class` only outside every term in **`MANIFEST_TERMS`** (none set: never), `large_course` and
`public` never, staging after §11's seven days; idle measured at the edge; an environment's route to the waker FIRST, then its instances and its
database stopped (D3); a request wakes it — joined per app, capped, queued (§20) — by S4's mechanism; a deploy wakes it, an archive does not,
a boot keeps it asleep. Contract **`1.10.0`**. Its acceptance is **`make demo-hibernate`**. **Pre-warming is not built** (Rich, *"Record it as
not built"*), and comes back to him if the cold wake is more than a few seconds. **Three spec actions DRAFTED, none applied**: A (§11, S4's answer
and production's lifetime by audience — written from the spike), B (§24, §26, the term dates), C (§11, three `Driver` verbs). **Rich's** (2026-10-03): *"Build hibernation in
Plan A"* (~13:56); *"A1 → B → A2"*, *"An admin platform setting"*, *"Record it as not built"* (~13:58).

### FE-32 — an agent can add a dependency, with §12's allowlist — ▶ **EXECUTING: SITTING 1 DONE 2026-10-16** — WRITTEN 2026-10-03: [`2026-10-03-fe32-dependencies.md`](./2026-10-03-fe32-dependencies.md), 6 tasks in 5 sittings, AFTER B (Rich's re-cut, 15:28; it was after A2), BEFORE PHASE 3 — REVISED TO A FRESH REVIEW (`2d74a5d`) AND APPROVED BY RICH 2026-10-03, 15:20 ([`2026-10-03-review-of-four-plans.md`](./2026-10-03-review-of-four-plans.md))

*Which sitting is next: its sittings table — **sitting 1 DONE 2026-10-16** (`manifest-fe32-s1`, the fourth coordinated run's FE32-1, inline): Task 1 `eca8bf97`, [`../spikes/fe32-baseline/`](../spikes/fe32-baseline/README.md) — the builder exports a file (`--output type=local` from the driver's own `withEphemeralBuilder`, ~3.3 s a resolution), every base pin kept, the new entries naming the mirror until Decision 12's rewrite and the public registry after it, `make seed`'s warm loop clean on the rewritten lockfile and `WARN`ing on the other; scripts off (and on, the control); **`[M3]`'s stop FIRED** — npm prints the same `E404` for a package the offline mirror never cached and for a name that cannot exist (F3), put to Rich through `manifest-coord6` at 15:58 with (a) recommended; 13 findings (the plan's *Sitting 1*). **`manifest-review4`'s fresh review against those measurements LANDED** (decision 18; [`2026-10-16-review-of-fe32-plan.md`](./2026-10-16-review-of-fe32-plan.md), `4cef5374`: approve with fixes, 0 Critical, 5 Important, 10 Minor). **RICH DECIDED** (2026-10-16 ~23:39, `ad6648a0`): Spec actions A and B *"Apply as worded"*, C *"As REV4 says"*, `[M3]` *"(a) E404 → 'not now'"*; the review's addendum (`e7aff475`) made (a) firm. **Next: sitting 2 — its opener revises the plan to the review (`4cef5374` + `e7aff475`) finding by finding, I1's ripple and I5 included, applies A and B, then Task 2.** (It followed B directly: A2 now comes after Phase 3.)* **The review (`21dc368`): approve with fixes — REVISED to it (`2d74a5d`) and APPROVED as revised: *"A1 and FE-32 now; B and A2 later (Recommended)"* (15:20)** — the allowlist now refuses an alias, an override, a local specifier and a lockfile that maps a name to another tarball, at both doors, and the lockfile answered names the public registry. **Written 2026-10-03 by `manifest-c7`**
from the code at `eee5648`; nothing executed. **What it builds:** `resolveDependencies` — an agent sends the `package.json` it wants and is
answered the `package-lock.json`, resolved THROUGH THE MIRROR, inside the network-restricted builder, from a blueprint-declared recipe, with
install scripts off and the committed lockfile's pins kept, as a full install that warms the mirror so the build after it works offline;
three refusals that say which thing went wrong; and **§12's allowlist in its smallest faithful form** — the direct dependencies an app may
name, a platform setting seeded from the listed blueprints' skeletons, refused `409 DEPENDENCY_NOT_ALLOWED` by the operation and by the
build's lockfile gate alike. Contract **`1.11.0`** (A1 took `1.9.0`, B `1.10.0`; measured `1.10.0`, 79 operations, by sitting 1). Its acceptance is **`make demo-authoring`, extended** (`marked`, warmed by `make seed`
through a fixture whose lockfile the operation itself produced). **Three spec actions — DECIDED by Rich 2026-10-16 (`ad6648a0`), none applied yet**: A (§11's `Driver` gains
`resolveDependencies`; §12's lockfile bullet), B (§25's descriptor gains `dependencies`), C (§12's allowlist made concrete; §26's settings).
**Rich's answers so far** (2026-10-03, ~13:43 PDT, relayed by `manifest-94`): the allowlist *"Yes, in this plan (Recommended)"*; resolution
in the builder and a full install through the mirror stand as written, their spec-action words his at review. **Placed** after §24's
three plans (*"A1 → B → A2"*), before the vulnerability database.

### Course materials — retrieval over a faculty member's readings — WRITTEN AND APPROVED 2026-12-21, SPECULATIVE (its Task 1 re-checks every fact): [`2026-12-21-course-materials.md`](./2026-12-21-course-materials.md), 8 tasks

Its design is approved (Rich, 2026-12-21: [`../specs/2026-12-21-course-materials-toolkit-design.md`](../specs/2026-12-21-course-materials-toolkit-design.md)). It closes FE-21
(Qdrant in a blueprint) and makes the catalogue's `qdrant` run at all: until its Task 2 the service gets Mongo's settings. Two spec actions approved as drafted (§7/§8 `DOCUMENTS_MODEL`;
§21's Qdrant row), neither applied yet. Written beside the app benchmark (manifest-app `docs/plans/2026-12-21-app-benchmark.md`, under its fifth coordinated run's brief); where it goes in the order
is Rich's.

### Skills and toolkits — guides the building agent reads, each kept only if it helps — WRITTEN AND APPROVED 2026-12-21, SPECULATIVE: [`2026-12-21-skills-and-toolkits.md`](./2026-12-21-skills-and-toolkits.md), 7 tasks

Waits on the app benchmark's Luna baseline. **It takes over BYOA's Tasks 6a and 6b and F7's Task 5** (the toolkit catalogue, FE-19) with one catalogue for both (Rich, *"Yes"*): do not build those there. An app's look is
a style, UBC's by default. Two spec actions approved as drafted (D25/§25; §22), neither applied yet.

### BYOA on the laptop — WRITTEN AND APPROVED 2026-10-13: [`2026-10-13-byoa-on-the-laptop.md`](./2026-10-13-byoa-on-the-laptop.md), 10 tasks in 9 sittings, AFTER FE-32 AND BEFORE PHASE 3 (Rich, `0b17f87` answer 2)

Design approved whole (`c5df7db`; [`2026-10-13-byoa-on-the-laptop-design.md`](./2026-10-13-byoa-on-the-laptop-design.md)). Fresh review
[`2026-10-13-review-of-byoa-plans.md`](./2026-10-13-review-of-byoa-plans.md) (`1fa72d6`; X1 (a), `327ca2f`), revised (`7493be1`, 30 fixed).
**APPROVED `2b3dd6d`**: inline per sitting, its named departures accepted (D14, three non-tools, D19–D21, D2, D9, port 7113). Spec actions
A–E DRAFTED in the plan (§17/§5, §22, §20/§6, D25/§25, §21), applied at their sittings with the shared pages swept. Its policy section
(P1–P5) is for the Privacy Office. Its Task 6b (the `AGENTS.md` slimming) never lands before the front end's F7 sitting 4. Its sitting 8b
is one window with F7's sitting 7 (prerequisites: `make refresh-vulndb` within 7 days; `make demo-production` green that day on driver 1,
launching `launch-app`). *Planned by the BYOA planning run (`manifest-byoa-coord`, documents only, beside the second coordinated run);
these lines written by `manifest-coord3` from its relay.*

### P11b — the administrator's console through the edge, on the real platform — WRITTEN 2026-10-16: [`2026-10-16-p11b-admin-console-edge.md`](./2026-10-16-p11b-admin-console-edge.md), 7 tasks in 7 sittings, A PARALLEL LANE (Rich's fourth-run set, `4cb1f2c9`) — **REVIEWED, REVISED AND ✅ APPROVED BY RICH 2026-10-16 ~20:49** (*"Approve (Recommended)"*, `a8f9eb15`) **— NOT STARTED**

*Which sitting is next: its sittings table (sitting 1, Task 1), in the fifth run, whose brief asks Rich for the seven tabs.* **Written 2026-10-16 by `manifest-p11b-plan`** (job P11BP, coordinator `manifest-coord6`) from the code at `4cb1f2c9`, documents only. **What it builds:** `packages/admin-ui` served at `https://console.manifest.internal/admin/` — one static route in the Caddyfile's console site to 7101, below the API and above the reference console's catch-all, never on `app.` — on the real queue and fleet from 7100, signed in and stepped up at the laptop IdP, the team's emailed links moved under `/admin`; `/admin/` as Vite's base in every mode; 7101 the platform's console (`make admin-ui-edge`, left running like 7104) and **the demo pair moved to 7114/7115, because BYOA's approved plan owns 7113** (a dated note at BYOA's top, `6e4837a6`); `make verify`'s new check and its parity check's one exception; *Load rehearsals* on a large course's page. Its acceptance is **`make demo-admin-edge`** (the launch path's own steps 0–4 seed the queue; eleven checks through the edge) **and Rich clicking it**. **Code on a worktree branch, three landings; every live run from the shared checkout** (the edge bind-mounts the shared checkout's Caddyfile). **REVIEWED** ([`2026-10-16-review-of-p11b-plan.md`](./2026-10-16-review-of-p11b-plan.md), `2c47ba24`, `manifest-review4`: approve with fixes — 2 Critical, 2 Important, 11 Minor) **AND REVISED TO IT, all fifteen taken**: the team's links' two other readers (`launch/records.test.ts`, `make demo-launch`'s step 6) changed and run at L1; the acceptance landed (L2) before it is run, its controls breaking landed files in the shared checkout, never committed — **seven sittings, three landings**; the seed's slugs `launchpath-adminedge-*`; `make ci-acceptance` whole once at the close. **No contract change**; G3 once, at L3 (the demo fleet's load rehearsals). **Spec action A DECIDED — *"Apply as worded (Recommended)"*** (§21 says where the admin UI is served) — **to be applied at sitting 3's open**, not yet applied. **Rich's click-6 question** (a hand-back's reason, the design's A19) **DECIDED: *"(a) Keep it, optional (Recommended)"*** — optional in the contract, always asked by the console, **as a small plan of its own, not P11b's — not yet written or placed in his order** (`a8f9eb15`).

### The vulnerability database in the console — AFTER A2 (Rich's re-cut, 2026-10-03 15:28: … → FE-32 → Phase 3 → A2 → the vulnerability database → FE-45; it was after *FACULTY-READY* AND FE-32, 2026-09-30) — REQUESTED AND PLACED 2026-09-24: after the authoring API — and, since 2026-09-26, after Spec action 1's plan, which the front-end enablement plan replaced on 2026-09-27 in the same position — and, since 2026-09-27 (Rich), AFTER THE FRONT-END'S LAUNCH PATH (FE-6, FE-25)

**Rich, 2026-09-24:** refresh the scanner's vulnerability database from the control plane's API, show its age and when
it goes stale, let an administrator ADJUST the staleness threshold, behind an appropriately scoped API, with a console
screen — **its own plan, placed AFTER THE AUTHORING API: the order is P6b → GitHub → the authoring API → this** (Rich,
2026-09-24, agreeing with the recommendation put to him). *Why:* `make refresh-vulndb` already meets the laptop's need,
and a scheduled refresh matters only on a server, which is unplanned; the authoring API is what a waiting front-end team
needs; nothing couples the two; and the screen is an admin surface, so it lands after ORIENTATION §8's open
admin-console design question has had longer to settle. *Rejected:* straight after GitHub (the front end waits a second
plan) and folding it into P11 (a spec action and the first platform-level setting are cleaner alone). Sized at about four
sittings. **What it needs, read from the code on 2026-09-24:**

- **A spec action.** §12 states *"warns rather than blocks when its database is older than 7 days"*, so an adjustable
  threshold changes §12 — and raising it LOOSENS §13's `scans` item, so who may change it is Rich's (the recommendation
  put to him: an administrator, person-only, behind step-up, within a bounded range such as 1–14 days, audited).
- **One stored value where there are three constants**: `build/scan.ts`'s `STALENESS_THRESHOLD_DAYS` (which
  `launch/readiness.ts` imports) and `scripts/doctor.sh`'s own `7.0`. And a decision on whether a changed threshold
  re-judges scans already recorded, since `readiness.ts` reads both `stale` and `databaseAgeDays`.
- **Three operations**: read (built at, age, stale after, threshold, last refresh); refresh (`202`, progress on the event
  stream as a build's is, `grype db update` in a container with the volume writable and a route out, one at a time, a
  clear refusal offline); set the threshold. **A measurement first**: whether a refresh is safe while a scan holds the
  volume `:ro`.
- **A platform-level capability.** Today's capabilities are project-scoped; this is the first platform setting.
- **The real-server gap, offered as scope**: nothing refreshes the database on a server, so seven days after a
  deployment every production launch would be refused. A scheduled refresh belongs here.
- **`make refresh-vulndb`**, asked for the same day, is DONE — added and run on 2026-09-24 (`scripts/refresh-vulndb.sh`),
  outside any plan. It is what this plan's refresh operation replaces for an administrator.

### Phases 3–5 — not planned

**PHASE 3 (SANDBOXES) IS PLACED, 2026-10-03 15:28 (Rich): after FE-32, before A2.** Its plan is not yet written. S5 (2026-10-01) answered its
question: a real harness (pi, or opencode) in a container builds faculty apps on the capable model, and needs a development sign-in to test
its own pages ([`../spikes/S5-findings.md`](../spikes/S5-findings.md)). It wanted the capable model through `/v1/responses` — which the UBC
AI Gateway plan's Task 1 measured NOT needed (2026-10-03: the capable model takes tools on chat completions through both hops; that
plan's Task 5 DROPPED). **A BINDING RULE FOR ITS PLAN (Rich, 2026-10-03 20:52, the decisions file): when Phase 3 first gives any Manifest
key `/v1/responses`, its plan forces `store: false` OR refuses `GET /v1/responses/{id}` and `…/input_items`, with a test that one key cannot
read another's answer** — a second key read the first's stored response through Manifest's LiteLLM and at UBC's gateway alike
([`../spikes/gateway-baseline/README.md`](../spikes/gateway-baseline/README.md), `[M4]`, `[M4c]`; TRAPS.md). What follows is as written before.

Deliberately. **Phase 3 depends on S5, which is unrun** — S6 reported on 2026-09-07 (as P3
Task 18) and found container isolation adequate for staging and production apps, while §12 leaves
**the sandbox question open until S5**. Phase 5 is blocked on a UBC decision — RHEL 9 VMs or Kubernetes — that has not been
made (§19). A detailed plan written today would be substantially wrong by the time
anyone executed it. **The spec is the durable artefact; plans are the disposable
execution layer.** Each is written when its predecessor lands.

---

## Order of operations

1. **Write P0.** Done.
2. **Run S7 and S2.** These are the two the spec puts first. Nothing else on this
   list should start before they report.
3. **Run S1 and S3.** Done — 2026-08-30. All four Phase-1a-blocking spikes have
   reported.
4. **Write P1, P2 and P3** with real findings in them. **All three are written, and P1 and P2 are executed** —
   P1 on 2026-08-30 (13 tasks), P2 on 2026-08-31 (21 tasks), P3 on 2026-08-31
   (19 tasks, self-reviewed 2026-09-04).
5. **Execute P1 → P2 → P3.** ✅ **All three are done.** P1 and P2 executed and green
   on 2026-09-05, P1 green offline too; **P3 finished 2026-09-07, all 19 tasks**. S6
   ran as its Task 18 and has reported. **P4a is EXECUTED IN FULL — all 15 tasks,
   2026-09-09 — and P4b is EXECUTED IN FULL too — all 16 tasks, 2026-09-15. P4c is
   EXECUTED IN FULL too — all 11 tasks, 2026-09-16 (step 7).**
6. **Start the external track once the local proof of concept works end to end.**
   **Changed 2026-09-05, Rich's call.** This step previously said *"start now, in
   parallel"*, on the argument that C4 has the longest lead time and no software
   dependency. That is still true, and it is deliberately not being acted on: the
   goal is to get this right rather than to get it started, and a registration
   conversation with UBC IAM goes better with a working end-to-end demonstration
   behind it than with a design document. **Not a rush; not forgotten.** The
   trigger is the local PoC running end to end — P4's proof app: CWL login, a Mongo
   write, an LLM answer. **Two of those three landed on 2026-09-09**, with P4a's
   Task 15: `make demo-identity` signs a real person in with CWL and stores a
   per-user note. The LLM answer is P4b's, so **the trigger is P4b's Task 16 and
   not this one** — recorded here so a reader does not mistake a half-met trigger
   for a missed one. **THE TRIGGER FIRED ON 2026-09-15**: P4b's Task 16 completed the
   third — `make demo-ai`, including from a `make reset` machine — and it was raised with
   Rich that day. Starting the track is his call; `docs/external-track.md` says so, and
   nothing in it has been raised.
7. **Write P4 once P3 has executed**, and P5 when P4 lands. **P4 was split into P4a
   and P4b on 2026-09-07 (Rich's call), and P4a is WRITTEN** —
   [`2026-09-07-p4a-identity-secrets-injection.md`](./2026-09-07-p4a-identity-secrets-injection.md),
   15 tasks. **ALL 15 ARE EXECUTED AND GREEN — 1–5 on 2026-09-08, 6–15 on
   2026-09-09.** **P4b IS EXECUTED TOO — all 16 tasks, 2026-09-15.**
   **P4b was then written on 2026-09-07 as well, at Rich's request** —
   [`2026-09-07-p4b-ai-events-streaming-incidents.md`](./2026-09-07-p4b-ai-events-streaming-incidents.md),
   16 tasks. **This departs from the decision recorded immediately below**, which
   said P4b stays unwritten until P4a runs, on the evidence that P3 cost eight
   defects reconciling against an imagined P2. That reason has not gone away, so
   the plan answers it rather than ignoring it: **P4b's Task 1 is a reconciliation
   pass** against the executed P4a, with a named checklist of every P4a symbol,
   file and table it consumes. Writing P4b also found **three ambiguities in P4a**
   — an untyped `InjectionContext`, a `parsedSpec` with no stated provenance, and a
   redactor with no stated source — and **those were fixed in P4a itself** rather
   than worked around in P4b, which is the one unambiguous benefit of having written
   the second plan early. **The unexecuted stack is now 17 tasks** — P4a's remaining 1 and
   P4b's 16 — which is the cost this decision was made to avoid, and it is recorded
   here rather than left implicit.
   ✅ **Then P4c, before P5 (Rich, 2026-09-14): zero-downtime redeploys — WRITTEN 2026-09-15,
   11 tasks in eight agreed sittings, AND EXECUTED — FINISHED 2026-09-16 WITH SITTING 8, THE
   ACCEPTANCE (12 findings; four of its nine controls could not fail in it, and each was watched red
   where it can). Sittings 1 to 7 before it
   (2026-09-15; 13 findings, 4, 7, 6, 9 and 10 — the acceptance built and watched failing with
   the baseline it is judged against, §11's redeploy contract in code, the edge and an
   `ensureInstance` that starts beside what serves, the retire that reaps what it
   replaced, §6's `Route` record with the retirer that decides what to reap, and then
   **the caller for all of it**: `deployRelease` serialized per environment, and boot
   recovery; and sitting 7, on 2026-09-16 with 9 findings, sessions in the app's own Mongo.
   `make demo-redeploy` 21 of 21 green, up from a baseline of 10).** ✅ **Then P5a, written 2026-09-16 — 17 tasks in twelve agreed sittings, its six spec actions applied (`491f8be`); sitting 1, the measurements, done the same day with 9 findings, and sitting 2 — the API under `/v1`, through the edge at `https://console.manifest.internal` — with 16, and sitting 3 — CSRF by `Origin`, a sign-in bound to its browser, the error-code registry — with 15, and sitting 4 — `defineRoute`, the OpenAPI document generated from it and its drift test — with 7, and sitting 5 — the generated client and `make demo-journey` — with 4, and sitting 6 — public representations and the slug check — with 13, and sitting 7 — starters, the knowledge pack, and a project created from a starter for a stated audience — with 18, and sitting 8 — the event stream in the contract — with 15, and sitting 9 — builds that answer `202` and end on the stream, with §12's scan recorded on each — with 18, and sitting 10 — releases, deploys and Incidents as representations, every `/v1` route now a definition, and the instance's states stored and streamed — with 10, which took `make demo-journey` through §22 step 6, and sitting 11 — `LaunchReadiness` computed and read-only, the first administrator out of band, and §26's fleet — with 13, which took it through step 8, and sitting 12 — the acceptance, green three times and the third from a `make reset` machine — with 8. **P5a IS EXECUTED, 2026-09-17**, and **P5b was WRITTEN the same day** — 13 tasks in nine sittings — **whose sitting 1, the measurements, ran on 2026-09-17 with 11 findings and corrected five of its tasks, and whose sitting 2 — the privileged set, `release:promote`, and the two token tables — ran the same day with 14 findings, and whose sitting 3 — minting a token in an interactive session, then bearer authentication, one hook and two credential classes — ran the same day with 15 findings, and whose sitting 4 — D24's central refusal, and the `PendingAction` a human confirms — ran on 2026-09-18 with 10 findings, and sittings 5 to 8 the same day — confirm, reject and the one-shot retry (12); §26's queue, member removal and per-token rate limits (12); expiry and the matrix's four token actors (15); and `make demo-token`, D24's loop end to end through the edge (16) — and sitting 9, the acceptance, green three times and the third from a `make reset` machine, with 8**. **P5b IS EXECUTED, 2026-09-18 — 13 tasks, nine sittings, 116 findings; its four spec actions were applied on 2026-09-17.** ← **P5c — the clients — IS EXECUTED (2026-09-18/19): [all 14 tasks in nine sittings](./2026-09-18-p5c-the-clients.md), 107 findings, from [the P5 brief's §10](./2026-09-16-p5-brief.md) — and PHASE 1c IS COMPLETE. Its sitting 1 closed §8's `stream_close_delay` question by measurement; its sitting 9 proved §16's Acceptance tier two ways and then found and fixed the SLO binding defect. ✅ **P6a IS EXECUTED — 2026-09-19 → 2026-09-22, [all 19 tasks in the eleven agreed sittings](./2026-09-19-p6a-first-production-launch.md), from [the P6 brief](./2026-09-19-p6-brief.md): an application reaches production through §12's public listener with every blocking item honestly met, and `make demo-production` proves it headlessly while a person has clicked it. ← P6b WAS WRITTEN (2026-09-22) from P6a's record, the pattern P5a–P5c used, and IS EXECUTED (2026-09-23): `make demo-releases`, green three times and clicked (the P6b row above). D5's GitHub source driver WAS WRITTEN (2026-09-24) and IS EXECUTED (2026-09-25): `make demo-github`, green three times and clicked. ← THE AUTHORING API WAS WRITTEN (2026-09-25) AND IS EXECUTED (2026-09-27) — [13 tasks in ten sittings](./2026-09-25-authoring-api.md), from [its brief](./2026-09-19-authoring-api-brief.md) and the D5 plan's *What this plan does not build*: `make demo-authoring`, green three times on each driver and clicked. ← SPEC ACTION 1'S PLAN — a running app's recent output, sandbox and staging — IS NEXT TO WRITE (Rich, 2026-09-26), then the vulnerability database in the console.** (P5 became P5a, P5b and P5c on 2026-09-16; P5c was written after P5b executed.) It waited for P4b to execute, because P4b's Tasks 8–15 were changing the deploy
   path it replaces; that path is now finished. The plan table's P4c row is its brief — including
   the five things it must settle, first among them a measured baseline — and P4b's sitting 10
   adds two inputs: an AI app whose gateway vanishes under a pooled connection waits 611 s
   (finding 181), and every redeploy's leaked container stays attached (189).
8. **Since the front-end enablement plan, Rich's order is stated ONCE**, as *THE ORDER SINCE 2026-09-30* in *The faculty front-end's
   message* (above), and each plan's section says where it stands. **Added 2026-10-03: the Manifest team's step (FE-46, FE-47, FE-5,
   FE-53) — WRITTEN AND APPROVED — between *faculty-ready* and FE-32; then, the same day, §24 as three plans before FE-32 — A1 the
   production instances, B the load rehearsal, A2 hibernation (*"A1 → B → A2"*) — and FE-45 after the vulnerability database. RE-CUT THE SAME AFTERNOON (15:28, Rich): the UBC AI Gateway first, after *faculty-ready*; FE-32 and then PHASE 3 BEFORE A2 — *"FE-46/47/5 → A1 → B → FE-32 → Phase 3 → A2"*.** The plans' own contract versions and predecessor lines re-chain at each one's sitting 1 (FE-32 now follows B).

### Decided 2026-09-04: execute before writing P4

**The intent until now was to write every remaining plan before executing any of
them. That is changed. P1 executes next, and P4 is not written until P3 has run.**
Rich's call, on this evidence.

*Why.* The first lesson above already said to execute a cheap representative slice
early rather than bank a large unexecuted stack, and nothing had acted on it. The
measurements are one-sided:

- **P2 is now fully measured, and the rate did not fall.** 21 tasks, executed in
  three sittings, produced **7** defects on paper and **51** in execution — 5 from
  Tasks 1/9/10/11, 20 from Tasks 2–8, 27 from Tasks 12–21. The last batch is the
  most useful, because it is the first time this project executed tasks that touch a
  *framework*: six of those 27 were type errors **no test could catch**, since Vitest
  strips types without checking them, and five were test-isolation defects that made
  the suite pass or fail depending on the order Vitest happened to pick. **Two were
  one edit from a live authentication bypass or a live IDOR**, and both read in
  review as "check the thing".
- P2's written self-review found **seven** defects. Executing **four** of its
  twenty-one tasks then found **five more**, and **not one of the five was findable
  by reading**.
- P3's self-review has just found **seven** more. The worst of them was a driver that
  no task ever wired into the boot entry point — which would have let this plan's
  entire acceptance, `make demo` included, pass against an in-memory fake.

Three written plans is 53 tasks, of which **49 had never been run** when this was
written (P2's Tasks 1, 9, 10 and 11 were executed and green). That is a stack
carrying a defect rate measured exactly once, at five per four tasks. Writing P4
would add to it rather than price it. *As of 2026-09-05 the stack is **19 unrun** —
P3's tasks, and nothing else. P1's 13 and all of P2's 21 have run, and every batch
raised the measured rate rather than lowering it. As of 2026-09-06 it is **4**:
P3's Tasks 16–19, its first fifteen having run at **4.1 defects per task**.*

**Confirmed by P1's execution, 2026-09-05.** All 13 of P1's tasks ran; they yielded
**18 defects** on top of the five its own self-review had already caught. The
decision above was correct and the effect is larger than the numbers that motivated
it: a third of the defects were controls reporting green against something broken or
absent, which is the one failure mode that a *stack of unexecuted plans* cannot
reveal and actively conceals.

**Confirmed again, and harder, by finishing P2 the same day.** The whole plan has now
run. The measured rate by batch:

**THIS TABLE IS THE ONE PLACE A FINDINGS COUNT LIVES (Rich, 2026-09-20).** Every other
document — the plan's own sitting headings and sittings table, the P6a row above,
ORIENTATION's top-of-file box and §7e — **states the count NOWHERE and points here.**

**Why here.** It already carries one row per sitting for every plan; it is the only place
that does ARITHMETIC with the number, so a wrong value shows up as a wrong rate; and §6
already makes the roadmap ledger outrank every other document on status.

**The number is DERIVED, and this table caches the derivation.** A sitting's findings are
the `**F<n>` headings in its section of its plan, so the count is one command:

```bash
# One sitting's findings. The alternation matters: some sittings head a finding with
# `**F1 …` at line start and others number them in a list, `1. **F1 …` — P6a's sitting 1
# does, and a `^\*\*F` grep reads it as ZERO. Verified against all six of P6a's sittings,
# which derive 15, 12, 11, 21, 14 and 19 — exactly what the rows below say.
awk '/^### Sitting 6 —/,/^### Sitting 7 —/' docs/superpowers/plans/2026-09-19-p6a-first-production-launch.md \
  | grep -cE '^[[:space:]]*([0-9]+\. )?\*\*F[0-9]+ '
```

**Derive it at the CLOSE, after the post-sweep check and the final gate run, because those
produce findings too.** P6a sitting 6 is why this rule exists: its count moved **three
times** — 15 → 17 → 18 → 19 — across **six** documents, and the test count moved twice
beside it. Every move was caught, but only by grepping the PHRASE each time (§6). One place
makes the third move a one-line edit instead of a six-document sweep. *(A prose line that begins `**F12` is counted and is not a finding — it read 20 for 19 once. Do not start a sentence with a finding's number; the trailing space in the pattern is what stops `**F12's` matching, not the line start.)*

**The totals row is arithmetic over the rows above it — recompute it, never adjust it.**

| Batch | Tasks | Defects | Per task |
|---|---|---|---|
| P1 | 13 | 18 | 1.4 |
| P2 Tasks 1, 9, 10, 11 | 4 | 5 | 1.3 |
| P2 Tasks 2–8 | 7 | 20 | 2.9 |
| **P2 Tasks 12–21** | **10** | **27** | **2.7** |
| P2, found later while reconciling P3 | — | 2 | — |
| P3 Tasks 1–12 | 12 | 45 | 3.7 |
| P3 Tasks 13–15 | 3 | 16 | 5.3 |
| **P3 Tasks 16–19** | **4** | **21** | **5.3** |
| **P3, total** | **19** | **82** | **4.3** |
| P4a Tasks 1–3 | 3 | 18 | 6.0 |
| P4a Tasks 4–9 | 6 | 25 | 4.2 |
| P4a Tasks 10–11 | 2 | 10 | 5.0 |
| P4a Tasks 12–13 | 2 | 9 | 4.5 |
| **P4a Task 14** | **1** | **8** | **8.0** |
| **P4a so far** | **14** | **70** | **5.0** |
| P4b Tasks 1–5 (sittings 1–3) | 5 | 27 | 5.4 |
| P4b Tasks 6–7 (sitting 4) | 2 | 12 | 6.0 |
| P4b Tasks 8–9 (sitting 5) | 2 | 11 | 5.5 |
| P4b Task 10 (sitting 6) | 1 | 14 | 14.0 |
| P4b Tasks 11–12 (sitting 7) | 2 | 16 | 8.0 |
| P4b Task 13 (sitting 8) | 1 | 20 | 20.0 |
| P4b Tasks 14–15 (sitting 9) | 2 | 18 | 9.0 |
| P4b Task 16 (sitting 10) | 1 | 22 | 22.0 |
| **P4b, total** | **16** | **140** | **8.8** |
| P4c Task 1 (sitting 1) | 1 | 13 | 13.0 |
| P4c Task 2 (sitting 2) | 1 | 4 | 4.0 |
| P4c Tasks 3–4 (sitting 3) | 2 | 7 | 3.5 |
| P4c Task 5 (sitting 4) | 1 | 6 | 6.0 |
| P4c Tasks 6–7 (sitting 5) | 2 | 9 | 4.5 |
| P4c Tasks 8–9 (sitting 6) | 2 | 10 | 5.0 |
| P4c Task 10 (sitting 7) | 1 | 9 | 9.0 |
| P4c Task 11 (sitting 8) | 1 | 12 | 12.0 |
| **P4c, total** | **11** | **70** | **6.4** |
| P5a Task 1 (sitting 1) | 1 | 9 | 9.0 |
| P5a Tasks 2–3 (sitting 2) | 2 | 16 | 8.0 |
| P5a Tasks 4–5 (sitting 3) | 2 | 15 | 7.5 |
| P5a Task 6 (sitting 4) | 1 | 7 | 7.0 |
| P5a Task 7 (sitting 5) | 1 | 4 | 4.0 |
| P5a Tasks 8–9 (sitting 6) | 2 | 13 | 6.5 |
| P5a Tasks 10–11 (sitting 7) | 2 | 18 | 9.0 |
| P5a Task 12 (sitting 8) | 1 | 15 | 15.0 |
| P5a Task 13 (sitting 9) | 1 | 18 | 18.0 |
| P5a Task 14 (sitting 10) | 1 | 10 | 10.0 |
| P5a Tasks 15–16 (sitting 11) | 2 | 13 | 6.5 |
| P5a Task 17 (sitting 12, the acceptance) | 1 | 8 | 8.0 |
| **P5a, total** | **17** | **146** | **8.6** |
| P5b Task 1 (sitting 1) | 1 | 11 | 11.0 |
| P5b Tasks 2–3 (sitting 2) | 2 | 14 | 7.0 |
| P5b Tasks 4–5 (sitting 3) | 2 | 15 | 7.5 |
| P5b Task 6 (sitting 4) | 1 | 10 | 10.0 |
| P5b Task 7 (sitting 5) | 1 | 12 | 12.0 |
| P5b Tasks 8–9 (sitting 6) | 2 | 12 | 6.0 |
| P5b Tasks 10–11 (sitting 7) | 2 | 15 | 7.5 |
| P5b Task 12 (sitting 8) | 1 | 16 | 16.0 |
| P5b Task 13 (sitting 9, the acceptance) | 1 | 11 | 11.0 |
| **P5b, total** | **13** | **116** | **8.9** |
| P5c Task 1 (sitting 1) | 1 | 19 | 19.0 |
| P5c Tasks 2–3 (sitting 2) | 2 | 10 | 5.0 |
| P5c Task 4 (sitting 3) | 1 | 9 | 9.0 |
| P5c Tasks 5–6 (sitting 4) | 2 | 9 | 4.5 |
| P5c Tasks 7–8 (sitting 5) | 2 | 13 | 6.5 |
| P5c Tasks 9–10 (sitting 6) | 2 | 12 | 6.0 |
| P5c Task 11 (sitting 7) | 1 | 8 | 8.0 |
| P5c Tasks 12–13 (sitting 8) | 2 | 11 | 5.5 |
| P5c Task 14 (sitting 9, the acceptance) | 1 | 16 | 16.0 |
| **P5c, EXECUTED** | **14 of 14** | **107** | **7.6** |
| P6a Task 1 (sitting 1, the measurements) | 1 | 15 | 15.0 |
| P6a Tasks 2–3 (sitting 2, the second listener) | 2 | 12 | 6.0 |
| P6a Task 4 (sitting 3, the production route on the public listener) | 1 | 11 | 11.0 |
| P6a Tasks 5–6 (sitting 4, migration 0019 and the two external records) | 2 | 21 | 10.5 |
| P6a Task 7 (sitting 5, the gate that blocks) | 1 | 14 | 14.0 |
| P6a Tasks 8–9 (sitting 6, step-up re-authentication) | 2 | 19 | 9.5 |
| P6a Tasks 10–11 (sitting 7, the approval and its diff snapshot) | 2 | 15 | 7.5 |
| P6a Tasks 12–13 (sitting 8, the Reviewer seam and §7's last production clause) | 2 | 17 | 8.5 |
| P6a Tasks 14–15 (sitting 9, the rehearsal and the first production deploy) | 2 | 18 | 9.0 |
| P6a Tasks 16–18 (sitting 10, gate integrity and both console screens) | 3 | 27 | 9.0 |
| P6a Task 19 (sitting 11, the acceptance) | 1 | 17 | 17.0 |
| **P6a, EXECUTED** | **19 of 19** | **186** | **9.8** |
| P6b Task 1 (sitting 1, the measurements) | 1 | 18 | 18.0 |
| P6b Tasks 2–3 (sitting 2, the person-only class and the sensitive diff over frozen releases) | 2 | 18 | 9.0 |
| P6b Tasks 4, 5 and 5a (sitting 3, an app has launched, D9.2's second half, and the egress proxy that follows its release) | 3 | 17 | 5.7 |
| P6b Task 6 (sitting 4, the gate for a launched app) | 1 | 14 | 14.0 |
| P6b Tasks 7–8 (sitting 5, the IAM change request and the security-aware summary) | 2 | 13 | 6.5 |
| P6b Tasks 9–10 (sitting 6, the stored preview and the screen that reads it first) | 2 | 14 | 7.0 |
| P6b Task 11 (sitting 7, the acceptance) | 1 | 17 | 17.0 |
| **P6b, EXECUTED** | **12 of 12** | **111** | **9.3** |
| P6b's F10, fixed after the plan (its own sitting, 2026-09-24 — P6b's record, *After the plan*) | 1 | 9 | 9.0 |
| D5 driver 2 Task 1 (sitting 1, the measurements) | 1 | 12 | 12.0 |
| D5 driver 2 Tasks 2–3 (sitting 2, the build path behind `SourceDriver` and the App key's custody) | 2 | 20 | 10.0 |
| D5 driver 2 Tasks 4–6 (sitting 3, the fake, its container and the conformance run — real leg included) | 3 | 17 | 5.7 |
| D5 driver 2 Tasks 7–8 (sitting 4, the GitHub driver and its wiring — and one fix of its own, `c47bdf0`) | 2 | 19 | 9.5 |
| D5 driver 2 Tasks 9–10 (sitting 5, webhooks and enforced-private) | 2 | 16 | 8.0 |
| D5 driver 2 Tasks 11–12 (sitting 6, push-time secret scanning, `main` protected and the repository link) | 2 | 18 | 9.0 |
| D5 driver 2 Tasks 13–14 (sitting 7, P6b's inherited findings — the summary as structured output, and the console — clicked) | 2 | 17 | 8.5 |
| D5 driver 2 Task 15 (sitting 8, the acceptance — `make demo-github`, the plan's final review and its fix pass, the real conformance leg, clicked on both drivers) | 1 | 20 | 20.0 |
| **D5 driver 2, EXECUTED** | **15 of 15** | **139** | **9.3** |
| Authoring API Task 1 (sitting 1, the measurements) | 1 | 18 | 18.0 |
| Authoring API Tasks 2–3 (sitting 2, F7 measured and not adopted; the write primitive rebuilt with git plumbing) | 2 | 15 | 7.5 |
| Authoring API Tasks 4–5 (sitting 3, the read primitives on both drivers, and reading over the API) | 2 | 12 | 6.0 |
| Authoring API Tasks 6–7 (sitting 4, committing over the API — a secret in a commit's message included — and builds of the right spec) | 2 | 18 | 9.0 |
| Authoring API Task 8 (sitting 5, app secret values — the idempotency record's unkeyed hash and a plaintext token found beside it) | 1 | 22 | 22.0 |
| Authoring API Task 9 (sitting 6, the reference completed — a plan name on the wire, a false published claim, and a per-user AI budget applied to nothing) | 1 | 13 | 13.0 |
| Authoring API Task 10 (sitting 7, the console's Code and Secrets screens — a mock that answered one file under another's name, and three screen defects found only by clicking) | 1 | 9 | 9.0 |
| Authoring API Task 11 (sitting 8, the guides served and the HTML reference — a networked add that moved a control-plane resolution, and three guide sentences the document contradicted, caught only by reading; and after its close, the documentation as one page opened from disk) | 1 | 11 | 11.0 |
| Authoring API Task 12 (sitting 9, what the D5 plan handed over, a mint's secret in no idempotency record, and Spec action 4 — a PUID sweep that found four of six, the PUID inputs a type-level control, and a control green because an earlier layer refused first) | 1 | 16 | 16.0 |
| Authoring API Task 13 (sitting 10, the acceptance — `make demo-authoring` on both drivers, a cold reader, the clicked half, and the plan's whole-branch review: a landed commit answered 5xx and unrecorded, one idempotency key replaying another resource's answer, a CWL app signing nobody in without `express.urlencoded`, and a Code screen that said main had moved to the older commit) | 1 | 25 | 25.0 |
| **Authoring API, EXECUTED** | **13 of 13** | **159** | **12.2** |
| Front-end enablement Task 1 (sitting 1, the measurements — run at Rich's instruction before his review: Docker's `tail` counts 16 KiB entries, stamps per entry, an unlisted ACS answered at index 0, `git diff` has no `--pathspec-from-file`, and two probe defects that would have read wrongly) | 1 | 20 | 20.0 |
| Front-end enablement Tasks 2–3 (sitting 2, recent output end to end — a demuxer that decoded each frame alone, cut-then-redact half-showing a secret, the matrix's staging instance retired by its own deploy rows; and the whole-branch review's Critical: a key printed line by line redacted line by line, its body readable through the new route while its Incident hid it — plus a removed instance answering 200 with no lines) | 2 | 16 | 8.0 |
| Front-end enablement Task 4 (sitting 3, binary files — the plan's own byte-scanner overflowing the stack at 2 MiB, a refinement that could not see `encoding`, four published text-only sentences; and the whole-branch review's three Importants: a PDF-headed `manifest.yaml` and a PDF-headed `<script>` page each committed `201` — a media type is a byte prefix — and the scan's unnamed blind spots; plus a pre-existing quadratic `scanText`, measured and handed to Task 5) | 1 | 14 | 14.0 |
| Front-end enablement Task 5 (sitting 4, what the authoring API handed over — `[S3]`'s quadratic line found in the redactor's three rules and `trimCut`'s tail too, an UNAUTHENTICATED logout inflated with no bound before its signature, oracles whose first generators matched nothing; and the whole-branch review's Critical: node-saml reads a `SAMLRequest` beside the bounded response, so the bound was bypassed — plus a close-out ruling that no Docker case ran the fix, when one does, and a miscounted hand-off) | 1 | 16 | 16.0 |
| Front-end enablement Tasks 6–7 (sitting 5, a project's name and people by CWL login — a unique login written on every sign-in locking out the new holder of a reassigned login (a `500`, measured), a missing `uid` that would have erased one, an event field whose name meant the opposite of every other event's, a generated migration that fails on a populated table, two controls that could not fail as written; the whole-branch review's two Importants — a login miss whose hint loops an agent, the only owner able to demote themselves — and two re-graded minors; and `make verify`'s audit probe reading its own failed seed as an editable audit log — plus a hand-off line pointer Prettier moved) | 2 | 17 | 8.5 |
| Front-end enablement Task 8 (sitting 6, the `app` origin — the plan's own sign-out rule unworkable (a LogoutRequest's ID sits in the asking origin's client, and the IdP answers at the console's), a control green before the feature, an IdP-begun sign-out that never reaches `app`, a copied site's misleading comments, a test pinned to the old single origin, a stale roadmap heading, two machine traps (the host's resolver cache; a Docker file rebuilding `dist/` under a control), a front-end claim only partly true; the whole-branch review's Important — `make verify`'s `app` check passing any `502` — a re-graded Minor (the session cookie's `Secure` unheld), and two settings and one UBC claim documented wrongly — and, found by the close's first full run, the task's own refactor hiding two error codes from the registry's gate) | 1 | 14 | 14.0 |
| Front-end enablement Tasks 9–10, with FE-23 and FE-1 (sitting 7, agent and intake keys — FE-23's spend unreadable by alias (`/key/info` takes the key the platform never holds), the plan's `personSpend` refusing every person's first session (a `404` user), a key able to outlive the signed-in session that asked, the start's answer re-caching the pre-start month, a cap floored to four places refusing the plan's own `$0.00002` as a spent month (the Docker tier's), the orphan script's string date comparison, a signature the plan's own snippet contradicted, the intake lock's control unable to fail against an instant fake, the whole-branch review's Important — a token revoked while its session was starting leaving a working key — and two of the session's own: unit Vitest beside the Docker tier, and a control that silently did not run — and `make doctor` reading the faculty front-end's own port as a foreign claim) | 2 | 12 | 6.0 |
| Front-end enablement Task 11 (sitting 8, archive and restore — Decision 27's "a token cannot reach an archived project" false in three race windows (a mint, an agent start and a deploy authorized before the archive and committed after), a switch-off the plan wired where no Caddy client exists, the plan's stale "the fake keeps no routes", boot routing every switched-off name back to a retired instance, a boot-finished teardown with nobody to attribute its events to, Postgres refusing JavaScript's last instant, `project.archived` once per request not per archive, the fake's colliding service ids, the mint's third check now unreachable, an archive that could never finish with AI off, a cacheable `410`, a deploy race that could not see the ORDER, a control turning three red where two were predicted, a control that could not fail (answered by a `FOR UPDATE` test) — and the whole-branch review's two Importants: the gateway's step first, so an "archived" app kept serving through a LiteLLM outage and a restore revived its tokens, and a handle-less instance's key live for ever — and, by the close's post-sweep check, Task 12's text naming a `listProjects` that does not exist) | 1 | 17 | 17.0 |
| Front-end enablement Task 12 (sitting 9, delete — the plan's own `checkSlug` "needs no change" false (a tombstone holds its slug) and its "archive first, whole" a deadlock (the project lock is not re-entrant); driver 2's `destroyRepository` not idempotent; a never-launched project's production SP row (a rehearsal's) that only a delete removes; two lookups by NAME that would have found the tombstone; a deleted project told `PROJECT_ARCHIVED` in the race windows; `[S4]`'s path measured; LiteLLM's `/user/delete` deleting nothing when one listed user is missing; the plan's unnecessary custom migration; a control red for the wrong reason (a `500`'s body) and one that could not fail (GitHub refuses the token first); the registry's gate catching a subclass that hid a code's throw site — and the whole-branch review's four Importants: a launch in flight destroyed by the delete, a boot's false "data kept" event, a queued build's paths in the audit trail, every GitHub `422` read as gone (whose first red did not count); `make verify`'s probe `42P10` against the partial index; and a restore after an interrupted delete, accepted) | 1 | 19 | 19.0 |
| Front-end enablement Task 12a (sitting 9a, the capable model — the plan's *"bundled price map prices `openai/*` offline"* half true (`gpt-6-*` is priced only by the list LiteLLM downloads at its own start online); "unpriced" `0`, not `null`; an unknown provider a `500` that SAVES an unfindable row; the keyless refusal `500`, not `401`; a relayed *"sol in both price lists"* false; RUNBOOK's `set -a` putting `OPENAI_API_KEY` and `MANIFEST_APP_PASSWORD` in every git/docker child; `api DELETE`'s bodyless `400`; the review's three Importants — an offline LiteLLM restart serving the model at $0, a repoint typo deleting the working model with a wrong diagnosis, a failed boot removing the shared model — and `MANIFEST_REHEARSAL_PASSWORD` unscrubbed; LiteLLM falling back without checking a key's models; a control red one assertion early) | 1 | 13 | 13.0 |
| Front-end enablement Task 12b (sitting 9b, the capable model's fallback — the plan's interface unable to say whether the capable model exists after a refused repoint, its Files list missing the admin transport's DELETE and the nine test clients it reaches, the fake LiteLLM's status-0 failure not an outage, 9a's Docker count one short and its sweep leaving Spec action 8 "awaiting him", four controls or predictions that misfired first; and the whole-branch review's Important: the new Docker cases able to chat beside the owner's real OpenAI model — plus, measured for it, the router following a fallback's own fallbacks; and two defects in its own §7e caught by the post-sweep check) | 1 | 15 | 15.0 |
| Front-end enablement Task 13, with FE-24's code, FE-17, FE-18, FE-26 and FE-27 (sitting 10, the console and the mock — a console `<p>` holding lists since P5c that only the browser's console reported, four wordings and a hard-coded mock port found by clicking, three mock answers lying outside FE-27's list (an unknown pending action answered as confirmed, one approval preview for every id, a sandbox deploy answering staging's instance), four statements still saying staging output was readable, the mock's parameter properties refusing Node's type stripping, my own staging test assuming a hint, a member add needing step-up the plan did not name, a platform hint wrong for a demotion, the Chrome extension's reference clicks not reaching React, 9b's sweep leaving the roadmap saying 9b was next; and the whole-branch review's two Importants — a restore promised to keep what a half-finished delete destroyed, and a mock state the platform cannot produce — and its own misplaced comments; and one defect in its own §7e caught by the post-sweep check) | 1 | 19 | 19.0 |
| Front-end enablement Task 14, with Spec action 9 (sitting 11, the guides — sitting 5's slug-as-name still live in eight published places and in the `SLUG_*` codes themselves, `CSRF_ORIGIN_REFUSED` still naming one origin, an internal finding id in a published description the gate could not see, the plan's own *"conventions: nothing new"* wrong four times over, an example that found the ANSWERED question, two first-draft overclaims; the whole-branch review's Critical — the page's own examples doing what its FE-2 rule forbids, a person's actions written as server code holding the cookie — and Importants: a confidential project's key left live, two capabilities named nowhere, the slug codes; five of the sitting's own sentences re-graded and corrected; a peer's heads-up lost to a handover; `c4e10cc` (FE-37) leaving §8 out of step; the leftover repositories a truncation leaves; and two hand-off defects by the post-sweep check) | 1 | 22 | 22.0 |
| Front-end enablement Task 14a, with Spec action 10 (sitting 11a, the building agent's models — `qwen3.8:27b` measured unable to sit beside `qwen3.5:4b`, the plan's own "at boot under on-premise" too narrow, a session start reading the classification outside its transaction, the fake gateway's `slow()` never slowing a GET, an ordering-dependent race test; the whole-branch review's Importants — the safeguard falling to a manifest the agent's own token lowers, a production deploy raising the floor and ending nothing, the guide's overclaim — and three minors re-graded: a withheld log tail invited into a model, a dropped cause, sleeps in race tests; two heads-ups sent after their commits, two wrong statements to the peer, two wrong predictions, one wrong "finding" caught, and two post-sweep pointer defects) | 1 | 18 | 18.0 |
| Front-end enablement Task 15 (sitting 12, the acceptance — `make demo-frontend` on both drivers, a clicked half and seven negative controls, five of them run by Rich from a script because the classifier refused them to the agent after his yes, one red for the wrong reason first (the edge's public listener broken after a `make up`, seen only by `make verify`); a PDF's key caught by a second layer that answers the wrong code; and the plan's one whole-branch review: `PROJECT_ARCHIVED` declared by none of the 66 operations, the rehearsal skipping FE-36's sweep, a swallowed cause, a stale retirer reaching a new same-slug project, a test due to go red on 2026-11-01; a derived count taken over the wrong range; and P6b's deadlock flake, met again; two post-sweep slips — a count over the wrong range, a pid from memory) | 1 | 27 | 27.0 |
| **Front-end enablement, EXECUTED** | **18 of 18** | **259** | **14.4** |
| Launch path Task 1 (sitting 1, the measurements — and the control plane's FIRST RUN ON REAL GITHUB, in the session that wrote the plan: create, read, commit, build, deploy and delete on the real App; `/key/update` by alias; FE-33 reproduced; every provider error falls back and a `422` answers `200 null`; a trace-id guard proved buildable; UBC's metadata structure recorded) | 1 | 17 | 17.0 |
| Launch path Tasks 2–3 (sitting 2, what real GitHub found, and F26 — the plan's own `repositoryOf` interface not the code's, its F26 test unable to tell an awaited drain from one merely called, a guard's FAIL text that could defeat the guard, a *"a clash never reaches the destroy"* claim with no test, the fix wave's own deep import seen only by the whole suite, and Rich's demo meeting a mock-mode front-end) | 2 | 20 | 10.0 |
| Launch path Tasks 4–5 (sitting 3, FE-38's `createdAt` and contract `1.5.0`, FE-33's stream registry — the plan's own premise false (a failed deploy IS seen, so it lists first), its test files and helpers absent, the host's clock bounding the database's twice (trap 14), **the authorization → registration race window real and held open for good** until a deterministic lock test drove it, `@fastify/websocket` 11.3.0's `app.close()` not waiting for sockets, Review Focus 3's one-second bound asserted by nothing, a cluster-wide lock poll, a thrown `null` aborting every close after it, a vacuous assertion measured unable to fail, and three status documents stating a sitting they say they never state; and, after the close, FE-41 and FE-42 confirmed and the close-out's own table cell) | 2 | 28 | 14.0 |
| Launch path Tasks 6a and 6 (sitting 4, FE-41 and FE-34 — FE-41's premise false (not the starter: real GitHub refuses a repository it made seconds ago, in four shapes, three of them found only by the controller's real checks), the fake's git protocol v0 against github.com's v2, a stale token for a same-slug create, driver 1's laptop path on the wire; Spec action 6 applied and the shared-pages note wrong; the plan's 4xx list against the spec's words, LiteLLM naming six statuses `BadRequestError`, round one's guard keyed on a client-supplied id, a control that could not fail, F8 standing, the Edit tool's inode, Docker's address pools) | 2 | 28 | 14.0 |
| Launch path Task 6b (sitting 4a, FE-42 — the owner and a collaborator may run D21's rehearsal, `launch:rehearse`, person-only; the task's premise false — the rehearsal leaves the UNAPPROVED candidate on production's public listener, found only by the whole-branch review, and the controller's own question to Rich had said *"nothing is public"* — so Spec action 8 re-asks it; nothing held the published person-only lists to the set; the journey offering the rehearsal and the records to an agent; a matrix case passing over a `500`; Docker's address pools again) | 1 | 11 | 11.0 |
| Launch path Tasks 7 and 8 (sitting 5, a session narrowed in place and a removal that removes access — the plan's names drifted and its predicted kept list wrong; its own control (b) unable to fail (`removeMember` returns the last owner, never throws); a session start AND a token mint each able to race a removal into a live credential, the mint's with no remedy at all (found by the task review); the one guard where the two tasks meet untested (found by the whole-branch review); a false `409` its own holds opened; four documents stating the reversed rules; the skill's brief extractor taking 8a with 8; the classifier refusing the orphan apps' removal, which Rich ran) | 2 | 14 | 7.0 |
| Launch path Task 6c (sitting 5b, Spec action 8's (b) and (c) — the plan's route check named a module `launch/` cannot reach, and its own control (d) unable to fail because a racing deploy trips the first guard; a probe that throws and a deploy that throws each able to leave the candidate serving, and a control plane stopped mid-rehearsal leaving it serving for good (the last two found only by the whole-branch review); FE-43's second press running beside the first; the first Docker tier red on a container check that matched the egress proxy; two published sentences and four comments the take-down falsified; a test resting on a race; the boot pass's code before its test, and a control's `git checkout` wiping the uncommitted fix) | 1 | 15 | 15.0 |
| Launch path Task 8a (sitting 5a, FE-39 — only faculty build: the plan's own wide-red count measuring fixtures that could not go red (19 red in 9 files, all a student ADDED through the route); its *"no token path"* false for `addMember` (a confirmed retry reaches the handler); a role change for a member who stopped being faculty unspecified; `unrelated_user` and the matrix's student collaborator; the test IdP's single values; the mock's student `MEMBER`; the Docker tier started before the two Docker files the plan named were changed (one predicted red); a removal racing a role change RE-ADDING a person who may not build (found only by the whole-branch review); a published example, a hint and the external track each saying the wrong thing; Decision 30 held only in the predicate; a container count stated to Rich uncounted) | 1 | 15 | 15.0 |
| Launch path Task 9 (sitting 6 — the three clocks' records: the plan's two test files absent and its migration number taken; its own test contradicting its own formatter, and its snippet's day refused by its own rule; `LaunchRecordError` 400-only; a build fixture calling a row registered by its state; control (c) unable to fail had the submission asked the machine too; a test asserting the invariant the task changes; the mock's types broken by required fields; two test defects of my own; two rulings (the assessment's draft, what `submitted_at` means); then the whole-branch review: every submission check-then-act (two deterministic lock tests), impossible days stored rolled over, production never checking the assessment (the spec's words wider than `[S9]`), Review Focus 1's checklist half owned by no task, the mock out of UBC's order, a published description made false, a build test green for the wrong reason, an administrator erasing the owner's reference, invented examples; a fix-pass script that stopped half-way; the front-end's window mid-implementation) | 1 | 24 | 24.0 |
| Launch path Task 10 (sitting 7 — D19's registration package: the plan's Step 3 contradicting its own `[M6]` measurement; its interface handing `launch/` the private key; the unit tier's CWL fake registering one shared keypair, so the plan's certificate test could not fail; the PIA number missing from the plan's package; an unmapped `500` for a CWL app asking for no attribute; the plan's control (d) predicting green a test its own fixture turns red; every launch example lacking the new field; the docs gate reading a fingerprint's `F0` as a finding number; a re-draft that would have overwritten what UBC registered; and the whole-branch review's three — an unlocked keypair mint that could store a certificate the app never signs with, a package SENT without the PIA number, a submission not tied to the draft read — plus an order-dependent records test, a guides gate reading a field as an operation, and my own deep import caught only by the full suite) | 1 | 19 | 19.0 |
| Launch path Task 11 (sitting 8 — D19's privacy-assessment draft: the plan's retention gap unreachable, because the schema DEFAULTS `retention_days`, so the draft would have stated 365 days as the owner's choice; the design's backups not built (`snapshotService` throws), so no backup is claimed; the plan's one `driver` input really two, its draft with no `warnings` and its renderer unable to name the app; my own authz-row prediction wrong (the matrix runs one fixture in order); two published examples implying a draft they lacked; two controls red by another path or count; and the whole-branch review's — a retention stated that nothing enforces, a classification default stated as the manifest's, the driver-2 path held by no route test, a draft never compared with what launches, environment sentences claiming deletion nothing does, Manifest's own Incident logs left out, the YAML read at the wrong commit, an example naming the fake driver — plus two of the faculty front-end's, relayed: a token's stream closed before the archive's event, and archive's step-up message naming delete) | 1 | 19 | 19.0 |
| Launch path Task 12 (sitting 9 — FE-25's sign-off request and §26's queue: the plan's *"`201` … or `200`"* inexpressible (one success status per operation); its `openRequestFor` placed where it would be an import cycle; a rejected release with no refusal (`RELEASE_REJECTED`); its own `change_requested_from` control unable to reach the queue (the CHECK answers first); a control red 14 by the strict event schema before the tests' own assertions spoke; a prediction one red too many (one fragment read twice); `withRollback` aborting on the first refused statement; the shell's `ls`; `[S9]`/`[S10]` already Rich's labels; the gate's words naming the administrator's errand as the owner's; and the whole-branch review's — a closed request re-opening with its first date (ruled: re-open is the rule), an archived project's unactionable items holding the queue's headline, a published remedy sending an asker to deploy, a sentence naming nobody, two untrue comments, a name never told from a slug; and the faculty front-end's FE-46 and FE-47 (with FE-5), relayed at the close and CONFIRMED by Rich the same evening — the owner sends to LTIC, not to UBC; an owner cannot ask for a new sign-in detail after launch) | 1 | 18 | 18.0 |
| Launch path Tasks 13–14 (sitting 10 — the console and the mock, the guides and Rich's published-text pass: no DOM tier for the plan's `*.test.tsx`; the mock's ACS a path the platform never derives, a fixture no table checked, and its launch operations answering another project's example; three screen defects found clicking — a registered record "waiting 25 days", a link offering a draft beside a met item, a send that confirmed nothing; a control predicted one red turning two; the default production deploy's known lie named; 442 references where 101 were measured; the widened pattern reading a fingerprint's hex as a decision; a slug called a name; `prettier` after `docs:write`; three rules held by nothing — Launching's token lists, the checklist's new words, the mock's text; a mock edit made before its promised HOLD; ~70 runtime messages named out of scope; and the whole-branch review's — Launching wrong about what staging is drawn from and who says a record was sent, the pattern blind to `D21:`, the mock lying in its new stages twice, a regression of mine in the admin form, a remedy a revoked token cannot use, a meaning naming the wrong harm, `[S8]`'s archive wording undone, a failure hidden) | 2 | 31 | 15.5 |
| Launch path Task 15 (sitting 12, the acceptance — `make demo-launch` on both drivers, green three times each, its controls, the real leg, Rich's clicked launch and the plan's one whole-branch review: a restarted control plane DEADLOCKED AT BOOT with ten or more environments (the retire passes' locks and their queries on one pool); `make demo-journey` red since sitting 5a with nobody running it; a lapsed registration sent again reading registered — and the session's own first fix for it wrong, caught by the review; the lock pool still wedged by NESTED holders; step 10's order unable to tell `createdAt` from `lastSeenAt` (a control that stayed green); the task's written step 1 unrunnable as built; a person's create over an orphan repository told of a race that did not happen) | 1 | 7 | 7.0 |
| **Launch path, EXECUTED** | **19 of 19** | **266** | **14.0** |
| Faculty-ready Task 1 (sitting 1, the measurements — loopback `http` holds a `__Host-` cookie; a header hook skipped by an earlier hook's throw; a streamed `422` answered `500`, and the guard that answers `422` both ways; every app stop a 10 s SIGKILL without an init; the console's queue lists `pending_action.*` by name) | 1 | 5 | 5.0 |
| Faculty-ready Tasks 2, 3, 4, 12, 14 (sitting 2, the envelope sitting, contract `1.6.0` — two task snippets that did not match their files; Task 3's table corrected by `[M2]` and a wrong token prefix; a test whose premise the feature ended; a control that went red wider than predicted (a fail-closed parse); no console component harness; and the fresh review's five, re-graded: F7's own cost (a failed driver-1 create blocked its slug for ever), the fixture still offered in two hints, the stream's 426 bypassing `sendRefusal`, a served guide naming the minter, an overstated guide sentence; a deep import the suite found; a TDD slip redone) | 5 | 12 | 2.4 |
| Faculty-ready Task 5 (sitting 3, FE-28's `__Host-` cookies, unattended — the plan's control (c) resting on a browser model that did not exist (built: `browserKeeps`); a Docker file's https leg that does not exist; Step 6's restart of 7100 REFUSED by the classifier (a script for Rich); the fresh review's R1 — a client calling 7100 directly signed out, which the plan's own answer to the front-end had asked for; Decision 8 reaching the ambiguity check; a control red wider than predicted; the contract's dist stale to every non-Vitest consumer) | 1 | 7 | 7.0 |
| Faculty-ready Tasks 6, 8, 13 (sitting 4, F8's `422`, `Init: true`, FE-52/FE-49, unattended — LiteLLM chaining an iterator hook only from a class's own `__dict__`; Task 6's control producing Review Focus 5's exact false success; the plan's archive row answering `PROJECT_ARCHIVED`; the authz contract's questions asked by the token its revoke row revokes; a positive control's student refused by *only faculty build*; the driver-1 demos a script for Rich; the stream contract's unreached-types list; the fresh review's I1 — an ask racing its token's end left a question nothing could spend (fixed with `FOR SHARE`) — and M3/M4, published words FE-52 made false; a NOTICE sent after its commit) | 3 | 10 | 3.3 |
| Faculty-ready Task 10 (sitting 6, §26's administrator reason, unattended — the plan's preHandler, which could know neither the project nor the membership (the check moved into `assertCapability`); a header that carries only Latin-1 (a reason percent-decoded); three demos where the operator acts on the instructor's app; the authz table's member administrator and its throwaways; four rehearsal tests; a control restored by `git checkout` of an uncommitted file; the fresh review's I1 — shared work stamping the triggering request's actor — and I3 — `actor` blind to a token — fixed, its I2 — an administrator who is a collaborator — Rich's, a proposed spec action; a false guide sentence; the mock's member administrator; the missing operator-line test; and 15 reds only the whole suite found) | 1 | 13 | 13.0 |
| Faculty-ready Tasks 7, 9, 15, 16, 16b (sitting 5, `node:24-alpine`, the IdP store's own role, §26's collaborator, M1 and `member.removed` — doctor's lock check asserting `n >= 1`; the plan's Task 7 control aimed at a blueprint `make demo` does not build; `make seed` with the network on rebuilding and RECREATING the edge, and refreshing the vulnerability database; `node:24-alpine` at 0 Critical where 22 carries 5; the authz table's collaborator-administrator and the console's panel a collaborator-administrator never saw; Task 9's control red for the wrong reason as written; `member.removed` lost after its commit (Task 16b, Rich's word); an event recorded inside the removal DEADLOCKING a racing role change — Task 16's latent race too; and a control that matched nothing after Prettier) | 5 | 11 | 2.2 |
| Faculty-ready Task 17 (sitting 5b, `passport-ubcshib` 0.1.7-rc.1 — the plan's premise that a test held the fixture to the blueprint (none did); an app telling the IdP `UnknownPrincipal` after signing the person out, on the new library's default; the descriptor refusing an exact prerelease; the Docker tier's SLO case blind to the answer; a lockfile regenerated through the mirror naming the mirror's host; and an upstream `passReqToCallback` defect, read) | 1 | 6 | 6.0 |
| Faculty-ready Task 11 (sitting 7, the acceptance — Node 24's main thread named `MainThread` in `/proc`; an `addMember` that answers `201`; the demo's own unguarded check that would have thrown past the removal's; a skeleton read once at boot, so a blueprint control without a restart cannot fail; a control break that did not compile; ORIENTATION's offline step count stale since the launch path's sitting 12; and the whole-branch review's three — the published contract stating Task 10's rule after Task 15, a false lock-order comment, an overclaiming check name) | 1 | 9 | 9.0 |
| UBC AI Gateway Tasks 0–1 (sitting 1, the key scrubbed then uncommented, and the measurements — Task 5 dropped: tools pass on chat completions through both hops; a second key reading another's stored response, at hop 1 and at UBC's gateway (Rich's Phase 3 rule); hop 1 charging the gateway's reported cost and never its pin; UBC's key budget, spend and upstream reaching every caller; Task 4's branch C for a model the gateway does not serve (Rich: accept it); a budget refusal that is `429`, not `400`; an unset or empty key reference sending `OPENAI_API_KEY` on both providers; a boolean reference poisoning LiteLLM's router; a 30 USD key, not 20, that cannot read its own `/key/info`; a gateway-side fallback off-prem; timeouts per attempt with two retries; and four probes of mine broken by their own bodies, and a redactor that let upstream addresses through) | 2 | 18 | 9.0 |
| UBC AI Gateway Tasks 2–4 (sitting 2, the capable model and the gateway's models through UBC's gateway, and F5 — two new config codes that would have moved the published contract (`CONFIG_INVALID` instead); `x-litellm-attempted-fallbacks` `0`, not absent; the timeout read with its retries; a plan control that threw rather than tested; an interface that could not keep the refactor's tests unedited; the boot order out of every unit test's reach; a `[M5]` shape never recorded; a stream's headers no 1.98.0 hook can remove, and a failure that forwards none; a failure's body not covered; four gateway models LiteLLM cannot price; a stub that never streamed; the Docker tier out of address pools at 28 networks) | 3 | 13 | 4.3 |
| UBC AI Gateway Tasks 6, 6a (sitting 3, the acceptance — a STREAM charged by LiteLLM 1.98.0's own count of the visible text, found by the acceptance's comparison with the gateway's own spend, and LiteLLM re-pinned to 1.102.0; one §16 mapping row drifting on it; `OPENAI_API_KEY` still reachable to UBC through a refused direct setting; an allowed fallback writing no line; an explicit reported `$0` charged `$0`; five of Task 6's checks made impossible by earlier measurements; a gateway spend written in batches) | 2 | 7 | 3.5 |
| **UBC AI Gateway, EXECUTED** | **7 of 7** (Task 5 dropped, 6a added) | **38** | **5.4** |
| U1 levels Tasks 0–3 (sitting 1, the spec action applied — E3's last sentence in Rich's 13:53 words — then the seven-name vocabulary, every reader level-safe, the switch and D17's words; two Docker files red whenever 7100 had registered a gateway model, whatever this plan changed; the plan's own diff test unable to pass for a reason that was not levels; two moved expectations its list missed; a control predicted red that stays green because the words canonicalize; a test file the plan named that does not exist; a red that read as `500 INTERNAL`) | 4 | 7 | 1.8 |
| U1 levels Tasks 4–6 (sitting 2, the capable model's level a setting, registration by level and never kept above it, the token rule at `high`, the boot's app-key sweep — four config expectations its list missed; the unit tier not migrating, so a new event's own test read *"current transaction is aborted"*; a control red at two cases where one was predicted; the boot's fallback call failing OPEN at run time with its level dropped, only `tsc` seeing it; Step 1's measurement unable to fail on an absent bound; the plan's test helper unable to run on the fake; the plan's one-line count against its own Decision 8; `make demo-gateway`'s level read from an environment its child never has; and, in the close's first whole-suite run, the plan's own deep imports across the module boundary, a new event type's SIXTH edit (the stream contract's publisher list), and a docs guard Task 5's list missed) | 3 | 11 | 3.7 |
| U1 levels Task 7 (sitting 3, the acceptance — `make demo-levels` on both drivers and from a `make reset` machine; the controls harness reading four correct reds as wrong (a check's name holding its separator); the review's I1 — the capable model's fallback floor failing OPEN on an unreadable level; I2 — every boot reading live app keys in a URL query, kept out of LiteLLM's log only by its own redaction (measured, recorded); a false green in the acceptance's own builder check at `very-high` (measured, fixed); six deferred minors; a header claiming a restore it did not do) | 1 | 11 | 11.0 |
| **U1 levels, EXECUTED** | **8 of 8** | **29** | **3.6** |
| FE-46/47/5 Task 1 (sitting 1, the measurements, `manifest-p1` in the coordinated run — `ADD VALUE` with a `::text` CHECK measured through `drizzle-kit migrate`, which prints nothing on a failure; nodemailer's add offline, 10.0.13 already in the store; FE-55 measured both halves; a field added to an event replayed without it; typecheck seeing 5 of the sites a new state reaches and the record routes' request enums offering `sent`; Fact 26's two tasks landed; the mock's stage allow-list falling back silently; and nothing comparing a COMMIT with the last approved release, Task 2b's premise) | 1 | 19 | 19.0 |
| FE-46/47/5 Tasks 2, 2b and 3 (sitting 2, `manifest-p2` in the coordinated run — contract `1.8.0`: `[M5]` ruled (an event field REQUIRED, a replay said once to lack a later one); a PUID the plan's sentence would have printed; two assertions that no body is stored, against FE-5's own words; the declaration test's control catching the session-only routes; the demo's object check red on its re-use path and its comparison on jsonb's key order; FE-53's demo check unable to tell the question's expiry from the token's; Task 2b's own change unreleasable (an unregistered attribute) and the published text sending people to `sensitiveDiff`; the add with no network; nodemailer folding a CR/LF itself; the codes it carries; `make demo-launch`'s admin grant in the way; two controls whose edits missed Prettier's reflow; and RUNBOOK's plan-model passage stale since the front-end's fix) | 3 | 17 | 5.7 |
| FE-46/47/5 Tasks 4, 5 and 8a (sitting 3, `manifest-p3` in the coordinated run — the team's step: a Task 4 row green before the ids existed; the grid's count right for the wrong reason (`walk()` counting a `TypeError` as a refusal); the database a second witness behind the record route's refusal; a control's scripted edit missing Prettier's reflow a THIRD time; two describes obsolete under Decision 3 and two tests leaning on moves Task 5 removes; the record routes' request enums narrowed; the checklist's and the queue's `sent` words left to Task 6, and the mock's to Task 8b; the examples extended by hand; `admin-grant.sh` allowed; `make demo-launch` green fresh first run on both drivers with five team emails; the console walked headless over raw CDP; the mock's fixtures' `submittedBy` now the administrator) | 3 | 16 | 5.3 |
| FE-46/47/5 Tasks 6, 7 and 8b (sitting 4, `manifest-p4` in the coordinated run — who has it, FE-47 with FE-55, their screens: one unit file turning the next demo fresh; the change leg's `sn` already asked for by the fixture app; four tests and a demo pinning words Decision 21 replaced, the fourth found only by the whole suite; the mock's default stage unable to play a change's send; FE-55's `500` reproduced by its own control and refused typed before anything starts; the leg's reset half missed and fixed; a mock stage's times unstable across requests; sitting 3's walk script failing the gates; a pre-launch change blocking a first launch, left for the review; three demo-launch runs per driver for the change leg; the console walked headless) | 3 | 17 | 5.7 |
| FE-46/47/5 Task 9 (sitting 5, `manifest-p5` in the coordinated run — the acceptance and the clicked half: the whole-branch review's I1 (a change UBC sent back with questions drafted from the candidate and sent as NO change) and I2 (an empty answer `REQUEST_INVALID`; the plan's Review Focus 3 and Task 5 contradicting each other); sitting 4's F16 judged (the words looped; the gate Rich's); m5 (a direct record overwriting an owner's send); the acceptance's own "since the SECOND send" check unable to fail; m9; stale descriptions and an attribute-less CWL example in the knowledge pack; five recorded, not fixed; a control predicted without re-reading sitting 2's F13; reds for the wrong reason (a database CHECK); guards three layers deep; a truncated grep; sitting 4's F8 run through the edge; `make demo-token` driver 1's alone; the review beside the demos; clock estimates ahead of the clock; the staging script's wrong field; the cleanup script deleting an ARCHIVED project's data; the click's change on staging's registration) | 1 | 20 | 20.0 |
| **FE-46/47/5, EXECUTED** | **11 of 11** (2b added; 8 split as 8a and 8b) | **89** | **8.1** |
| A1 Task 1 (sitting 1, the measurements, `manifest-a1-s1` in the second coordinated run — **`[M3]`'s stop FIRED**: a CWL sign-in cannot cross instances, the skeleton's SAML request ids held per process, measured at library level after the app-level form was refused `[Production Reads]`, with a shared-cache positive control; a sign-in across a REDEPLOY broken the same way with one instance; Decision 4 held in a throwaway Caddy, `try_duration` load-bearing, an edge-made `503` with no header; readers, fake-driver sites and an Incident prompt the plan did not name; F16(b)'s Spec action applied) | 1 | 14 | 14.0 |
| A1 Tasks 2, 3 and F16(b) (sitting 2, `manifest-a1-s2` — an app's route dials every instance, `[M2]`'s JSON on the real edge; the header only as true as the dial, so `buildRoute` refuses an upstream not its instance's own alias; the Docker driver left on a set of one with no health policy, and no label carrying the health path; the plan's *"Task 5 lands the deploy's"* upsert impossible — `42P10` on every case; F16(b) built, and its witness built into `make demo-launch`; the mock's new stage; a control's constraint-name row green for Postgres's reason. *This row was missing from sitting 2's close-out; added by sitting 3.*) | 3 | 11 | 3.7 |
| A1 Tasks 4 and 8a, and Spec action A (sitting 3, `manifest-a1-s3` — the classifier refusing the approved spec edit, applied by Rich from a staged script; the driver's set on both drivers; the health path a container label; `destroyInstance` removing a switched-off page and swallowing its failure; the contract's first Docker run red on the tests' own handle vocabulary; three controls red on exactly their cases, one paced; a test-rewrite script that did not skip comments; the SAML request cache in the app's Mongo, its client required, three journey fixtures it would have broken; `[M3]`'s two-process form not fitting the blueprints tier; the skeleton's development error page with a stack trace) | 2 | 14 | 7.0 |
| A1 Task 5 and Spec action B (sitting 4, `manifest-a1-s4` — **added by sitting 5, which found this row missing**: the classifier refusing the approved spec edit AND its commit, applied and committed by Rich from staged scripts, and a shared-page edit after it read as a bypass; `shapeFor`; a deploy of N with a key per member; a failed deploy marking every member `failed` with ONE Incident; `'replacement'` declared, not accepted, until its gate moved; `servingInstanceOf` reading one Route row with no order; a thrown deploy leaving rows `starting`; a stale exact-shape test found only by the whole suite) | 1 | 12 | 12.0 |
| A1 Task 6, the replay's clock order, FE-59 and FE-60 (sitting 5, `manifest-a1-s5` — a replacement through the old injection mapping signed production's people in against the laptop IdP (`LOCAL`, measured red); the watcher in 7100 reading the tests' committed rows, found through the edge and fixed for the unit tier, a rule for the Docker tier; *mid-way* as the lock, not rows a thrown deploy left; stopped staying stopped; one `instance.exited` per exit; the replay by an identity; W2's false claim in three places, not one; a rolled-back transaction freezing the clock the watcher counts by; a rehearsal's production set watched too, for Task 7; eight controls as predicted, the plan's (c) red on one more row than it said) | 1 | 15 | 15.0 |
| A1 Tasks 7 and 8b, the projects list's `500` and the skeleton's error page (sitting 6, `manifest-a1-s6` — the list's `500` red through the route mid-create and fixed in the LIST alone; sitting 5's F12 ruled launched-only, red first; since Task 6 a set's first member not always one that serves, so the fleet, the candidate and the floor read its first HEALTHY member; the fleet's `instances` red twice (its own row, then the representation stripping it); D21's `class` rehearsal green before any change, its control red at the rehearsal's own `500 REHEARSAL_TEARDOWN_FAILED`; `listFleet`'s examples missing the new field, seen only by the mock's validator; the console's words, its first green run ordered wrong; the mock's set of two; the pack's several-copies rule; the error page both ways, the Docker replay red on the development page; my own Docker check red for the wrong reason — Express's production page has a `<pre>` too — found by its control; seven controls as predicted) | 2 | 14 | 7.0 |
| A1 Task 9 (sitting 7, `manifest-a1-s7` — `make demo-capacity`; **added by the gentler test tiers' sitting 1, which found this row missing**, counted with ORIENTATION §6's command over A1's *Sitting 7*) | 1 | 11 | 11.0 |
| A1 Task 10 (sitting 8, `manifest-a1-s8` — the rest of the acceptance, the one whole-branch review and its fix wave `745def2`, Rich's click; **added likewise**, its *Sitting 8* to the end of A1's record) | 1 | 13 | 13.0 |
| **A1, EXECUTED** (added likewise — the arithmetic over its eight rows) | **12** (ten tasks; 8 split as 8a and 8b; F16(b) built as its own) | **104** | **8.7** |
| Gentler test tiers Tasks 1–3 (sitting 1, `manifest-gt-s1` in the second coordinated run — the four baseline runs, the scales utility 3 and background 7; the plan's own control 3 hanging instead of going red; a suite module's three explicit limits the count missed; an in-test budget red at background; twelve burners reading a load of 53–333, not 12) | 3 | 9 | 3.0 |
| Gentler test tiers Tasks 4–6 (sitting 2, `manifest-gt-s2` in the third coordinated run — the plan's own retry-count control unable to redden its give-up case; twelve burners STARVING a utility run (~1 % of a core), so the gate, not a scale, keeps a run out of saturation; the utility scale set from a quiet ratio and 4 red at the gate's edge, 3 → 5; below saturation ~1 load per burner; the plan's slow-list grep listing every file; the scanner's walk unasserted; a SIGKILLed wrapper's sampler looping for ever; three false lines in the sitting's own documents; the Docker tier ~1.3–1.5× slower wrapped) | 3 | 9 | 3.0 |
| Gentler test tiers Task 7 (sitting 3, `manifest-gt-s3` in the third coordinated run — Docker Desktop's *Apply & restart* also applying a pending update, 4.87.0 → 4.95.0, a second variable in the comparison; the tier at 6 CPUs 0.76× its 12-CPU run, but 430 of the 470 s saved in four wait-bound files, so one run a side cannot credit the cap; the cap not lowering a tier run's host load) | 1 | 3 | 3.0 |
| **Gentler test tiers, EXECUTED** (the arithmetic over its three rows) | **7** | **21** | **3.0** |
| P11 Tasks 1 and 2 (sitting 1, `manifest-p11-s1` in the third coordinated run, in its worktree — control (b)'s predicted lint-red green by design (the copied regex exempts every relative specifier; the boundary test resolves it); `scripts/admin-ui.sh` deaf to SIGINT when backgrounded by a non-interactive shell (TERM trapped; Ctrl-C from a terminal works); `make doctor` in a worktree red on three git-ignored files) | 2 | 3 | 1.5 |
| P11 Task 3 (sitting 2, `manifest-p11-s2` in the third coordinated run, in its worktree — four of the demo fleet's planned states unreachable on the platform (a stopped member stays in the set, so `instances: 2`; a replacement retires the whole set it replaced, so four listed; no `node-ts-mongo@0` ever existed; a failed staging reads `failed` only if staging never served); the Fleet's `lastDeployAt` the newest `lastSeenAt`, so Task 9's incident marker cannot fire on a live set; the planned I3 test blind to history, which this sitting's own first table broke; `FleetContext` without the query two reads need; `f.FLEET` listing one environment where the platform lists three) | 1 | 8 | 8.0 |
| P11 Task 4 (sitting 3, `manifest-p11-s3` in the third coordinated run, in its worktree — a new key on a still-current preview is a second decision on the platform, not `APPROVAL_PREVIEW_STALE` (its baseline excludes the release in hand); an administrator's record stamps `submittedAt` now, not at Vancouver noon (the team's submission's); an empty `registeredAttributes` is the schema's `REQUEST_INVALID`, never `LAUNCH_RECORD_INVALID`; Task 3's rename sentence lacked the platform's administrator suffix; an unknown preview id under a fleet release answered in the mock's words) | 1 | 5 | 5.0 |
| P11 Task 5 (sitting 4, `manifest-p11-s4` in the third coordinated run, in its worktree — my own `sed` deleted the wrong `title` (`Fact`'s, not the props'), caught only by `pnpm typecheck` after 159 green tests, with an unused import lint caught; the ported rail draws a *Sign out* no task builds (built: the reference console's `signOut`); the plan's *Interfaces* listed two props no reference reads; a cold load meets three console errors (`/v1/me` `401` twice before the sign-in round trip, `/favicon.ico` `404`)) | 1 | 5 | 5.0 |
| B Task 1 (sitting 1, `manifest-b-s1` in the third coordinated run — the measurements: Spec action D's approved words false, `make seed` building five images (re-worded by Rich, `624deb66`); `OOMKilled` sticky and set on a running container; an app's swap equal to its memory; staging and production resolving the same resources, so the take-down's `HostConfig.Memory` check could not fail; caddy-ratelimit's counters surviving every PATCH; a malformed exemption the admin API's `500`; the journey's `4 × N` set reader; `capacity.ts` exporting nothing; nothing reading `burst`; `pgrep -fl` printing a Vitest's environment into a results file) | 1 | 14 | 14.0 |
| P11 Tasks 6 and 7 (sitting 5, `manifest-p11-s5` in the third coordinated run, in its worktree — the skeleton's routes stripped both queries these tasks need (the filter, and the step-up's `?preview=`); the walk found a decided release opened by its URL drawing nothing (StrictMode's double effect against a once-ref), which no test without a DOM can see, and the *gone* state's body false for that pane; my own screen test's assertion too broad; `tsc` caught a `KeyboardEvent` shape after 197 green tests; the plan's *unavailable* sentence not the port's; the plan's pane union unable to say the step-up or a retry) | 2 | 7 | 3.5 |
| P11 Tasks 8 and 9, and LANDING 2 (sitting 6, `manifest-p11-s6` in the third coordinated run, in its worktree — a record write without the certificate erases it (the platform's upsert writes it as sent); sitting 2's F5 premise was the demo fleet's, not the platform's (only a deploy writes `lastSeenAt`, so `Fleet.lastDeployAt` IS the last deploy — the mock fixed); the boundary test read my own JSX text as an import; my own pane read *"Reading the record…"* for ever on a missing record, and my own test asserted React's attribute order; the fleet's table scrolls sideways at 1440, as the drawing's does; the gentle wrapper needs `vitest` on PATH; a peer's uncommitted file failed the control plane's build and kept 7100 down after the landing) | 2 | 7 | 3.5 |
| B Tasks 2 and 3 (sitting 2, `manifest-b-s2` in the third coordinated run — Docker hands a removed generator's address to the next container at once, so an exemption left behind exempts a stranger; vegeta's `errors` list is per-connection (local ports) and unbounded; Go's timeout words are the only safe match (the error carries the URL, a slug may say *timeout*); a `FROM` argument with no default trips BuildKit's `InvalidDefaultArgInFrom`; the plan's Files differed twice by ruling (no boot binding yet; the route PATCHed as held, not rebuilt); `litellm-orphans.sh` at the open reset two people's and the intake's months; and my own three — a control whose `sed` never matched stayed green, an unquoted `$P` in zsh staged nothing, a scripted edit missed Prettier's reflow) | 2 | 8 | 4.0 |
| B Task 4 (sitting 3, `manifest-b-s3` in the third coordinated run — my own uncommitted test file failed `tsc` in the shared checkout and kept 7100 down for P11's G4; control (e)'s prediction wrong — a skipped read-back read `failed` through the watch's exit count, and only the reason assertion caught it; the `running` row is the exclusion as well as the boot's (control (c) red in four rows, the plan predicted one); a take-down after a failed grant must not redeploy what the grant could not start; no request timeout stated anywhere (ruled 10 s); the plan's one-file Vitest command finds nothing as written; the proof app nowhere near falling over at §24's rates here (p95 12.4 ms); its staging and production both 512 Mi; Spec action B's sweep claim contradicted by the decisions page's l.172; my own two — zsh's `local path=` and a curl flag sent as a body) | 1 | 10 | 10.0 |
| B Task 5 (sitting 4, `manifest-b-s4` in the third coordinated run — Spec action B's read-back refused though its edits were allowed (one retry at Rich's word); its sweep claim wrong (the decisions page's l.172, sitting 3's F9 confirmed); the demo fleet DOES replace after an exit, so `replacing: null` there would have lied; a published remedy citing `(§24)` refused by `docs.test` though `error-codes.ts`'s header says the file may cite; heavy files run directly time out at 5 s and cascade into the next reset — run them through the wrapper; my wait loop counted itself (`pgrep -f 'vites[t]'` in its own command line); another project's Vitest loaded the machine to 37; a new operation always meets the console's and journey's coverage gates, which Task 5's Files name neither; `git commit -- $PATHS` commits nothing in zsh) | 1 | 9 | 9.0 |
| B Tasks 6 and 7 (sitting 5, `manifest-b-s5` in the third coordinated run — the item dated a run by its UTC day, found only by walking the console; my red-first unit runs truncated the walk's app before its delete; the plan's mock stage needs the mock to remember one run; the mock's default answers were a state the platform never answers; Task 6 moved P11's demo fleet, and a required option would have broken its test; the gate's row has no function-level home; my walk script's `'\n'` in a JS template; two control runs refused at exit 75 by the load gate; the vulnerability database refreshed before the tier because its builds crossed 23:32; a new guide example meets the journey's examples gate, which Task 7's Files name not; the example's first case could not fail) | 2 | 11 | 5.5 |
| P11 Tasks 10 and 11 (sitting 7, `manifest-p11-s7` in the third coordinated run, in its worktree — the Fleet's environments carry no id, so Health's Incident fan-out reads each app's environments first; the drawing's Health draws a failed deploy green, which beside *"A deploy failed"* reads as fine; the demo fleet has no agent session, so that table is unwalked; Prettier's first pass on one file was not stable and `format:check` caught it; my own two assertions and an unkeyed list; the plan's level rule stops at staging, ruled so) | 2 | 6 | 3.0 |
| P11 Task 12 and LANDING 3 (sitting 8, `manifest-p11-s8` in the third coordinated run, in its worktree — my first walk clicked Approve while checking it was disabled and hung on a CDP call across the navigation; a TERM to the script waited on the foreground walk; control (a) as written drew *"Nobody is waiting on us."* (the screen's own guard), and (e) as written cannot fail the walk (`filterFromQuery` never reads `NO_FILTER`'s flags); a cascade named the wrong check; the build closes a socket before it opens too; the review's four taken — a certificate expiry recorded the day before in Vancouver (Important), an approval left the queue for up to a minute, an unbounded stop, a check proving the approval by its words alone; my own stray `git add -N .`, no effect) | 1 | 11 | 11.0 |
| B Task 8a (sitting 6, `manifest-b-s6` in the third coordinated run — the demo's read of the edge refused by Caddy's origin check (Node's `fetch`); its own 601-request burst spending its next probe's minute; the edge's and the generator's round robins aligned, one member taking every `/` (a false fail, put to sitting 7's review); the plan's fall-over fixture unable to fall over (eight in flight never reached with `/` a third of the load); a grant of the wrong shape passing the run, caught only by the demo's read-back; a staging deploy let through failing the run, never passing it; the generator killed before the demo's mid-run checks, its *"ask again"* starting a second run; my controls script leaving a broken file in the shared tree ~4 minutes; my edit to that script while it ran; control 5's prediction one red short; `make reset` orphaning the demo's repository on both drivers, cleared by the demo; pass 2⅞ seen three times; `litellm-orphans.sh` calling a reset's empty LiteLLM unreachable) | 1 | 13 | 13.0 |
| B Task 8b (sitting 7, `manifest-b-s7` in the third coordinated run — the review's I1 = F3 (one member handed every `/`, a false fail that blocks a launch) and I2 (a staging deploy under way silently undone), both fixed red-first; two records corrected (Sitting 6's Docker cases that do not exist, F3's arithmetic); `load.docker.test.ts`'s 1 ms case a chance red since sitting 2, shown by A/B; the console's preview on 7104 stopped under another hand; a unit file's rows routed by the next boot; my own three — a `grep` counting its own command line, a scratch config's `minWorkers`, a zsh word-split) | 1 | 8 | 8.0 |
| **B, EXECUTED** (the arithmetic over its seven rows; Task 8 as 8a and 8b) | **9** | **73** | **8.1** |
| P11 Task 13 (sitting 9, `manifest-p11-s9` in the third coordinated run, in the shared checkout — Rich's click found no defect, his one question (a hand-back keeps no reason, the design's A19) a decision for later, not a defect; ORIENTATION §2's table of executed plans missing A1's and the gentler tiers' rows, its count *"NINETEEN"*, two close-outs' sweeps short) | 1 | 1 | 1.0 |
| **P11, EXECUTED** (the arithmetic over its nine rows) | **13** | **53** | **4.1** |
| FE-32 Task 1 (sitting 1, `manifest-fe32-s1` in the fourth coordinated run — the measurements: **`[M3]`'s stop fired** (`E404` for a package the offline mirror never cached AND for a name that cannot exist); the skeleton's `overrides` gone; the base image pulling without a token only while 7100's realm answers; `file:../x` resolving silently to a `link`; `git+https:` as `ENOENT spawn git`; Verdaccio refusing a publish while its uplink is down; `[M2]`'s only possible package refused by the build's scan; npm's 70–90 s of retries; the live mirror refreshing metadata online; Verdaccio pinned by tag only; `# syntax=` refused in `build/context.ts`; Spec action C's §26 words naming A2's absent sentence; three uplink phases overwriting one another's logs) | 1 | 13 | 13.0 |

***P5a's total and every P5b row above were added on 2026-09-18, by P5b sitting 6.** They had
been missing since P5a finished — five consecutive P5b sittings closed out without them, each
believing it had swept, while ORIENTATION §2 said in its own words that this table "has every
plan and sitting". It is the cheapest line in the close-out and the one nobody checked; it is
now P5b sitting 6's F10.*


***That was true on 2026-09-06. As of 2026-09-09 the unrun stack is 17 tasks:
P4a's remaining 1 and P4b's 16.*** Task 14 came in at **8 defects in one task**, the
highest per-task rate measured here — and every one of them was found by a gate rather
than by reading: `tsc` after 508 green tests, a negative control that stayed green, and
a row read back out of the IdP's database after the Docker tier had run. The rate never fell with practice; it rose the
moment the tasks stopped being pure functions, and it kept rising. **P3 finished at
82 defects across 19 tasks — 4.3 per task**, well above the 2.7–2.9 this section
predicted, with its two worst sessions at the end.

The reason is the single most useful thing this project has measured about itself.
**Task 15 was the first task that made the parts built in Tasks 1–12 do anything end
to end**, and it immediately established that *no build in this platform had ever
succeeded*. **Task 17 was the first task that made the CONTROL PLANE drive those
parts**, and it established that *no deploy had ever succeeded either* — through
seven separate defects of one shape: **the test constructed the value correctly and
the running system re-derived it wrongly.** A blueprint directory, a repository path,
an image repository, a port. Every one of those was green in a suite of 74 Docker
tests, because a test hands the driver what it built while the control plane rebuilds
it from a slug.

**The lesson for P4, and it is a scheduling lesson rather than a coding one:
integration is where the false greens sit, so schedule the end-to-end task EARLY and
drive it through the real entry point, not through a harness.** Two further classes
stay invisible to any amount of reading: **six of P2's last 27 were type errors no
test could see**, and **five were test isolation**.

*Rejected:* writing P4 and P5 first, on the argument that plan-writing and execution
want different context and batching them is cheaper per plan. It is — and it is more
expensive overall when the plans are wrong in ways only execution reveals, which is
what the one measurement says happens.

*Cost of changing course back:* structurally nothing. P4's inputs — S2, S3 and P3 —
are all in hand, so it can be written at any point without waiting on anything.

*What executing P1 needed from Rich, and could not do for itself* — **all settled
2026-09-05.** `sudo` cannot prompt from a tool call, so `make host-setup` was
bundled and Rich ran it in his own terminal; the alias, resolver and keychain trust
all landed first time. The **offline** run was likewise his, because disabling Wi-Fi
cuts the agent off too — `scripts/offline-acceptance.sh` exists for exactly that, and
it **passed**: `make up` green with no network, doctor 14/14, verify 33/33. The
**fresh clone on a second machine remains untested** — no second Mac was available,
and it is recorded as a gap in `RUNBOOK.md` rather than claimed. It should be a
machine with Valet installed, because that is the known interesting case.

*What is still Rich's:* `make host-undo` has never been run end to end. It is one
command, and `make host-setup` puts everything straight back.

**Spikes come before plans, including P2.** An earlier version of this section said
to write P2 during step 2 on the grounds that it was spike-independent. That was
wrong in two ways:

- **S1 revises the `Driver` interface.** Its brief lists *"a list of `Driver`
  interface signatures that turned out to be wrong"* under what survives the spike.
  P2 ships that interface, the fake driver and the **contract suite P3 inherits
  unchanged** — building all three on an unvalidated interface is exactly the rework
  the spikes exist to prevent.
- **P1 executes before P2, and P1 needs S7.** So a finished P2 would sit
  unexecutable while S7 ran. Writing it early bought no schedule, only risk.

Roughly the first half of P2 — scaffolding, `spec/`, `blueprints/` and the database
schema — is genuinely settled by §7 and §25 and survives any spike outcome, and was
written first for that reason. **S1 reported on 2026-08-30 and the `Driver` interface
needed no revision**, which validated Tasks 9 and 10's existing sketch rather than
superseding it and unblocked Tasks 11 onward. The plan is now complete
([`2026-08-29-p2-control-plane-spine.md`](./2026-08-29-p2-control-plane-spine.md),
21 tasks).

The point of steps 2–4 is that **no plan ever contains a placeholder standing in
for a spike result.** A step reading *"determine the dnsmasq configuration"* is a
plan failure, not a task.

---

## Six gaps in §17's phasing, and how each is resolved

### 1 — Nothing anywhere covers repository scaffolding

The repo is documentation only. D11 fixes the stack — TypeScript/Node + Fastify,
Postgres, Drizzle, React + Vite — but package manager, test runner, workspace layout
and the machinery that enforces D22's import rule are unspecified, and every plan's
commands depend on all four.

**Resolution:** the decisions below, made once, here. Scaffolding is **Task 1 of
P2**, not its own plan — setup folds into the task whose deliverable needs it.

### 2 — The blueprint straddles 1a and 1b

§17 line 1198 puts *"blueprint-managed build → image digest"* in 1a. Line 1199 puts
the blueprint **and its descriptor** in 1b. Under D13 the Dockerfile comes from the
blueprint, so 1a's builder needs one and the phasing does not say where from.

**Resolution: split the blueprint into machinery and content.**

- **P2 ships the machinery** — the `blueprints/` registry, `blueprint.yaml`
  descriptor parsing, `checkBlueprintCompatibility()`, major-version pinning, and
  **one minimal blueprint** (`fixture-node@1`: a Dockerfile template, a health path,
  no auth, no AI) sufficient for P3 to build something.
- **P4 ships the content** — `node-ts-mongo@1` in full: the auth component, the
  attribute bridge §9 requires, AI wiring, and the knowledge pack.

This follows D30's own argument rather than departing from it: *"a descriptor added
after the fact is a refactor of the builder, the health check, the service catalogue
and the injection contract at once."* Every one of those four lives in P2 or P3, so
the descriptor has to be there with them.

**Spec action:** §17's 1a and 1b rows should be reworded to say machinery and
content rather than both saying "blueprint".

### 3 — Manifest's own login has no home in 1a

§9 (line 528) makes Manifest itself a Service Provider — its own users log in with
CWL, and locally it uses the Manifest IdP like everything else. But the Manifest IdP
lands in 1b, and §17 puts the **authorization contract suite** in 1a. As written,
1a needs a login it cannot have.

**Resolution:** P2 ships the authorization *model* — `User`, `ProjectMember`, roles,
and the contract suite exercising every route as owner, collaborator, unrelated user
and admin — against a **dev-only auth shim**: a local endpoint that mints a session
for a named test user, gated behind an explicit `MANIFEST_DEV_AUTH` flag.

Two safeguards, because a temporary shim is exactly the kind of thing that survives
quietly:

- the service **refuses to start** if `MANIFEST_DEV_AUTH` is set while
  `MANIFEST_ENV` is `staging` or `production`
- **a test asserts that**, in the same style as §8's injection-drift test and §16's
  identity-path regressions

P4 replaces the shim with real CWL against the Manifest IdP, and carries an explicit
task to delete it.

### 4 — S6 is placed too late to shape anything

§17 requires S6 "before Phase 3, and earlier is better." But S6 tests the container
hardening baseline, and §17 also says *all cross-cutting security lands in 1a*. Run
before 1a, S6 has nothing to test; run before Phase 3, its findings arrive after the
code they were meant to shape.

**Resolution:** S6 runs as **P3's acceptance exercise**, against the real Docker
driver with the hardening baseline applied. Its probe matrix becomes the §16
security regression tier, and any probe that reaches is a defect P3 must fix before
it is done — in particular §21 divergence 7, the reachable host gateway, which the
spec itself calls *"the one local divergence that is a real security weakening
rather than a convenience."*

This is the only deliberate departure from §17's spike ordering.

### 5 — The UBC external track has no home in any plan

§17 says to start the proof app's IAM registration and PIA during Phase 1. §19 adds
two more that gate everything: **Manifest's own IAM registration** (it is an SP for
its own CWL login) and a **platform-level PIA for the control plane**. None of it is
software, so no implementation plan will ever contain it — and it has the longest
lead time in the project. C4 is non-negotiable and multi-week by nature.

**Resolution:** a tracked checklist at `docs/external-track.md`, started now,
carrying for each item: what it gates, who at UBC owns it, what Manifest must supply,
when it was raised, and its current state. Five items to open with:

| Item | Gates | Raise |
|---|---|---|
| Proof app IAM registration | Phase 2 ending with a genuinely launchable app | during Phase 1 (§17) |
| Proof app PIA | same | during Phase 1 (§17) |
| Manifest's own IAM registration | deploying the control plane to UBC infrastructure | now |
| Platform-level PIA for the control plane | same | now |
| Access to `authentication.stg.id.ubc.ca` for D21's rehearsal | Phase 2 | before Phase 2 |

Raising the first two during Phase 1 does a second job §17 names: it puts the
documents Manifest generates in front of a real reviewer while they are still cheap
to change, which is the only way to find out whether they are any good.

Two further §19 items — **incident response ownership** and the **independent
security review** — are required before the first public production app and should
be named on the same checklist even though they bite later.

### 6 — Nobody owns the proof app

§16 specifies it, P3 needs it as a fixture, and §17 makes it the app whose external
registration starts in Phase 1. It has no home in the module map.

**Resolution: two artefacts, not one.**

- **`fixtures/fixture-app/`** — P3's build target. Trivial by design: a health
  endpoint and one route that writes to Mongo. No auth, no AI, because P3 has
  neither.
- **`fixtures/proof-app/`** — P4's deliverable and §16's proof app: log in with CWL,
  write a note to its own Mongo, ask the LLM a question, display the answer. Built
  on `node-ts-mongo@1`, so it exercises the blueprint rather than bypassing it.

The proof app is the one that goes to UBC on the external track. Its `manifest.yaml`
is therefore the first real input to P8's registration package and PIA draft, which
is a good reason for it to be honest rather than minimal.

---

## C6 needs rewording

C6 currently reads: *"Existing app-side libraries are unchanged.
`passport-ubcshib` and `ubc-genai-toolkit` are used as-is. Manifest adapts to them,
not the reverse."* §3 says of its constraints: *"These are fixed. Designs that
violate them are wrong."*

**But these libraries are ours.** `passport-ubcshib` is `github.com/ubc/passport-ubcshib`
at 0.1.6; `ubc-genai-toolkit` and `docker-simple-saml` are equally in our hands.
C6 was written as though ownership and immutability were the same thing. They are
not, and the difference is worth several weeks of avoided work.

### What the constraint is actually protecting

Not our inability to edit — the **blast radius**, and the discipline. Six
applications consume `passport-ubcshib` today:

```
tlef-biocbot  0.1.4     tlef-engeai     ^0.1.6
tlef-create   ^0.1.4    tlef-financebot ^0.1.6
tlef-grasp    ^0.1.6    tlef-starter    ^0.1.6
```

**The blast-radius half dissolves on inspection.** A caret range on a `0.x` version
pins to the *minor*: `^0.1.6` resolves to `>=0.1.6 <0.2.0`. So a **0.2.0 release
reaches none of these applications silently.** Manifest's blueprint pins its version
explicitly (the descriptor is the natural place — D30), and the others adopt when
they choose.

**The discipline half survives and is worth keeping.** It is what stops Manifest
quietly becoming the system that dictates how every UBC application does
authentication.

### Proposed wording

> **C6 — Manifest adapts to existing app-side libraries rather than reshaping
> them.** Changes to `passport-ubcshib` and `ubc-genai-toolkit` are permitted only
> where they are strictly safer or more correct **for every consumer**, are released
> under a version Manifest pins, and are **never a prerequisite for Manifest to
> work**.

The final clause is the load-bearing one. If Manifest *requires* a library change,
the design is wrong and should be fixed in Manifest. If a library change makes every
consumer safer, ship it.

### Two changes that clear that bar

1. **`SAML_ENVIRONMENT` should fail closed.** `(process.env.SAML_ENVIRONMENT || 'STAGING')`
   appears at `index.js:120` **and `:307`** — §8 names only the first. An app
   deployed without that variable points at `https://authentication.stg.id.ubc.ca`,
   which is real UBC infrastructure. §8 already calls this out as easy to get wrong
   and §16 carries a regression test for it. Throwing on an unset value is strictly
   safer for all six consumers, not a Manifest convenience.
2. **The attribute mapping gaps.** §9 records that `tlef-starter` carries
   `server/src/components/auth/saml-attributes.ts` *"precisely to bridge that,
   because `passport-ubcshib`'s own mapping has gaps."* Fixing it upstream removes
   the bridge from every consumer, rather than replicating it into the blueprint —
   which is §20's *"the blueprint is a security multiplier"* argument applied one
   level further down.

Both are additive safety work, released as 0.2.0, adopted deliberately.

### What gets *more* important as a result

**§16's injection-contract drift test.** §8 exists because the contract *"was wrong
once, from being written against memory of the libraries rather than against them."*
If those libraries become moving targets, that test is the only thing keeping §8
honest — and it must now assert against a **pinned exact version**, recorded in the
blueprint descriptor, not against whatever is installed.

**Spec actions:** reword C6 in §3; soften §9's risk paragraph and §19's status line
for the SQL metadata source (see spike briefs, S2); note in §2's asset table which
assets are editable-with-discipline rather than fixed.

---

## Toolchain decisions

**These need sign-off.** D11 fixes the stack; these fill the gaps it leaves, and
every plan's commands depend on them.

| | Decision | Why |
|---|---|---|
| **Package manager** | pnpm workspaces | Strict `node_modules` means a package cannot import what it did not declare, which reinforces §5's module boundary rule mechanically rather than by convention. The content-addressed store also makes repeat offline installs cheap, which matters to C1. |
| **Test runner** | Vitest, plus Supertest for route tests | TypeScript-native with no build step, and fast enough that §16's fake-driver tier gives millisecond feedback — the property that makes it "the highest-leverage decision". §16 already names Supertest. |
| **Browser automation** | **none in Phase 1** | §16 is explicit that the CI half of the acceptance tier is *"a script using the same generated client… headless, no browser automation."* Playwright arrives with §15's WCAG gate, not before. |
| **Lint / format** | ESLint flat config + Prettier | D22 requires the import boundary be enforced by **both** a lint rule and a test. A lint rule can be disabled inline; a test that walks the import graph cannot. Ship both. |
| **Migrations** | Drizzle Kit, checked in | Follows D11. §20 needs `events` to be append-only **by grant**, so the migration set owns role grants too, not just tables. |
| **Node** | pinned LTS via `.nvmrc` and `engines` | Reproducibility is C1's bar. The blueprint's base image is pinned separately by digest in its descriptor (D30). |
| **Local orchestration** | Compose for the platform stack; the Docker **Engine API** for workloads | §11's `Driver` is per-instance and idempotent; Compose is file-oriented with the wrong granularity. Using it for workloads would grow a second orchestration layer, which is exactly what D1 exists to prevent. |
| **CI** | GitHub Actions | Not optional infrastructure: §13 makes CI the **only legitimate source of promotable images**, because laptops are arm64 and UBC is x86-64. Configure it early even though it binds at Phase 5. |
| **App-side library versions** | pinned exactly in the blueprint descriptor, never by range | Under the revised C6 these libraries can change, so §8's contract is only meaningful against a stated version. §16's injection-drift test asserts against the pinned one — a caret range would let the contract drift underneath the test that exists to catch drift. |

### Workspace layout

```
manifest/
├── packages/
│   ├── control-plane/        # Fastify service; §5's modules as src/<module>/index.ts
│   │   └── src/{identity,projects,source,spec,blueprints,build,runtime,
│   │             services,routing,secrets,sso,launch,ai,releases,
│   │             observability,api}/
│   ├── contract/             # OpenAPI document + generated TS client (published)
│   ├── mock/                 # manifest-mock
│   ├── console/              # reference console (§22)
│   ├── admin-ui/             # admin console (§26)
│   └── mcp/                  # Phase 3 (§22)
├── blueprints/
│   ├── fixture-node/         # P2: minimal, for P3's builder
│   └── node-ts-mongo/        # P4: descriptor, Dockerfile.tmpl, skeleton, agents/
├── fixtures/
│   ├── fixture-app/          # P3's build target
│   └── proof-app/            # P4's deliverable (§16)
├── infra/                    # Compose, dnsmasq, xcaddy build, seed scripts
├── Makefile
└── docs/
```

**Why the control plane is one package and not fourteen.** §5 requires each module
to have its own public interface and no reach into another's internals. Inside one
package that is an ESLint boundary rule plus deep-import restrictions; as fourteen
packages it is fourteen `package.json` files, fourteen build steps and a dependency
graph to maintain before any of it has earned its keep.

The packages that **are** separate are the ones with a genuine independent consumer:
`contract/` is published to the front-end team, `mock/` runs standalone as one
process, and `console/`, `admin-ui/` and `mcp/` are separate build targets whose
import rule (D22, D31) is then expressible as the cleanest possible statement —
*this package may depend on `contract` and nothing else.*

---

## What is deliberately not being decided yet

- **The UBC target driver** (§19). Kubernetes or RHEL 9 VMs is UBC's decision;
  C2 requires the control plane not to encode either, and Phases 0–4 are not blocked
  on it.
- **Wake-on-request's mechanism** (§11, S4). Genuinely open, and nothing before
  Phase 4 needs it.
- **Whether sandboxes need gVisor or Kata** (§12). Recorded as `isolationLevel`.
  **S6 answered it for staging and production apps — `container` — on 2026-09-07,
  and deliberately did not answer it for SANDBOXES**, because its probes ran
  against a staging app and §11 gives a sandbox `exec`, a wider egress baseline
  and a session-scoped AI key. **S5 owns the sandbox half.** Both halves are now
  recorded in §12 (spec action applied 2026-09-07).
- **Quarantine-on-first-use for dependencies** (§12). v1 picks the allowlist,
  because two mechanisms would be built and neither finished.
- **Anything in §15's hook table.** The hooks are built now because they are cheap
  now; what they unlock is not.
