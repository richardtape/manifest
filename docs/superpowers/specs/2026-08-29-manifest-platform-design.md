# Manifest — Platform Design

**Status:** Approved design, pre-implementation
**Date:** 2026-08-29
**Scope:** The Manifest control plane (the deployment back-end). The faculty-facing
"manifesting" front-end is a separate project and is out of scope here, except for
the API contract it consumes.

**Note on planning scope:** this document is the architecture for Phases 0–5
(§17). It is deliberately larger than one implementation plan. The first
implementation plan covers **Phase 0 (spikes S1–S3 and S7) and Phase 1a (the local
baseline and deploy spine)** only. Phases 1b and 1c get their own plans against this
same architecture, as do the later phases.

---

## 1. Purpose

Manifest is a self-hosted internal developer platform for UBC. It lets a faculty
member describe an application in plain language, have an AI agent build it, and
have it deployed, authenticated, and running on UBC infrastructure — without the
faculty member ever encountering a container, a template, or a terminal.

### Bring your own agent

Manifest's own front-end is **one way in, not the only way**. Everything a faculty
member can do through it — create a project, build, deploy to staging, stream logs,
request production — is available over the public API to any client, including
someone's own coding agent running on their own machine.

For those users the **sandbox is optional**: they already have a machine and an
execution environment, so they need git plus an API. Faculty with no agent get the
sandbox and the console. Same API, same deploy path, same guarantees.

This widens the audience at nearly zero cost — research groups with one graduate
student who codes, central IT, developers who would never open a chat interface but
will happily `git push`. It also reframes what this repo is: **a platform with a
reference front-end, not a front-end with a backend.**

This document specifies the **deployment control plane**: the system that owns
projects, source, builds, releases, approvals, running instances, backing
services, routing, secrets, identity provisioning, and AI credential brokering.

### Success criteria

The platform is real when, **on a MacBook with no cloud dependencies**, a caller
can drive this loop end to end:

> a person logs into the **reference console** (§22) → creates a project → watches
> it provision → builds → deploys to staging → opens the app → logs in with CWL
> inside it → the app writes to its own database → the app asks an LLM a question →
> requests production and sees the launch-readiness gate.

Driven by a human through a UI, not by `curl`. Until that journey is clickable,
nothing has been proven to anyone outside the team.

The laptop proves the **mechanism** of that final step, not a real launch: a
genuine production launch additionally requires a UBC IAM registration and an
approved PIA (C4), neither of which exists on a MacBook. Locally, those
`LaunchReadiness` items are satisfiable by an admin override that is recorded as
such — the gate is exercised, never bypassed silently.

---

## 2. Context and prior art

Existing assets in `~/Developer` that this design builds on or deliberately
supersedes:

| Asset | Relationship to Manifest |
|---|---|
| `tlef-starter` | Source of the first **blueprint**. Already a TS client/server app wired to Mongo, Qdrant, `passport-ubcshib` and the GenAI toolkit, with per-component `AGENTS.md` written for coding agents. |
| `passport-ubcshib` | **Ours, changed only with discipline (C6).** Used as-is by manifested apps; its `LOCAL`/`STAGING`/`PRODUCTION` presets and env var names constrain Manifest's injection contract (§7). Manifest pins an exact version. |
| `docker-simple-saml` | **Read-only reference, not part of the platform.** The **Manifest IdP** is a separate image Manifest builds (`infra/idp/`, §9, §21); S2 measured its SQL metadata source against this repository, and nothing depends on this repository running or existing. |
| `ubc-genai-toolkit` | **Ours, changed only with discipline (C6).** Used as-is by manifested apps; its `openai-compat` provider points at LiteLLM. Manifest pins an exact version. |
| `tlef-ansible` | Describes how UBC deploys today (RHEL 9 VMs, nginx, Let's Encrypt, GitHub webhooks). Informs the eventual VM driver; not a dependency of the MVP. |
| `saml-metadata-generator` | **Its structure, not its code.** It generates UBC-standard SP metadata as a downloadable package — exactly the artifact a UBC IAM registration request requires (§9). Manifest renders that structure with its own values and its own certificate; the tool is a web application, not a library, and not a dependency. |
| `FakeAcademicAPI`, `canvas-bridge` | Future `integrations:` targets. Reserved for post-MVP (§15). |
| `vibonarium`, `vibonarium-old` | Earlier prototype of the same idea, built on Coolify. **Inspiration only.** Coolify has been evaluated and rejected. No code is carried forward. |

---

## 3. Constraints

These are fixed. Designs that violate them are wrong.

- **C1 — Laptop-first, and reproducibly so.** The entire platform — control
  plane, IdP, LLM proxy, registry, package mirror, edge — plus the **faculty-facing
  front-end** must run on one developer laptop. Nothing may be stubbed to achieve
  this. "Offline" means **offline after first setup**: a one-time online `make
  seed` pulls digest-pinned base images, warms the package mirror with the
  blueprint's dependency closure, and pulls the Ollama models; after that the full
  loop runs with the network off. Adding a *new* dependency needs network — a
  stated limitation, not a surprise. The bar is not "it works on one machine" but
  "a new developer reaches a working loop from a clean checkout" (§21).
- **C2 — Infrastructure-agnostic.** The target may be RHEL 9 VMs or a Kubernetes
  cluster; UBC has not decided. The control plane must not encode either.
- **C3 — Faculty never see infrastructure.** No template picking, no resource
  sizing, no YAML authoring by a human. The AI writes the spec; the platform
  interprets it.
- **C4 — Every production app requires its own UBC IAM registration and its own
  Privacy Impact Assessment. Non-negotiable.** IAM registration is reviewed by
  people and runs on its own cadence; no design may assume programmatic SP
  registration with real UBC CWL. A
  production launch is therefore gated on two external, human, multi-week
  processes, and the platform's job is to *drive* them, not merely wait on them
  (D19).
- **C5 — Start small, design for large.** Pilot scale now; no interface may
  foreclose the ~500-app case.
- **C6 — Manifest adapts to existing app-side libraries rather than reshaping
  them.** `passport-ubcshib` and `ubc-genai-toolkit` are UBC's own, so "unchanged"
  is a discipline rather than a fact, and the constraint states the discipline.
  Changes to them are permitted only where they are strictly safer or more correct
  **for every consumer**, are released under a version Manifest **pins exactly**
  (never a range), and are **never a prerequisite for Manifest to work** — if
  Manifest requires a library change, the design is wrong and is fixed in Manifest.
  The discipline is what stops Manifest quietly becoming the system that dictates
  how every UBC application does authentication. The blast radius is smaller than it
  looks: six applications consume `passport-ubcshib` today, all on `0.1.4` or
  `^0.1.6`, and a caret range on a `0.x` version pins to the *minor* — so a `0.2.0`
  release reaches none of them silently, and each adopts deliberately.

---

## 3.5 Threat model

Manifest's constraints (§3) describe what it must do. This section describes what
it must defend against, because one property dominates every design choice here:

> **Manifest's primary security function is to be a blast-radius limiter for code
> that nobody reviewed.**

It is not a deployment system that happens to run AI-written code. It is a
containment system that happens to deploy. Where those two readings disagree, the
second one wins.

### Actors

| Actor | Capability | Principal risk |
|---|---|---|
| **The agent — unreliable, not hostile** | writes and executes code in a sandbox | ships vulnerable code; leaks secrets into logs and repositories |
| **A prompt-injected agent** — in our sandbox *or* a third-party agent on a user's own machine holding a delegated token (§1) | steered by attacker-supplied text that arrived in a PDF, a scraped page, a package README or student work | the sharpest threat in the model: a confused deputy with `exec` or an API token — addressed by D14 and D24 |
| **Curious or malicious faculty** | full control over what the agent is asked to build | tenant escape; lateral movement into UBC systems |
| **A student using a manifested app** | untrusted HTTP input into LLM-written code | other students' data, grades, impersonation |
| **External attacker** | the public production edge | a foothold inside UBC's network |
| **A compromised manifested app** | executes inside UBC, holds a CWL SP private key | assertion abuse, east-west movement |
| **Platform administrator** | approvals, secrets, the whole fleet | insider risk; requires non-repudiation |

### Assets, in rough order of value

1. **Production SP private keys** — one per production app, registered with real
   UBC Shibboleth. Compromise means impersonating that Service Provider to UBC's
   IdP and decrypting assertions about real staff and students. Blast radius is
   one app, but the data is real.
2. The **secrets encryption master key** — unwraps every application secret.
3. **Student and staff personal information** held by manifested apps (FIPPA).
4. **CWL attributes** released to apps.
5. The **control plane** itself — it holds credentials for every driver, registry, IdP and LiteLLM.
6. **Model credentials and budget** — abuse is expensive and attributable to UBC.
7. **The UBC network position** every deployed app occupies.
8. The **Manifest IdP signing key** — high value, but scoped to the sandbox, and to a
   laptop's staging (D6, §21), so its compromise never touches real user identities.
   This is a direct benefit of the C4 constraint.

### Trust boundaries

```
UNTRUSTED  app code, agent-written code, agent context, student input,
           third-party packages
SEMI       faculty owners (authenticated, accountable, not security-competent)
TRUSTED    control plane, drivers, IdP, registry, platform admins
```

The boundary that matters most is the one between an app or sandbox container and
everything in the TRUSTED column. Every control in §12 and §20 exists to keep that
boundary intact even when the code inside is actively hostile.

### Assumptions stated so they can be challenged

- Faculty owners are accountable for their app's data but **cannot assess its
  security**. Platform controls are what make that accountability tenable; this is
  the platform's core value proposition to the Privacy Office, not a caveat.
- Application code is **never reviewed by a human at all** — not at first launch
  either. §13's gate reviews `manifest.yaml`, not code (D9). Every compensating
  control is therefore preventive and containment-based, never review-based. The
  one exception is the blueprint itself (§20), which is reviewed on every change
  precisely because there is only one of it.
- A container is a **weak** boundary against a determined attacker. Sandbox
  isolation strength is recorded, not assumed (§20).

---

## 4. Decision log

| # | Decision | Rationale |
|---|---|---|
| D1 | Manifest owns an execution primitive, **"an instance of a build"**, with three lifetime policies: `build`, `sandbox`, `environment`. | An app's sandbox and its staging runtime are the same object. **An agent works in a room of its own, for one piece of work: it is no environment of the project, and has no address.** Owning it once gives dev/prod parity for free and prevents a second, divergent orchestration layer growing inside the front-end project. |
| D2 | The AI coding agent obtains model access from a scoped, short-lived LiteLLM key, **issued for one agent session and charged to the person the agent works for**. An agent running outside Manifest — the faculty front-end's own, or a person's own — is issued one through the API from Phase 2 (§10); the agent that runs in a **room** reaches the models through a door beside it, which alone holds its key: the key never enters the room (Phase 3). **One key is the platform's to pay for: an *intake* key**, issued to a person in an interactive session before any project exists, so that what they describe can be understood. It calls one model an administrator names and is bounded per person, and no project, no token, and no person's or app's budget is involved (§10). | Keeps provider credentials out of agent-reachable memory entirely, and gives the agent a fast local filesystem for its inner loop. An agent outside Manifest is held to the same bound: what it holds, if it leaks, is a short-lived, spend-capped key to the model routes for one person's work on one project — never a provider credential, and never a Manifest credential (§20). An intake key is held to a tighter bound still: one model, cents and minutes, a few a day per person, and no project at all. It is the platform's cost because understanding what a person asked for is the same work for everyone, and it comes before there is anything to charge (Rich, 2026-09-27). |
| D3 | Backing services are **dedicated containers per app per environment**. | Simpler isolation, and it composes with hibernation: a sleeping app's database sleeps too, so an idle course tool costs nothing. Accepted costs: backup fan-out and version sprawl, both owned centrally by Manifest. |
| D4 | The app→platform contract is a schema-validated **`manifest.yaml` in the repo**. | Versioned with the code, diffable at the approval gate, and expressive enough to state "this app needs Qdrant and CWL with these attributes". |
| D5 | Git access is behind a **provider interface**; driver 1 is local bare repos, driver 2 is a UBC GitHub org. | Satisfies C1: the laptop build needs no GitHub org, no tokens, no webhook tunnel. |
| D6 | **Three identity paths, one per environment.** The Manifest IdP (a SimpleSAMLphp instance Manifest controls) serves **the sandbox** with test users, whom agents and instructors sign in as freely. **Staging and production apps are registered with UBC**: staging with UBC's staging IdP, where real people sign in with a staging CWL, and production with real UBC Shibboleth. There is one registration per app and environment, each a request UBC IAM reviews (§9). The Manifest IdP does not proxy to real CWL and never authenticates a real user. On the laptop, which cannot reach UBC (C1), it serves staging as well (§21). *(Changed 2026-09-27: staging was the Manifest IdP's until Rich decided it is UBC's real staging world.)* | Per C4, which is non-negotiable. A useful side effect: the Manifest IdP's signing key never touches real identities, which removes it from the top of the asset list in §3.5. **Staging is UBC's real staging world, with its IdP and its staging Canvas and academic API (§15), so that real people try an app against the services it will use before it goes live. The sandbox stays the one place where anyone may sign in as a pretend person.** *(A SAML-proxy variant was considered and rejected.)* |
| D7 | Manifest is a **client of LiteLLM's admin API**, not a gateway of its own. | LiteLLM already provides virtual keys, budgets, multi-provider routing and an admin API. Building a second one would be waste. |
| D8 | Virtual keys are minted **per app+environment**, **per agent session** — an agent session's charged to the person it works for — and **per intake session**, which the platform pays for (§10); spend is attributed **per end user** via hashed `ubcEduCwlPuid`. | A looping agent burns its own cap. Per-user attribution answers "which of 300 students spent the budget" and enables fair-share quotas inside a manifested app. |
| D9 | Production approval is **first-launch only**, plus **automatic re-escalation when a sensitive field changes**. | Preserves faculty velocity while closing the "the AI silently rewrote the app" hole. The escalation is free because the diff is computed for the first review anyway. |
| D10 | Control plane is a **desired-state reconciler with pluggable drivers**, but the first implementation is a **straight-line imperative path**. | Learn the domain against real Docker before committing to a loop. The reconciler later *wraps* the straight-line function rather than replacing it. |
| D11 | Stack: **TypeScript/Node + Fastify, Postgres, Drizzle, React+Vite** admin UI. | Team fit, and LiteLLM already requires Postgres — the control plane database adds no new infrastructure dependency. |
| D12 | Edge proxy is **Caddy**, with **separate listeners** for internal (sandbox+staging) and public (production) traffic. | HTTPS on a laptop from Caddy's internal CA (one automated trust-store step, not a manual mkcert dance — §21); JSON admin API instead of templated config. Separate listeners fail closed; IP allowlists fail open and quietly. |
| D13 | **Dockerfiles are blueprint-managed.** Apps cannot supply their own build definition. | Build time is the most privileged moment in the pipeline; an app-supplied Dockerfile is arbitrary RCE on the builder. It also violated the rule in D4/§7 that an app declares *what*, never *how*. Custom Dockerfiles may return later behind rootless BuildKit with a credential-free, network-restricted builder. |
| D14 | **Privileged actions require an interactive human session, whichever client initiates them.** No agent-held credential — Manifest's own or a third party's — carries privileged capability. A sandbox in particular holds no credential able to mutate anything outside itself. | Prompt injection makes any agent a confused deputy: text it reads — a student PDF, a scraped page, a package README — is potential attacker instruction. The property is *not* "our front-end does it", which would make third-party clients second-class by construction and misstate the control. Stated this way it protects against a prompt-injected agent on someone's laptop exactly as it protects against one in our sandbox: one rule, one enforcement point. Generalises Vibonarium's *"the agent suggests, the human clicks, the gateway executes."* |
| D15 | **SAML ACS and SLO URLs are derived by Manifest**, never accepted from the app. `auth.callback` is a path, not a URL. | Registering an SP means directing signed identity assertions at a URL. Free-text ACS is an assertion-phishing primitive reachable from a buggy agent or an injection in the registration path. |
| D16 | **A newly requested CWL attribute requires approval in every environment**, not only production. | Under D6 staging signs in real people, each with a staging CWL, so the harvesting risk first assessed holds there as it does in production, and only the sandbox's test users are free of it. The control is kept in every environment for a second reason as well: in production, `auth.attributes` must be a subset of what UBC IAM actually registered. Catching an attribute change at approval time turns a launch-day login failure into a change request raised weeks earlier. |
| D17 | **`data.classification` constrains which logical models an app may use.** | UBC rates its information in four levels (U1, §7), and the level decides which models may receive it. Very High Risk information, such as health, identity and financial records and passwords, never reaches a model off UBC's own hardware. High Risk information, student personal information among it, reaches a commercial model only when every provider that may answer it keeps none of it: zero data retention, on a UBC determination Rich reported on 2026-10-03 (*"it's been deemed okay as long as ZDR is enabled"*), not yet on the record. Whether that suffices for an app is the Privacy Office's last word (§9). The pre-review design was one YAML line away from sending any of it anywhere by accident. Both fields already existed; linking them is nearly free. |
| D18 | **Egress is default-deny in every environment**, through a forced proxy. | The pre-review design enforced egress only in sandboxes. Production is long-lived, holds real data and sits inside UBC's network — a compromised production app is a better pivot than a 45-minute sandbox. |
| D19 | **Manifest generates and tracks the IAM registration and the PIA as first-class objects**, and blocks production deployment until both are approved. | The platform knows more about the app than its owner does: it can derive the SP metadata, a per-attribute justification, and most of a PIA from the AppSpec. A faculty member should review and sign, not author from nothing. This converts C4 from a blocker into the platform's most valuable service. |
| D20 | **The production SP keypair is long-lived and stable**, generated once at registration; rotation is a tracked IAM change request with an overlap window. Certificate expiry is monitored and alarmed months ahead. | An SP certificate is registered with UBC IAM; rotating it per deploy would break authentication. Conversely an unnoticed expiry silently kills login for a live course application mid-term — an operational hazard that is invisible until it is urgent. |
| D21 | **A pre-production rehearsal against UBC's staging IdP (`authentication.stg.id.ubc.ca`) is part of launch readiness**, not part of the daily build loop. | An app whose first contact with real Shibboleth is production launch day will fail on launch day. **Staging now makes that contact every day**, signing people in against UBC's staging IdP through its own registration (§9). What the rehearsal adds is therefore narrower: it exercises the **production** registration, its attribute release and its certificate before anything is public. Whether that still needs a blocking item once staging is registered is an open question (§19); until it is answered, the rehearsal stays. *(Rationale changed 2026-09-27: it rested on staging using the Manifest IdP.)* |
| D22 | **This repo ships a `console/` — a reference console — as a Phase 1 deliverable.** It is the executable proof that the public API is complete and sufficient, not the product. It imports *only* the generated client from `contract/`, enforced by a lint boundary and a test. | Without it, the faculty journey is undemonstrable until Phase 3, and API gaps surface when the front-end team hits them rather than while they are cheap to fix. The import rule converts "is the API complete?" from an opinion into a build failure. |
| D23 | **The public API is resource-oriented, event-streamed, and agent-framework agnostic** (§22). | These are the constraints that actually preserve front-end flexibility. In particular, no agent SDK type appears anywhere in the API surface: Vibonarium pinned `pi` to `0.79.3` and recorded that SDK's churn as a standing hazard. Manifest exposes sandbox lifecycle, `exec`, file operations and streams as primitives so any harness can drive them. |
| D24 | **Two credential classes.** An *interactive session* (browser, CWL, CSRF, step-up re-auth) can do anything the user can. A *delegated token* (agent, CLI, CI, MCP) is scoped and may **never** carry production promotion, secret read, quota change or member management; requesting one of those creates a **pending action**, saying exactly what it would do and to what, that a human confirms interactively. **Four actions are stricter still — *person-only*: approving a release (§13), recording UBC's IAM registration or Privacy Office assessment, or sending a request for either to the Manifest team (§9), running D21's pre-production rehearsal (§9) or §24's load rehearsal, and archiving or deleting a project (§11).** A delegated token can never be minted holding any of them, and a token that asks is refused outright rather than given a pending action: three of them are records that a named person decided — and a confirmed retry would let the token make that record — and the two rehearsals change what serves past anything a token deploys: D21's puts an unapproved release on production's public listener while its sign-in runs (§20), and §24's grants staging production's capacity, which is a person's decision (D29), and holds staging for its length. *(Added 2026-09-22.)* | This is what makes "bring your own agent" (§1) safe rather than a hole. Note what a delegated token *can* do: read everything about its project, trigger builds, deploy to sandbox and staging, set its app's sandbox and staging secrets, start a model session for its agent, stream logs and events — the entire build loop. Only four things need a human. **A token is scoped to one project and so does not create projects**: a human creates the project in an interactive session and mints the token for it, which is the natural order anyway. *(Reconciled 2026-09-17: this sentence previously listed project creation, which contradicts the scope rule in the decision beside it — a project-scoped token cannot use what it creates. The scope rule wins; an unscoped "creator" token is left to the phase that needs one.)* |
| D25 | **The agent knowledge pack is served over the API**, versioned with its blueprint — not only baked into sandbox images. | A third-party agent on someone's laptop cannot read a file inside a container it never runs. Without this, a BYO agent has no way to learn how to write a valid `manifest.yaml` or wire CWL auth, which is exactly the knowledge that makes an app work on this platform. |
| D26 | **Every app has a permanent canonical hostname. A custom production domain is an addition to it, never a replacement.** | The canonical name is what Manifest controls, what its wildcard certificate covers, and what internal tooling, health checks and the SP `entityID` are pinned to. Letting a vanity domain *replace* it would make the identity registration (§9) a function of a field a faculty member can edit, which is precisely the assertion-phishing shape D15 exists to prevent. Keeping both means a broken or lapsed custom domain degrades to a working app on an ugly URL, rather than to an outage. |
| D27 | **A custom domain on a CWL app must be chosen before its UBC IAM registration is submitted.** Adding or changing one afterwards is an IAM change request, not a platform setting. | The ACS URL is part of what UBC IAM registers (§9, D15), and it must contain the hostname the browser is actually on or the assertion will not be accepted. This is the ordering constraint faculty are most likely to get wrong: choosing a domain is a five-second decision in week one that costs a multi-week change request in week twelve. Manifest therefore asks for the domain *at* registration time rather than offering it as a later convenience. Apps with `auth.provider: none` have no such constraint and may change domain freely. |
| D28 | **A custom domain is verified by DNS before it can be attached**, using a CNAME to the canonical hostname plus a proof-of-control TXT record; certificates are then issued automatically. A certificate upload path exists for departments that cannot CNAME. | Attaching an unverified hostname lets one project claim traffic for a name it does not control. Requiring the CNAME first also means the automated certificate challenge is reachable by construction — traffic already arrives at the edge — so verification and certificate issuance are the same event rather than two failure modes. The upload path is not a loophole: those certificates are tracked with the same expiry alarms as SP certificates (D20), because an unnoticed expiry kills a live course application mid-term. |
| D29 | **Audience size and burstiness are fields on the Project, set by a human, and shape production capacity only.** They are not `manifest.yaml` fields. | Faculty can answer "who is this for" and cannot answer "how many replicas" — that is C3 restated for capacity. Keeping the answer out of `manifest.yaml` matters for a second reason: the file is agent-writable, and capacity costs real money, so an agent that could edit it could silently multiply an app's hardware bill. Under D14 that makes it a human decision by definition. Burstiness is asked separately from headcount because 200 students over a week and 200 students at 10:03 on Tuesday are different engineering problems with the same headcount. |
| D30 | **Each blueprint ships a machine-readable descriptor**, and the control plane hard-codes nothing about any particular language or stack. One blueprint ships in v1. | This is the difference between "we will add more blueprints later" being a folder and being a rewrite. The v1 platform will otherwise grow implicit Node assumptions in the builder, the health-check convention, the service catalogue and the injection contract — none of them written down, all of them load-bearing. A descriptor costs little now because there is exactly one blueprint to describe, and it converts §18's "multi-language auto-detection is a non-goal" from a limitation into a deferred, cheap extension. Not a contradiction of §18: auto-*detection* remains a non-goal; explicit, admin-published blueprints are the mechanism instead. |
| D31 | **Administration is a role on the same public API, not a second API**, and the admin console's primary screen is the queue of things blocked on a human. | A private admin API would drift from the public one and would quietly become the place where capabilities land that faculty clients then cannot have — the exact failure D22's import rule exists to prevent for the console. The queue framing matters more than it sounds: the platform's own design (C4, D9, D14, D19, D24, D27, D29) deliberately routes a specific set of actions through human judgement, so the number of people waiting on an administrator is the platform's central operational metric, not an afterthought on a dashboard. |
| D32 | **A fork inherits the code and the spec, and none of the trust.** No data, no secrets, no SP keypair or IAM registration, no privacy assessment, no custom domain, no audience setting, no prior approval. | Forking is the platform's best answer to forty people building the same rubric tool, so it must be safe enough to encourage. Every item on the not-copied list is specific to a person, a cohort or a purpose: copying an SP keypair would put two applications behind one identity at UBC, and copying an audience setting would silently size a 14-person tool for 900. What *is* inherited is the expensive part — the design, the code, and a privacy draft a reviewer has already accepted for a similar app. |
| D33 | **Code review of app code gets an interface in Phase 2 and implementations later**, shipped as a null implementation whose verdict states that no review was performed. The `LaunchReadiness` item it feeds is non-blocking until a real implementation exists. | D9 accepts that the gate reviews `manifest.yaml` and not code, and containment (§20) is what makes that tolerable — but whatever reviews code eventually has to run inside the build or approval path, work offline (C1), and produce a verdict both the gate and the checklist can read. Retrofitting that path later touches the builder, the approval record and `LaunchReadiness` at once, which is D30's argument applied to a second seam. Shipping it empty is deliberate and so is its honesty: a placeholder that *appeared* to review would be another setting that reads like a control and is not, a class this project has already measured four instances of. The seam changes no risk on its own, and §20's control map says so. |

---

## 5. System boundaries

```
        faculty                                  platform admins
           │                                            │
           ▼                                            ▼
┌────────────────────────────┐          ┌───────────────────────────┐
│  Manifesting front-end     │          │    Manifest Admin UI      │
│  (SEPARATE PROJECT)        │          │    (this repo)            │
│  chat · agent orchestration│          │  fleet · approvals ·      │
└────────────┬───────────────┘          │  quotas · audit           │
             │  REST + WS               └─────────────┬─────────────┘
             │                                        │
┌────────────▼────────────────────────────────────────▼─────────────┐
│                     MANIFEST CONTROL PLANE                        │
│   projects · specs · builds · releases · approvals · instances    │
│   services · routes · secrets · sso · ai-keys · events            │
└───┬──────────┬───────────┬────────────┬─────────────┬─────────────┘
    │          │           │            │             │
┌───▼────┐ ┌───▼──────┐ ┌──▼───────┐ ┌──▼─────┐ ┌─────▼────┐
│ Driver │ │   Git    │ │ Manifest │ │LiteLLM │ │  Caddy   │
│ docker │ │ local /  │ │   IdP    │ │ admin  │ │  edge    │
│ (→k8s) │ │ github   │ │(SSP+SQL) │ │  API   │ │          │
└────────┘ └──────────┘ └──────────┘ └────────┘ └──────────┘
```

**Out of scope for this repo:** chat UI, agent orchestration, project ideation.

**But the front-end is a first-class citizen of the local topology (C1), so this
repo owns the contract it consumes:** an OpenAPI document, a generated and
versioned TypeScript client, and **`manifest-mock`** — a single small process that
serves that contract from fixtures, including scripted WebSocket streams for build
logs, deploy transitions and incidents. A front-end developer runs one process, not
the whole platform. Without this, front-end work is gated on the entire stack being
healthy, which is exactly the fragility C1 exists to prevent.

It also ships a **reference console** (§22) — the minimal faculty-facing client
that makes the journey clickable in Phase 1 and proves the API can carry it.

**In scope, and easily misplaced:** the **agent knowledge pack** — the `AGENTS.md`
and task-skill files that teach an AI to write a valid `manifest.yaml` and wire CWL
auth. These must version alongside the platform contract they describe, so they
ship *inside blueprints*, in this repo.

### Module map

Each is a folder with its own public interface, its own tests, and no reach into
another module's internals.

```
identity/       Manifest's own CWL login, users, roles
projects/       projects, members, quotas, provenance
source/         git provider drivers (local, github)
spec/           manifest.yaml schema, parse, validate, diff, sensitivity
blueprints/     blueprint registry: descriptor, skeleton, Dockerfile, knowledge
                pack, versioning, compatibility checking (§25)
build/          source + spec -> image digest (Dockerfile comes from the blueprint, D13)
runtime/        Driver interface, drivers, instance state machine, reconciler
services/       backing service provisioning + credentials
routing/        hostnames, custom domains + DNS verification, Caddy config,
                listener assignment, certificates (§23)
secrets/        envelope encryption, injection
sso/            Manifest IdP SP registration (the sandbox; staging on a laptop, §21)
launch/         production identity & privacy lifecycle: IamRegistration,
                PrivacyAssessment, LaunchReadiness, registration-package generation
ai/             LiteLLM admin client, key minting, spend
releases/       releases, approvals, promotion
observability/  events, logs, incidents, metrics
api/            HTTP + WS surface
contract/       OpenAPI document + generated TypeScript client (published)
mock/           manifest-mock: fixture server for the same contract
console/        reference console: the faculty-facing proof client (§22)
mcp/            MCP server: Manifest as tools for any agent (Phase 3, §22)
admin-ui/       React admin front-end
```

---

## 6. Domain model

| Entity | Key fields |
|---|---|
| **User** | `id`, `ubc_cwl_puid` (from `ubcEduCwlPuid`), `cwl_login` (from `uid`), `affiliations` (from `eduPersonAffiliation`, as of the person's last sign-in), `email`, `display_name`, `role` (`admin` \| `member`), `agent_monthly_usd` |
| | `agent_monthly_usd` = the person's monthly budget for agent sessions; null is the platform default (§10) |
| **Project** | `id`, `slug`, `name`, `owner_id`, `blueprint_ref`, `starter`, `quota`, `audience`, `visibility`, `published`, `forked_from`, `state` (`active` \| `archived` \| `deleted`), `archived_at`, `deleted_at` |
| | `name` = what people call it — free text, changed by anyone who may change the project; never part of a hostname, an identity registration or anything else §23 derives from the slug |
| | `state` = §11's *Ending an app*: `archived` is switched off and restorable; `deleted` is a tombstone the audit trail keeps, whose slug is free |
| | `starter` = the §25 starter the first commit was seeded from, or null for the skeleton alone; provenance only — a later change to the starter changes no project |
| | `quota` = `{max_cpu, max_memory, max_services, ai_monthly_usd}`; enforced at spec validation (§7) |
| | `audience` = `{scale, burst, justification, set_by, set_at}`; human-set, shapes production capacity only (§24, D29) |
| **ProjectMember** | `project_id`, `user_id`, `role` (`owner` \| `collaborator`) |
| **Blueprint** | `name`, `major_version`, `source_ref`, `default_spec`, `knowledge_pack_path`, `descriptor` |
| | `descriptor` = the parsed `blueprint.yaml` of §25: runtime, capabilities, defaults, schema compatibility, starters (D30) |
| **AppSpec** | `id`, `project_id`, `commit_sha`, `parsed` (jsonb), `schema_version`, `valid`, `errors` |
| **Build** | `id`, `project_id`, `commit_sha`, `appspec_id`, `image_digest`, `status`, `logs_ref`, `scan` |
| | `scan` = §12's scan of the image: scanner, database age and staleness, counts by severity for findings the build introduced with and without a published fix and for the base image's own, and the unfixable findings by id. Every `Release` of the build shows it — this is how unfixable findings are *recorded on the Release* (§12) |
| **Release** | `id`, `project_id`, `build_id`, `appspec_id`, `resolved_config`, `created_by`, `summary` |
| **Environment** | `id`, `project_id`, `kind` (`sandbox` \| `staging` \| `production`), `policy`, `hostname` |
| **Instance** | `id`, `environment_id`, `release_id`, `driver`, `kind` (`web` \| `worker` \| `cron`), `state`, `handle`, `last_seen_at` |
| **ServiceInstance** | `id`, `environment_id`, `type`, `version`, `name`, `handle`, `credentials_secret_id` |
| **Route** | `id`, `instance_id`, `hostname`, `listener` (`internal` \| `public`), `kind` (`canonical` \| `custom`) |
| **Domain** | `id`, `project_id`, `hostname`, `state` (`pending` \| `verified` \| `attached` \| `failed` \| `detached`), `verification_token`, `cert_source` (`acme` \| `uploaded`), `cert_expires_at`, `last_checked_at`, `verified_at` |
| **Secret** | `id`, `project_id`, `environment_kind`, `name`, `ciphertext`, `created_at` |
| **Approval** | `id`, `release_id`, `decision`, `decided_by`, `reason`, `diff_snapshot` |
| **ApprovalRequest** | `id`, `release_id`, `project_id`, `requested_by`, `requested_by_token`, `note`, `created_at` — an owner's request that an administrator sign off the release serving staging. It is answered by an `Approval` and closes when one is recorded or the release stops being the launch candidate; its `note` is shown to administrators and to nobody else |
| **IamRegistration** | `id`, `project_id`, `environment` (`staging` \| `production`), `entity_id`, `acs_url`, `slo_url`, `cert_fingerprint`, `cert_expires_at`, `registered_attributes`, `requested_attributes` (what a change request asks UBC IAM for), `state` (`draft` \| `sent` \| `submitted` \| `active` \| `change_requested` \| `expired`), `sent_from` (`draft` \| `change_requested` \| `expired` \| `active` — while `sent`: the state it was sent from, and where it returns if the team hands it back; `active` is a change asked of a live registration, which the team files as a change request; null otherwise), `change_requested_from` (`submitted` \| `active` — while `change_requested`: whether UBC asked the owner for changes, or a change request was filed with UBC; null otherwise), `external_ticket_ref`, `sent_at`, `sent_by`, `submitted_at`, `submitted_by`, `generated_package` — one per environment that signs people in against UBC. `sent_at` and `sent_by` are the owner's send to the Manifest team; `submitted_at` is the day the team submitted it to UBC IAM, and `submitted_by` the administrator who recorded that |
| **PrivacyAssessment** | `id`, `project_id`, `generated_draft`, `state` (`draft` \| `sent` \| `submitted` \| `approved`), `reviewer`, `approved_at`, `external_ticket_ref` (the PIA number), `sent_at`, `sent_by`, `gap_answers` (each gap's id and the owner's answer, as sent), `submitted_at`, `submitted_by` |
| **LaunchReadiness** | `project_id`, checklist state across IAM registration, PIA, rehearsal, security scan, admin approval |
| **DelegatedToken** | `id`, `user_id`, `project_id`, `name`, `token_hash`, `capabilities` (explicit set; never the privileged four — D24), `expires_at`, `revoked_at`, `last_used_at`, `rate_limit` — the plaintext exists only at minting and is never stored, so `token_hash` is what authenticates a presented token, `name` is what makes one reviewable in a list, and `revoked_at` is how one is ended **before** its expiry. **A token is revoked when its minter is removed from its project**, because it acts for that person there and nowhere else. Revocation is not optional for a credential an agent holds, which is why a delegated token has a server-side record where a Phase 1 session does not (§20) |
| **PendingAction** | `id`, `project_id`, `requested_by_token`, `action`, `payload`, `state` (`pending` \| `confirmed` \| `rejected` \| `expired`), `expires_at`, `resolved_by`, `resolved_at`, `consumed_at` — `expires_at` is what makes the `expired` state reachable rather than decorative, and `consumed_at` records that a confirmation has been **spent**, so confirming grants exactly one retry rather than a standing permission. `consumed_at` is a column and not a fifth state: "confirmed but not yet retried" and "confirmed and used" are one decision at two moments. **`payload` is what was asked, never the request itself**: the method and the concrete path, a hash of the body so a client can match its own request, the operation's summary, and **the specific thing it would act on, taken from the request and never a secret** — for adding or changing a member, the person as the request named them and the role; for removing one, who; for a deploy, which release and which environment. A person asked to confirm reads exactly what the retry would do |
| **AgentSession** | `id`, `project_id`, `user_id` (the person it works for, and is charged to), `instance_id` (the room it runs in — null for an agent outside Manifest), `requested_by_token` (null when a person started it in a session), `litellm_key_id`, `cap_usd`, `expires_at`, `ended_at` — a session outlives neither its `expires_at` nor the credential that started it, and its key is answered once, when it starts, and never stored |
| **IntakeSession** | `id`, `user_id` (the person who started it, who is never charged), `model`, `cap_usd`, `expires_at`, `created_at`, `ended_at`. It has no project and no token: only an interactive session starts one, before a project exists, and it is paid from the platform's intake budget (§10). Its key is answered once and never stored. The row is the record that the key was issued, because there is no project stream to publish on |
| **Event** | `id`, `project_id`, `subject`, `type`, `machine_detail`, `human_message`, `actor_user_id`, `acted_as_admin`, `reason`, `created_at` |
| **RoleChange** | `id`, `user_id`, `from_role`, `to_role`, `actor`, `reason`, `created_at` — append-only by grant, like `Event`; `actor` is text, because the first administrator's grant has no administrator to attribute it to (§20) |
| **Incident** | `id`, `instance_id`, `exit_reason`, `log_tail`, `failed_check`, `diff_since_healthy` |

**Central economy:** `sandbox` is not a separate subsystem. It is an `Environment`
with a short TTL, internal-only routing, and `exec` enabled. One builder, one
scheduler, one binding mechanism serve all three lifetimes.

---

## 7. The `manifest.yaml` contract

**Design rule: the app declares *what*, never *how*.** This single constraint is
what satisfies C3 (faculty see no infrastructure) and C2 (drivers are swappable).

### Schema (v1)

```yaml
manifest: 1                       # required, schema version
name: chem-lab-scheduler          # required, ^[a-z][a-z0-9-]{2,38}$; renameable until
                                  # first production launch, immutable after (§9)
blueprint: node-ts-mongo@2        # required, pins the knowledge pack
description: string               # optional

runtime:
  port: 3000                      # required
  health: /healthz                # default /healthz
  command: null                   # optional entrypoint override
  # NOTE: no `build:` block. The Dockerfile is generated from the blueprint (D13).

resources:                        # defaults inherited from blueprint
  cpu: 0.5
  memory: 512Mi
  pids: 256                       # fork-bomb ceiling
  disk: 2Gi                       # volume + log ceiling

services:                         # may be empty
  - { type: mongo,  version: "7",   name: db }
  - { type: qdrant, version: "1.9", name: vectors }

auth:
  provider: cwl                   # cwl | none (default none)
  attributes: [ubcEduCwlPuid, mail, givenName, sn, eduPersonAffiliation]
  callback: /auth/ubcshib/callback   # PATH only, ^/[A-Za-z0-9/_-]{1,64}$ (D15)
  logout: /auth/logout               # PATH only, same validation

ai:
  models: [default-chat-large, default-chat-onprem]   # logical names only; each approved for high
  budget:
    project_monthly_usd: 50       # omitted, with models declared: the project's AI quota
    per_user_monthly_usd: 2       # validated, NOT enforced, before Phase 4 (§10)

env:
  - { name: COURSE_CODE, value: CHEM_121 }
  - { name: SIS_API_KEY, secret: true }   # value held by Manifest, never in git

egress:
  allow: [api.ubc.ca, registry.npmjs.org]

data:                             # HOOK (§15)
  classification: high            # low | medium | high | very-high (UBC's U1 levels, below); default medium
  retention_days: 365

integrations: []                  # HOOK (§15) — reserved, must be empty in v1
jobs: []                          # HOOK (§15) — reserved, must be empty in v1
checks: []                        # HOOK (§15) — reserved, must be empty in v1

environments:                     # per-environment overrides; resources and env only
  staging:    { resources: { memory: 256Mi } }
  production: { resources: { memory: 1Gi } }
```

### Logical model names

`ai.models` carries **logical** names (`default-chat`, `default-embed`), never
vendor model IDs. Manifest maps them to LiteLLM model groups. An admin repoints
the entire fleet at new on-prem hardware by editing one mapping — no app changes,
no redeploys, no faculty involvement.

**A logical name also fixes whether the model reasons.** A `-reasoning` name is the same model with thinking on; every other chat name has thinking off, pinned in its mapping so that no request can turn it back on. An app chooses reasoning by declaring a `-reasoning` name in `ai.models` — a sensitive field, so on a launched app an administrator sees the choice — never by a request parameter. A request to a `-reasoning` name may carry `reasoning_effort`; where the model behind the name has no levels, every level means *on*. What an app accepts by choosing one: its answer arrives only after the model has finished thinking, the toolkit shows none of the reasoning, and a token limit spent on thinking answers empty.

**The catalogue is held in LiteLLM's database** (`STORE_MODEL_IN_DB`), not in
`config.yaml`. S3 found a config-file deployment cannot be removed through the admin
API at all — `/model/delete` answers `not found in db` — so a file-held catalogue
turns every fleet change into a restart. Repointing a DB-held group takes effect in
about ten seconds with no restart and no client change. Each catalogue entry also
carries its `max_classification` in LiteLLM's `model_info`, which survives
round-trip, so the D17 catalogue below has one source of truth rather than a copy
inside Manifest.

**The control plane reads the catalogue; an app never can.** Manifest reads each entry's
`max_classification` from LiteLLM's `/model/info` with the master key. `/v1/models` — the
only model route an app's key may call (§10) — carries no classification, so an app cannot
check its own, and the gate has to be at validation. Measured on LiteLLM 1.98.0 (2026-09-07):
a chat entry reports `mode: null`, not `"chat"`, so Manifest treats every entry not marked
`embedding` as a chat model — a reader that selected on `"chat"` would find an empty
catalogue.

### Sensitive fields

These seven fields, and only these, trigger re-escalation to approval (D9):

- `services`
- `auth.attributes`
- `egress.allow`
- `resources` (increase only)
- `data.classification`
- `ai.models` — a model change can move personal information to a different
  jurisdiction, which invalidates an approved PIA (§9). `data.classification`
  catches a change to the *claim*, not to where the data actually goes.
- `blueprint` (major version) — under D13 the blueprint **is** the build
  definition, so a major bump changes the Dockerfile, base image and knowledge pack
  in production. Ungated, that is an unreviewed change to every layer beneath the
  app.

The schema and the approval policy are therefore the same object. `spec/` exposes
`isSensitiveDiff(before, after) -> {sensitive: boolean, fields: string[]}`.

### Validation

Rejected at parse time, before any build:
- unknown top-level keys, or non-empty reserved blocks (`integrations`, `jobs`, `checks`)
- a `runtime.build` block of any kind (D13)
- `services[].type` outside the platform catalogue
- `auth.attributes` outside Manifest's attribute whitelist (copied into the schema
  from `passport-ubcshib/ATTRIBUTES.md`, which is prose in a repo Manifest does not
  version; a test asserts the copy has not drifted). Note `uid` is **not** a UBC
  attribute — the identifier is `ubcEduCwlPuid`. Only `ubcEduCwlPuid`, `mail` and
  `eduPersonAffiliation` are pre-authorized by UBC IAM; anything else needs
  justification in the registration request (§9).
- `auth.callback` / `auth.logout` that are not paths matching `^/[A-Za-z0-9/_-]{1,64}$` (D15)
- `ai.models` outside the platform's logical catalogue
- `ai.models` whose catalogue `max_classification` is lower than `data.classification` (D17)
- `ai.models` naming a catalogue entry that has no valid `max_classification` — refused as a
  platform configuration error, never as the manifest's (D17)
- `ai.models` with `ai.budget.project_monthly_usd` set explicitly to `0`: a budget of 0 refuses
  every AI request, so the app would deploy healthy and fail its first question
- `ai.budget.per_user_monthly_usd` above the project's AI quota. The value is validated and
  frozen with the release and **not enforced before Phase 4** (§10) — no single person is
  limited by it yet — so a manifest that sets it is valid, and its validation carries a
  warning saying so.
- resource requests above the project's quota
- `name` differing from the project slug
- for a production release: `auth.attributes` not a subset of the app's
  `IamRegistration.registered_attributes` (§9). Failing here, at build time, turns
  a launch-day login outage into a change request.

**One default is applied by validation rather than by the schema.** When `ai.models` is
non-empty and `ai.budget.project_monthly_usd` is omitted, validation sets it to the project's
`quota.ai_monthly_usd` (§6). The spec Manifest stores — and so every release frozen from it
(§13) — carries that concrete number: an approver sees an amount rather than an absence, and a
later quota change does not silently alter a validated spec. An explicit `0` is refused rather
than defaulted (above).

Schema validation is then followed by a **blueprint compatibility check** against
the pinned blueprint's descriptor — services it cannot bind, auth providers it does
not support, a `manifest:` version it does not understand (§25, D30).

### Data classification: UBC's U1 levels

**`data.classification` names the most sensitive information the app keeps or sends to a model, in the four levels of UBC's
Information Security Standard U1, *Security Classification of UBC Electronic Information and Services* (§2.1), by U1's own
names:**

- `low`: information that would cause minimal harm if disclosed, or may be freely disclosed, such as what is on a public website,
  the work contact details of faculty and staff, or research that is neither personal nor proprietary.
- `medium`: information no law or regulation protects that could still harm UBC or others if released, such as material held
  under a non-disclosure agreement, confidential financial records or proprietary research.
- `high`: information law or regulation protects whose disclosure could cause moderate harm, such as personal information under
  FIPPA: student names, student and employee IDs, grades, full-face photographs and home addresses.
- `very-high`: protected information whose disclosure could cause significant harm: Social Insurance Numbers, government identity
  documents, bank account information, personal health information, passwords and keys, biometric and personally identifiable
  genetic data, and dates of birth.

**An app that keeps any personal information is therefore `high` at least**, because U1 puts FIPPA's personal information there
(§2.1.3). A person's work contact details are not personal information under FIPPA, which is why U1 puts faculty and staff contacts
at Low. An app that declares no level is `medium`. U1 makes the information's steward the one who classifies, and allows a higher
level than its table gives but never a lower one (§4.1). Manifest asks the app's owner to declare the level. It checks the
declaration against the models the app may call (D17), never against the data, which it cannot see, and the privacy assessment
(§9) is where UBC reviews both.

**Manifest's earlier names are aliases, valid forever, each with one fixed meaning: `public` is `low`, `internal` is `medium`,
`confidential` is `very-high`.** An alias never comes to mean anything wider. It is accepted wherever a level is (`manifest.yaml`,
a catalogue entry's `max_classification`, a platform setting) and compared as the level it names, so writing one for the other is
not a change (*Sensitive fields*). The platform answers and documents in U1's names.

### Classification gates model routing (D17)

The platform's logical model catalogue carries a `max_classification` per entry:

```
default-chat-onprem              max_classification: very-high
default-chat                     max_classification: medium     # may route off-prem; its level the administrator's attestation, below
default-chat-onprem-reasoning    max_classification: very-high
default-chat-large               max_classification: (a platform setting, §26 — medium unless set)   # the capable model — a commercial provider, through UBC's AI Gateway or directly, off-prem
default-chat-reasoning           max_classification: medium     # as default-chat
default-embed                    max_classification: medium     # as default-chat
```

**What an entry may be is fixed by everything that may answer it: the vendor behind any gateway, and every model a gateway may fall
back to.** An entry is `very-high` only when everything that may answer it runs on UBC's hardware. It is `high` only when
everything that may answer it either runs on UBC's hardware or keeps none of what it is sent (zero data retention). The platform
can see none of this, and the administrator attests it, for every entry and for whichever provider UBC points a name at. An entry
may carry an alias; it is the level it names.

**A lowered level takes effect, or the entry is withdrawn. The platform never keeps an entry at a level above the one it is now
given.** If the lowered entry cannot be registered, it leaves the catalogue, and its refusal names the setting. At the next boot,
every agent session loses each model its project's level no longer allows, and every running app's key each model the level of the
release it runs no longer allows. A key left with none is revoked, and each loss is an event to the project's people.

**The capable model** is one logical name, `default-chat-large`, for the agent and app work a small model cannot do. Which
model answers it is a platform setting (§26) — a commercial provider's, reached through **UBC's AI Gateway**, a LiteLLM proxy LTIC
runs on UBC infrastructure, or directly where an administrator sets it so — so repointing it changes no app, key or manifest.
Whether information of a given level may reach a provider outside Canada is the Privacy Office's to say (§9). Meanwhile the
platform enforces each name's `max_classification`; the capable model's is a platform setting (§26), given under the rule above.
A `very-high` app's own AI never leaves on-premise hardware.

**The agent that BUILDS an app is governed by a platform setting of its own (§26)**: whether an agent session on a project
whose level is above the capable model's may call the capable model as well as the models D17 allows the project. The answer is
**yes by default**, because writing an app is the work a small model cannot do, and the agent works on the code rather than the
data. Set to D17 alone (its value is `on-premise`, named when only on-premise models stood above the capable model), every such
session gets only the models D17 allows the project. Whenever a project's level, the capable model's level or this setting
withdraws a model from a live agent session, the session is narrowed in place: its key keeps the models the project still allows
and loses the rest at once, the session goes on, and its event says what was withdrawn. A session left with nothing it may use is
ended. The app's own `ai.models` is held to its level either way. **A delegated token is refused staging's and production's
Incident log tails on a project at `high` or above.** The level here is the strictest of the project's and of every release that
has run in that environment. A token is the credential of an agent the platform cannot see (D24), so no administrator has
attested the model it hands those tails to, and they carry real people's input.

**Its fallback is the on-premise model.** A second platform setting (§26) names a catalogue entry — `default-chat-onprem` by
default, which is Ollama on a laptop and UBC's on-premise inference at UBC — that the gateway answers `default-chat-large` with
whenever its provider cannot be reached or fails — a refused connection, a timeout, a rate limit or a server error, the network
off included — and never for a request the provider refused as malformed, which is answered as the provider's refusal so its
caller can correct it. A call the fallback answers is charged at the fallback's price to the same key. The fallback's `max_classification` must be at least the capable model's, and the platform refuses one that is not, because
the gateway falls back without consulting a key's list of models. A more capable model is a repoint of the capable model, never its
fallback.

**UBC's AI Gateway is the platform's upstream provider, not its gateway.** Manifest's own LiteLLM keeps every key it mints, every
budget and every guard (§10, D7), and reaches the AI Gateway with ONE platform credential that only it holds — referenced from its own
environment, never stored with a model, and never kept by the control plane, which removes the AI Gateway's models rather than leave
them without it. Besides the capable model, an administrator may add models the AI Gateway serves to the catalogue under logical names
of their own (§26), each at the `max_classification` the administrator gives it, under the rule above: `very-high` only when
everything that may answer it runs on UBC's hardware, and `high` only when everything that may answer it runs there or keeps none of
what it is sent, the gateway's own fallbacks included, which the platform cannot see and the administrator attests. A model the
platform cannot price is refused, except a `very-high` one, which is charged the on-premise model's synthetic price so budgets bind.
Every such entry needs the network; `default-chat` and the on-premise model a laptop runs stay local, so nothing offline depends on
the AI Gateway (C1).

An app declaring `data.classification: very-high`, or its alias `confidential`, may therefore resolve only to models everything
behind which runs on UBC's hardware, and one declaring `high` only to models everything behind which runs there or keeps none of
what it is sent. This is checked at spec validation, so the failure is a
clear message at build time rather than a privacy incident at runtime.

**An entry with no valid `max_classification` is never defaulted and never resolvable.**
It is left out of the catalogue, and a spec that declares it is refused with an error
naming the platform's configuration — not the manifest — as the cause. Nothing else is
affected: an app that does not declare that model, including every app that declares no
model at all, validates and deploys as normal. A guessed classification could send
personal information off-premise, and refusing the whole catalogue instead stops every
project on the platform over one entry — measured 2026-09-14, when one deleted line made
every project creation fail.

LiteLLM's own request/response logging is a related exposure: those logs contain
prompt content, which is student data. Retention and destination for LiteLLM logs
are a deliberate, documented configuration decision, not a default. **That decision,
made:**

- **The default is off**, verified across 105 spend rows with a canary string —
  nothing reached the database or the container's stdout (S3).
- Manifest pins **`store_prompts_in_spend_logs: false` explicitly in
  `config.yaml`**. The line is load-bearing: when the key is *absent* from the YAML,
  LiteLLM prefers the value the admin UI wrote to the database, so without it one
  click starts retaining student prompts and the config file will not override it.
- Manifest never runs LiteLLM with **`--detailed_debug`**, which writes full prompt
  text to stdout and hence into §14's log pipeline.
- When the flag *is* on, prompts land in `proxy_server_request` and completions in
  `response`. The `messages` column stays `{}` for everything but realtime calls, so
  an auditor checking `messages` alone would wrongly conclude nothing is retained.
- Always retained regardless: `requester_ip_address` and `request_tags` (the
  User-Agent). Small, but part of the retention decision.

---

## 8. Environment injection contract

**Frozen**, documented in every blueprint. Verified against
`passport-ubcshib/index.js` and `tlef-starter/.env.example` — these are the names
the blueprint actually reads.

Two facts about `passport-ubcshib` shape this table, and both are easy to get
wrong:

1. **The library itself reads exactly two environment variables** —
   `SAML_ENVIRONMENT` (read twice in its `index.js`) and `SAML_LOGOUT_URL`; §16's drift
   test checks both, and the fail-open `'STAGING'` default, against the source of the
   PINNED version. Everything else is a *constructor option*. So this is
   **Manifest's contract with the blueprint**, which passes these values into the
   strategy; it is not a set of names the library picks up by itself.
2. **`SAML_ENVIRONMENT` defaults to `'STAGING'`** — at *both* sites, `:120` and
   `:307`. An app deployed without it points at
   `https://authentication.stg.id.ubc.ca`, real UBC infrastructure. Manifest must
   therefore inject it explicitly in **every** environment, and §16's identity-path
   regression test exists to catch exactly this.

   This is a fail-open default, and it is wrong for every consumer of the library,
   not just for Manifest. Making it throw on an unset value is precisely the kind of
   change C6 permits: strictly safer for all six consuming applications, released as
   `0.2.0`, adopted deliberately. Manifest must keep working against the currently
   published version regardless — C6's final clause — so the regression test stays
   either way.

| Variable | Value | Required in |
|---|---|---|
| `MANIFEST_ENV` | `sandbox` \| `staging` \| `production` | all |
| `MANIFEST_APP_URL` | the app's own base URL | all |
| `MANIFEST_PROJECT_SLUG` | project slug | all |
| `PORT` | `runtime.port` | all |
| `SESSION_SECRET` | generated per app+environment | all |
| **`SAML_ENVIRONMENT`** | `LOCAL` for the sandbox (Manifest IdP), `STAGING` for staging (UBC's staging IdP; `LOCAL` on a laptop, §21), `PRODUCTION` for production. **Never left unset** — see above. | all |
| `SAML_ISSUER` | sandbox: `https://manifest.ubc.ca/sp/{slug}/{env}` (and a laptop's staging, §21); staging and production: the entityID registered with UBC IAM for that environment (§9) | all |
| `SAML_CALLBACK_URL` | `{MANIFEST_APP_URL}{auth.callback}`, derived (D15) | all |
| **`SAML_ENTRY_POINT`** | the IdP SSO endpoint. Required because `UBC_CONFIG.LOCAL` hardcodes `http://localhost:8080/simplesaml/...` and the Manifest IdP is elsewhere (§21). Those are SimpleSAMLphp **1.x** paths and 404 against 2.x, which serves SSO at `/module.php/saml/idp/singleSignOnService`, SLO at `/module.php/saml/idp/singleLogout` and metadata at `/module.php/saml/idp/metadata` (measured 2026-09-07). | all |
| `SAML_LOGOUT_URL` | IdP logout endpoint. The library's `logout()` helper reads this from **env, not options** — so it must be injected even though the entry point is passed in code. | all |
| `SAML_IDP_METADATA_URL` | sandbox: the Manifest IdP (and a laptop's staging, §21); staging: `https://authentication.stg.id.ubc.ca/idp/shibboleth`; production: `https://authentication.ubc.ca/idp/shibboleth` | all |
| **`SAML_IDP_CERT_PATH`** | mounted path to the IdP's public signing certificate. **Mandatory:** the strategy builds `cert: options.cert \|\| (() => { throw ... })()`, an IIFE that evaluates at construction — so it throws unless a certificate is supplied, and the library's `_fetchCertificate()` fallback is unreachable. Manifest mounts it; the blueprint never fetches it at runtime. | all |
| `SAML_PRIVATE_KEY_PATH` | mounted path to the **SP's own** private key, used to sign AuthnRequests and decrypt assertions. Required in every environment: the Manifest IdP requires every app's AuthnRequest signed, the sandbox's included — a per-app keypair makes that cost nothing (§9) — and real UBC encrypts assertions. | all |
| `MONGODB_URI`, `MONGODB_DB_NAME` | per declared `mongo` service | if declared |
| `QDRANT_URL`, `QDRANT_API_KEY`, `QDRANT_COLLECTION` | per declared `qdrant` service | if declared |
| `LLM_PROVIDER` | `openai` — LiteLLM is OpenAI-compatible, so the toolkit's existing provider is used unchanged. **There is no `openai-compat` provider**: `ProviderType` is `'openai' \| 'anthropic' \| 'ollama' \| 'ubc-llm-sandbox'`, and `openai-compat-mapping.ts` is a shared internal mapping module, not a provider. S3 drove a completion, an embedding, a stream and per-user attribution through `'openai'` against LiteLLM with the toolkit unmodified | if `ai.models` |
| `LLM_ENDPOINT` | the LiteLLM endpoint | if `ai.models` |
| `LLM_API_KEY` | this app+environment's virtual key (D8) | if `ai.models` |
| `LLM_DEFAULT_MODEL` | resolves the app's first logical chat model | if `ai.models` |
| `EMBEDDINGS_PROVIDER`, `EMBEDDINGS_MODEL` | resolves the app's logical embedding model | if declared |

**A service declaration produces more than one variable.** `services[].name` is a
convenience label, not a variable name: Mongo needs a URI *and* a database name;
Qdrant needs a URL, a key and a collection. The `spec/` module owns the mapping
from a declared service to its full variable set, and that mapping is versioned
with the blueprint.

Consequence: the AI's task for authentication is *"copy the blueprint's auth
component"*, not *"implement SAML"*. This is the single largest reliability lever
in the agent experience — and it is only true while this table matches the
blueprint, so §16 carries a test asserting exactly that.

---

## 9. Identity

There are **four** identity paths, and conflating them is the easiest mistake to make
in this design. The first is easy to forget: **Manifest itself is an SP.** Its own
users log in with CWL (`identity/`, §22 step 1), so on UBC infrastructure the control
plane needs **its own IAM registration and its own platform-level PIA**, independent
of any app's. **That registration names both of Manifest's own origins** — the
reference console's and the faculty front-end's (§21) — with an assertion-consumer
URL for each, under one entity: a person signs in on the origin they are using, and
no session is carried from one origin to the other. **It asks UBC to release
`ubcEduCwlPuid`, `mail`, the person's name (`givenName`, `sn`) and `uid`, the CWL
login name** — the last so that a person can add a colleague to a project by the name
the colleague signs in with. **And `eduPersonAffiliation`, read at every sign-in as UBC's current fact about the person**:
Manifest is for faculty, for now, and only a person whose affiliation is `faculty` — or an administrator — may start a
project, start an intake session, or be added to a project. Authorization stays Manifest's; the attribute is one fact it
decides from. The PUID stays the only key a person is identified by.
Locally it uses the Manifest IdP like everything else.

The other three are the app-facing paths, one per environment (D6):

| | **sandbox** | **staging** | **production** |
|---|---|---|---|
| IdP | Manifest IdP (SimpleSAMLphp) | UBC's staging IdP (`authentication.stg.id.ubc.ca`) | real UBC Shibboleth |
| Users | test users (`bio_prof`, `bio_student`) | real people, each with a staging CWL: no test accounts | real staff and students |
| Registration | automatic, seconds | **a request to UBC IAM, reviewed by people, with a wait** (C4) | **a request to UBC IAM, reviewed by people** (C4) |
| Keypair | per app+environment, rotatable freely | registered with the request | long-lived and stable (D20) |
| PIA | not required | not yet settled (§19) | **required** (C4) |
| `passport-ubcshib` preset | `LOCAL` (pointed at the Manifest IdP) | `STAGING` | `PRODUCTION` |

On a laptop, staging takes the sandbox's column (§21).

### The sandbox: SP auto-provisioning

This is the sandbox's path, and a laptop's staging's (§21). At UBC, staging is
registered with UBC's staging IdP instead (below).

The **Manifest IdP** (`infra/idp/`) keeps the IdP role here — an image Manifest
builds from `php:8.3-apache` plus SimpleSAMLphp 2.x, with **no dependency on
`docker-simple-saml` running or existing**. Instead of a file-based
`saml20-sp-remote.php` it uses SimpleSAMLphp's **SQL metadata source**
(`metadata.sources` with a `pdo` entry). Manifest registers a Service Provider by
inserting a row — no file writes, no container reload, no restart.

Every value **derived by Manifest** (D15):

```
entityID    https://manifest.ubc.ca/sp/{slug}/{env}
ACS         {Manifest-owned origin for this app+env} + {validated auth.callback path}
SLO         {Manifest-owned origin for this app+env} + {validated auth.logout path}
attributes  exactly auth.attributes from the AppSpec
keypair     generated per app+environment; private key stored as a Secret,
            mounted at SAML_PRIVATE_KEY_PATH
```

### Staging: a registration with UBC's staging IdP

**Staging is UBC's real staging world** (decided by Rich, 2026-09-27). An app's
staging environment signs people in against **UBC's staging IdP**
(`authentication.stg.id.ubc.ca`, `passport-ubcshib`'s `STAGING` preset). It reaches
UBC's staging services, Canvas and the academic API among them (§15), where the
sandbox reaches stand-ins. **The people who sign in are real.** Each holds a staging
CWL, separate and distinct from their production CWL, and there are no test accounts.
They are the instructor, a TA, a colleague, and any student who has one. How a person
gets a staging CWL is UBC's process.

**Registering an app's staging environment is a request to UBC IAM, reviewed by
people, with a wait**, and it is no more programmatic than production's (C4). It is
**the second of three steps, in UBC's order** (§13): the privacy assessment, then this
registration, then production's. **It is sent only once the privacy assessment is
approved, and its package carries the assessment's reference** (the PIA number).
**It gates the staging address**: until
IAM has registered it, a CWL app's staging environment serves but signs nobody in,
and people try the app in the sandbox. An app with `auth.provider: none` registers
nothing and waits for nothing. Manifest derives the request's values as it derives
production's (D15):

- the entityID `https://{platform-domain}/sp/{slug}/staging`, fixed at registration;
- the ACS and SLO URLs on the staging hostname;
- the requested attributes, each with its justification.

**Manifest drafts and tracks it as it does production's** — an `IamRegistration` of the
`staging` kind (§6), with its own package, its own submission and its own state, beside
the production one.

**On the laptop, staging keeps the Manifest IdP's fake sign-in** (§21). C1 forbids a
laptop that needs UBC's network, so a laptop's staging registers itself the way the
sandbox does, above.

### Production: real UBC IAM registration

No programmatic registration exists or is assumed. Manifest's contribution is to
make the submission accurate, complete and legible to someone who has never heard
of SAML (D19) — so that what reaches the reviewer needs as little back-and-forth as
possible.

**Manifest generates the registration package** from the AppSpec, **in the structure
UBC's `saml-metadata-generator` produces** — its elements, organisation and algorithms —
with Manifest's own derived values:

- entityID — `https://{platform-domain}/sp/{slug}/production`, where the platform
  domain is deployment configuration (`manifest.ubc.ca` on UBC infrastructure,
  `manifest.internal` locally). SAML entityIDs are identifiers, not URLs to fetch, so
  they need not resolve — but they must be **stable**, so the value is fixed at
  registration and stored on the `IamRegistration` rather than recomputed.
  Because it is registered externally, **the project slug is immutable after
  production launch**; renaming requires re-registration.
- ACS and SLO URLs, derived as in D15
- an RSA-4096 keypair and SP metadata XML in UBC's expected structure
- the requested attribute list, **each with a justification derived from where the
  app actually uses that attribute** — this is what IAM asks for, and precisely
  what a faculty member cannot write unaided — each attribute's purpose, and the lines
  of the app's code that read it, found by a bounded search. An attribute the code never
  reads is flagged before the package is sent, so it can be removed rather than asked
  for. The private key never leaves the platform: the package carries the certificate.
- technical and privacy contacts from the project owner and platform admins
- the privacy assessment's reference (the PIA number), which UBC IAM asks for

`IamRegistration` tracks state (`draft → sent → submitted → active`, plus
`change_requested` and `expired`) against an external ticket reference. **The owner
sends it to the Manifest team from Manifest** — at UBC, LTIC, the team that runs it —
and it moves to `sent`; **the team submits it to UBC IAM and records that it has**,
with UBC's reference and the day, and it moves to `submitted`; **UBC's answers are an
administrator's record**. The same holds for a `PrivacyAssessment`, which the team
submits to the Privacy Office, through PRISM. Each step is dated, which is how
Manifest can say who has it and for how long. A registration no reviewer has
registered gates nothing: a production build is checked against
`registered_attributes` only once UBC has registered them.

**The production registration is sent only once the staging registration is
`active`** — the app has signed people in at staging and its owner judges it tested.
What UBC decides — a registration `active`, an assessment `approved` — is an
administrator's record of UBC's answer, and is never refused for order; **nor is the
team's record that it submitted what the owner sent**, which was held to the order
when it was sent.

**Attribute drift is a build-time failure, not a login-time one.** Manifest stores
`registered_attributes` and validates every production release against it (§7). If
the agent adds an attribute IAM never registered, the build fails with a plain
message and a pre-generated change request, long before a student would have hit
a broken login. **The owner asks for the change from Manifest**: from an `active`
registration they send the attributes wanted, with a package drafted for them from
the newest valid manifest, to the Manifest team, which files the change request with
UBC IAM. The registration says who has it and for how long, as a first one does, and
the build keeps failing until UBC has registered them.

**Certificate lifecycle.** Manifest issues each environment's SP certificate itself,
once, at registration (D20), for a fixed term. An expired SP certificate silently breaks authentication for a
live course application, and nothing surfaces it until it is already urgent.
Manifest records `cert_expires_at` and raises escalating alerts starting 90 days
out; renewal is a tracked IAM change request with an overlap window (D20).

### Privacy Impact Assessment

A PIA is required per production app (C4), and **it comes first**: UBC IAM asks for
its reference, so neither of an app's registrations is sent until the assessment is
approved. Manifest generates the draft from what
it already holds, so the owner reviews and signs rather than authoring from
nothing:

| PIA needs | Manifest derives it from |
|---|---|
| What personal information is collected | `auth.attributes` plus the app's schema |
| Where it is stored | `services:` and their environments |
| Where it flows | `egress.allow`, `ai.models`, `data.classification` (§7) |
| Retention and disposal | `data.retention_days`, plus the sunset policy |
| Who is accountable | project owner, collaborators, platform admins |
| Hosting and jurisdiction | the driver's placement and the model catalogue's `max_classification` |

**What Manifest cannot know, the draft names as a gap for the owner** — what the app
keeps in its own database, where UBC will host it — rather than leaving it out.
**Each gap has a stable id, and the owner answers every one when they send the
assessment** — an answer may say it does not apply. The answers are kept on the
record beside the draft as it was sent, and shown to administrators, who carry them
into the Privacy Office's form. A front-end may suggest an answer from what it knows
of the app; what is kept is what the owner sent.

`PrivacyAssessment` tracks `draft → sent → submitted → approved`. Production deployment
is blocked until it is `approved`.

### Toward automated submission (direction, not a v1 feature)

Today Manifest **drafts and tracks**; the owner sends, a person on the Manifest
team submits, and colleagues at UBC IAM and the Privacy Office review. That division is correct for v1 and is not a
workaround — but it is not the end state either.

Everything needed to submit directly already exists in the design: the registration
package is generated (§9), the PIA draft is generated, both are first-class tracked
objects with state machines (D19), and both carry the external ticket reference that
a submission API would populate. What is missing is an agreed machine interface on
the receiving side, and the trust relationship that would justify one.

So the hook is real and the sequencing is deliberate: `IamRegistration` and
`PrivacyAssessment` are modelled as objects with submission state rather than as
attachments or checklist booleans, precisely so that "submitted by a human, with a
ticket reference pasted in" and "submitted over an API" are the same state
transition with a different driver behind it. This mirrors the source and runtime
driver pattern (D5, D10): one interface, a manual first implementation, a
programmatic second one when it is available.

**What this changes for a faculty member today: nothing.** They must plan for review
time. What it changes for the design is that we do not build anything that would
have to be unpicked when submission becomes programmatic.

### Pre-production rehearsal (D21)

Before first production launch, the app is exercised once against UBC's staging
IdP (`authentication.stg.id.ubc.ca`) using the `STAGING` preset. This validates the
registration, the attribute release and the certificate against real Shibboleth —
so that launch day is not the first time any of it is tested. The rehearsal is a
`LaunchReadiness` item, not part of the daily build loop. **Staging now signs people
in against the same IdP every day**, through its own registration (above). What only
the rehearsal exercises is the **production** registration: its entityID, ACS URL,
attributes and certificate, before anything is public. The rehearsal takes its production
instance down once its sign-in is measured, before its result is recorded; nothing it
deployed keeps serving. Whether that still needs a
blocking item once staging is registered is an open question (§19); until it is
answered, the rehearsal stays.

### Registration hardening

Registering an SP means instructing the IdP to send signed assertions about a real
person to a URL. That makes the registration path a high-value target, and the move
to SQL-backed metadata widens it. Controls:

- **Origins are never accepted as input.** The app supplies a path; Manifest
  supplies the origin, computed from the project slug, environment and the
  platform's own domain. A free-text ACS URL is an assertion-phishing primitive.
- **The SimpleSAMLphp *metadata* database user is read-only** — verified in S2 with
  `CONNECT`, schema `USAGE` and `SELECT` only. Only the control plane writes SP
  metadata, through parameterized statements. Note the scope: SimpleSAMLphp's
  session and data store (`store.sql.*`) is a **separate subsystem with its own
  credentials, and it writes**. Reading this as "SimpleSAMLphp never writes to
  Postgres" would mis-provision §21's shared server.
- **The deployed IdP ships no `saml20-sp-remote.php`.** S2 found that when the same
  entityID exists in both a flatfile and the SQL store, **the first matching
  `metadata.sources` entry wins** — so a stale file silently shadows a
  control-plane-written row and nothing reports it. `docker-simple-saml`'s current
  file defines 15 SPs, which Manifest would inherit unless packaging removes it.
  `make doctor` should assert its absence.
- **Every registration and change is an append-only audit Event**, with alerting
  specifically on ACS URL changes.
- **The Manifest IdP signing key is in separate custody** from application
  secrets, with a documented rotation procedure. Under D6 it signs assertions only
  for test users in the sandbox (and a laptop's staging, §21), so its compromise
  never touches a real identity. It can still be used to forge access to a sandbox
  holding real work, though, so it is treated as sensitive. The genuinely top-tier
  identity secrets are the **production SP private keys** (§3.5), one per production
  app.
- **The deployed IdP must not inherit the local development configuration.**
  `docker-simple-saml/config/simplesamlphp/saml20-sp-remote.php` currently sets
  `validate.authnrequest => false` and `validate.logout => false`. Both must be
  `true` in staging and production; Manifest mints a per-app keypair anyway, so
  requiring signed AuthnRequests costs nothing.
- **The IdP's hosted entity and signing keypair are deployment artefacts, not
  defaults.** SimpleSAMLphp ships only `saml20-idp-hosted.php.dist` and an empty
  `cert/`, so an IdP deployed without both **serves, answers health checks, and
  cannot issue an assertion** — measured 2026-09-07, with `make verify` green
  throughout. The entityID is configuration and is never derived from the request
  host.

### Attribute changes are gated in every environment (D16)

A newly requested attribute re-escalates to approval regardless of the target
environment. Under D6 only the sandbox uses test users. Staging signs in real people,
each with a staging CWL, so the harvesting risk first assessed holds there as it does
in production. The control is kept in every environment for a second reason as well:
in production, `auth.attributes` must be a subset of what UBC IAM registered, so
catching the change at approval turns a launch-day login outage into a change request
raised weeks earlier.

### Enforced attribute release (the sandbox)

Attribute release is enforced **at the IdP** by the `core:AttributeLimit` processing
filter, populated from `auth.attributes`. An app cannot receive an attribute it did
not declare. **In staging and production the release is UBC's**: its IdPs release
what IAM registered for that environment, and Manifest's filter is not in the path.
The exception is a laptop's staging, which is the Manifest IdP's (§21).

**S2 found this is not free, and its failure mode is silent.** The filter is **not
in SimpleSAMLphp's default chain**: without it the metadata row's `attributes` list
is advisory and every attribute the auth source produced is released (13 where 3
were declared). Even with the filter enabled, a row whose `attributes` key is
**missing or empty** releases everything, because the filter treats an empty
allow-list as "no limit". Two requirements follow, and neither is optional:

- Manifest's IdP configuration enables `core:AttributeLimit` in `authproc.idp`.
- Registration **rejects** a row whose `attributes` list is missing or empty, before
  it is written; a database constraint should make the half-written row impossible.

With both in place the enforcement is real and was verified end to end. The approval
diff on that field is therefore backed by enforcement rather than by trust — which
is what makes reviewing it worth doing.

### Local behaviour

The same IdP runs on the laptop with the existing `bio_prof` / `bio_student` test
users from `authsources.php`. **App code is identical across all three
environments — because the blueprint makes it so, not because the environments
match.** They do not: `docker-simple-saml` releases friendly attribute names
(`saml20-idp-hosted.php` sets `attributes.NameFormat => basic`), while real UBC
Shibboleth sends OID and MACE URNs. `tlef-starter` carries
`server/src/components/auth/saml-attributes.ts` precisely to bridge that, because
`passport-ubcshib`'s own mapping has gaps.

**S2 closed most of that gap.** Manifest's own IdP instance sets URN/OID attribute
naming **per SP, from the metadata row** (`attributes.NameFormat` plus a per-SP
`core:AttributeMap` `authproc`), so sandbox and staging exercise the attribute
vocabulary production uses. Two conditions come with it: the blueprint must pass
`attributeConfig` to `passport-ubcshib` — the library only runs its OID mapping when
that option is non-empty — and must carry a complete attribute map, because the
library's own — up to `0.1.6` — covered six names, had **no OID entry at all for `uid` or
`eduPersonPrincipalName`**, and never reached its MACE entry for `ubcEduCwlPuid` (a
reverse-map collision). `0.1.7` maps all three; the bridge stays, because it reads the OID
first and so answers the same on either version. `ubcEduCwlPuid` is in no attribute map SimpleSAMLphp ships,
so its OID is supplied inline.

**Use OID, not MACE. Confirmed:** `tlef-biocbot` authenticates against UBC
Shibboleth in **both staging and production** with no bridge of its own, and the OID
is its only reachable key for `ubcEduCwlPuid` — so real UBC Shibboleth sends OID.
The library's MACE gap is therefore latent rather than active, and **no
`passport-ubcshib` change is required for Manifest** — `tlef-starter`, the first
blueprint, already carries a bridge accepting both forms, and C6 forbids a library
change being a prerequisite in any case.

Manifest inherits that bridge in the blueprint. **This does not retire D21's
pre-production rehearsal:** registration validity, the certificate and UBC's actual
release policy still need proving against real Shibboleth, and which format UBC
sends is not yet known. That parity is what makes the production cutover a configuration
change rather than a code change, which matters when the code was written by an
agent that will not be present at launch.

### Risk

SimpleSAMLphp's SQL metadata source was an unverified property of third-party
software. **S2 verified it against SimpleSAMLphp 2.4.9 on 2026-08-29: the answer is
yes, and Manifest writes no PHP at all.** One `INSERT` registers a working SP on the
next HTTP request — no file write, no reload, no restart, and no metadata cache to
expire. Per-app keypairs, signed AuthnRequests and per-SP attribute naming all work
from the row. The residual risk is narrower and different in kind: a SimpleSAMLphp
**major upgrade** changing `MetaDataStorageHandlerPdo` or the `authproc` contract,
which a fixture test asserting that a known-good row still yields a known-good
assertion will catch in CI rather than in staging.

It is **not** the design's highest technical risk, and an earlier draft that said so
mispriced it. Auto-provisioning does not collapse without it: `docker-simple-saml`
is ours (§2), so a "no" means writing a metadata source module — implementing one
documented SimpleSAMLphp abstract class in a repository we already extend — rather
than redesigning §9. That fallback is in some respects *better*: we would own the
schema and the caching behaviour instead of inheriting both. What a "no" costs is
PHP we maintain and review on each SimpleSAMLphp major upgrade.

**The highest-risk technical unknown is S7's split-horizon DNS question** (§12): a
hostname must resolve correctly both from the developer's browser and from inside a
container, and no amount of ownership makes that requirement go away.

The highest-risk dependency overall is not technical: it is the **per-app IAM
registration and PIA turnaround** imposed by C4. It cannot be engineered away, only
absorbed and made fast (D19), and it sets the true lead time on every production
launch.

---

## 10. AI access

Manifest calls LiteLLM's admin API (`/key/generate`, `/key/update`, `/key/delete`,
`/user/new`, spend endpoints). It builds no gateway of its own (D7).

**Every key Manifest mints carries `allowed_routes`**, restricting it to
`/v1/chat/completions`, `/v1/embeddings` and `/v1/models`. This is not
belt-and-braces. S3 found that a key whose `user_id` was created by `/user/new` can
itself call `/key/generate` and mint a child key **that survives revocation of its
parent** — so following the rest of this section without `allowed_routes` is what
creates the escalation. The confinement also replaces §12's admin-port denial, which
cannot be built as originally written: LiteLLM serves admin and proxy traffic on a
single port.

| Key | Scope | Lifetime | Budget source |
|---|---|---|---|
| **App key** | app + environment | one key per instance: minted before the instance starts; revoked when that instance is retired, after its drain (§11), or discarded if it never became ready; revoked on archive | `ai.budget.project_monthly_usd`, held on the LiteLLM *user* rather than the key, so it survives key rotation |
| **Agent key** | one `AgentSession`: one person's agent, on one project | carries a `duration` TTL, so it expires even if the control plane never calls `/key/delete`; revoked when its session is ended, when the delegated token that started it is revoked, when the person it works for is removed from the project, and when the project is archived; never outlives that token. For a room, its door loses the key whenever the room stops | the session's own hard cap, inside **the person's** monthly agent budget — held on a LiteLLM user for that person, independent of every app budget |
| **Intake key** | one `IntakeSession`: one person describing an app, before any project exists | carries a `duration` TTL of 30 minutes by default, and never past the expiry of the interactive session that started it, so it expires even if the control plane never calls `/key/delete`; revoked when its session is ended. No token starts one, so no token's revocation reaches it | the key's own hard cap ($0.25 by default), inside **the platform's** monthly intake budget. That budget is held on one LiteLLM user for the platform, independent of every person's and every app's. A person may start a bounded number a day (10 by default) |
| **End user** | app passes `hash(ubcEduCwlPuid ‖ project ‖ environment)` as LiteLLM `user` | per request | `ai.budget.per_user_monthly_usd` — **validated, not enforced, in Phase 1** (below) |

**An agent outside a sandbox is issued its key through the API (Phase 2).** A person
in an interactive session, or a delegated token holding the capability for it (D24),
starts an `AgentSession` for one project and is answered the key, the address it is
used at and the logical models it may call — once; Manifest keeps no copy. The key is
confined by `allowed_routes` like every other and carries no capability on the control
plane (§20). **Its models are those D17 allows for the project's `data.classification`**
— its newest valid manifest's, and never less restrictive than the classification of
the release serving production, because the agent writes `manifest.yaml` and must not
lower its own routing by doing so — and, on a project whose level is above the capable model's while the builder
setting allows it (§7, §26), the capable model too. **Its spend is the person's, not the app's**: a
LiteLLM user per person holds a monthly agent budget — a platform default, which an
administrator may change for one person (§26) — each session carries a hard cap inside
it, and the person, or a token acting for them, can read what their agents have spent
this month. Starting and ending a session are events in the project's stream, naming
the person. This is the agent key of the table without a sandbox around it; the
platform-initiated session of §15 still waits for Phase 3.

**Before a project exists, a person describing one is issued an *intake* key, which
the platform pays for (Phase 2).** Understanding what a person asked for is the same
work for everyone: the follow-up questions, the names proposed and checked (§23), and
the blueprint and starter chosen (§25). It also happens before there is a project to
charge, so it is a platform cost (decided by Rich, 2026-09-27). Only a person in an
interactive session starts an `IntakeSession`, because a delegated token belongs to
one project (D24) and there is none yet. The person is answered the key, the address
it is used at and its model, once; Manifest keeps no copy. **Its model is a single
model, the same for everyone, named by an administrator as part of the model
catalogue** (§13), so changing it is changing the catalogue, with the catalogue's
step-up (§20). There is no manifest yet, so **it must be a model D17 allows for §7's
default level, `medium`: a catalogue entry whose `max_classification` is `medium`,
`high` or `very-high`.** What a person types before their app exists then goes
no further than an app of the default classification could send it. The check runs
every time a key is minted: if the entry loses its level, or is lowered to
`low`, intake pauses rather than sending anything elsewhere (§7). **Its cost is
bounded three ways, each a platform setting (§26)**: a hard cap and a life for each
key ($0.25 and 30 minutes by default), a number of keys per person per day (10), and
a monthly intake budget for the whole platform. A person past the day's number, or a
platform past its month, is refused by a code of its own, and intake is paused until
that bound resets. It is never charged to the person's agent budget instead. The key
is confined by `allowed_routes` like every other, and carries no capability on the
control plane (§20). There is no project stream to publish on, so the `IntakeSession`
row is the record that a key was issued and names the person, and an administrator
reads intake spend by person (§26). An intake key never becomes an agent key: once
the person creates the project, the work continues under agent keys charged to them,
as above.

**The end-user identifier must be namespaced per app and environment, not a bare
hash of the CWL PUID.** LiteLLM keys its end-user budget on that string globally
rather than per key, so an un-namespaced hash means a student who exhausts their
budget in one course tool is refused by *every* Manifest application — an ordinary
day's use turning into a cross-app outage (S3). Manifest holds the mapping, so the
cross-app view of one person remains available on its side.

**The per-user budget is validated in Phase 1, and not enforced.** At LiteLLM 1.98.0,
the version §21 pinned when this was measured (2026-09-07), an end user's budget lives on a *customer* row; customer
rows are created automatically on first use, with no budget; and neither a per-key nor
a proxy-level default end-user budget exists in its admin API (measured 2026-09-07
against the running proxy's own OpenAPI document). Setting one needs an explicit
`/customer/new` naming the namespaced identifier — a string that exists only inside the
app at request time, whose key `allowed_routes` confines to three routes, and which §12
forbids from reaching the control plane. What fits is lazy customer registration
driven by spend logs, which is a reconciler, and therefore Phase 4 (D10). Until then
`ai.budget.per_user_monthly_usd` is validated against the project's quota and frozen
with the release, and no single end user is limited by it. The **project** budget
binds from Phase 1, and so does the namespacing rule above — which is what prevents
S3's cross-app lockout.

Budgets are a ceiling that is crossed, not one that is never reached: the cost of a
request is unknown until the completion exists, so enforcement overshoots by roughly
one request per concurrent caller. Hard caps are set below the real limit
accordingly, and `budget_duration: 1mo` is used for monthly budgets — `30d` is not a
rolling window.

Local topology: LiteLLM + Postgres in Compose, configured against Ollama on the
host. Virtual keys, budgets, per-user attribution, model groups, streaming and
revocation all work identically (S3). Budgets bind only because the local model
entries carry a **synthetic per-token cost**; Ollama is free, so without one no
budget is reachable and every per-user spend row reads `$0.00`.

UBC topology: the same LiteLLM, fronting on-prem hardware plus commercial
providers, with real budgets.

---

## 11. Execution model

### Driver interface

Everything the control plane may ask of infrastructure, and nothing more:

```ts
interface Driver {
  buildImage(src: SourceRef, spec: AppSpec): Promise<ImageRef>
  ensureService(b: ServiceBinding): Promise<ServiceHandle>   // idempotent
  ensureInstances(d: InstanceSpec[]): Promise<InstanceHandle[]>   // one hostname; idempotent — see Redeploys
  retireInstance(id: string, opts: { drainMs: number }): Promise<void>  // never one the hostname reaches
  servingInstances(hostname: string): Promise<string[]>
  listInstances(hostname: string): Promise<string[]>
  restoreRoute(ids: string[]): Promise<void>     // re-point a hostname at running instances
  setRateLimitExemption(hostname: string, address: string | null): Promise<void>   // one address past the route's rate limit; null clears
  stopInstance(id: string): Promise<void>       // hibernate — volumes survive
  destroyInstance(id: string): Promise<void>   // its upstream out of the route; the route only with the last
  destroyService(id: string, opts: { deleteData: boolean }): Promise<void>
  status(id: string): Promise<InstanceStatus>
  logs(id: string, opts: LogOpts): AsyncIterable<LogLine>
  exec(id: string, cmd: string[], opts: ExecOpts): ExecStream  // sandbox only
  snapshotService(id: string): Promise<SnapshotRef>            // production only
  capabilities(): DriverCapabilities
}
```

Every call is idempotent and keyed by a deterministic name derived from
`(project, environment, release, instance)`. That property is the entire reason
reconciliation is safe to retry. A redeploy of the same release is a new instance
beside the one serving, never a replacement of it.

**Production runs as many instances as its audience needs (§24)**: a redeploy starts
the whole new set beside the set serving, proves each, and moves the route to the new
set in one change; the edge balances across a set and routes around a member that stops
answering. **A production instance that exits is replaced**: the platform notices it,
records it with an Incident and an Event, and redeploys the set — backing off, and
stopping, and saying so, after three replacements in an hour. There is still no silent
retry.

**S1 exercised this interface against real Docker and it needed no revision.**
`buildImage`, `ensureService`, `ensureInstance`, `stopInstance`, `destroyInstance`,
`destroyService`, `status`, `logs` and `capabilities` were all implementable as
declared; idempotency held on the second call for both `ensure*` operations and for
both destroys; and `logs` demuxes the Docker Engine API's framed stream into an
`AsyncIterable<LogLine>` in around forty dependency-free lines. `exec` and
`snapshotService` remain unexercised — they belong to S5 and to production
respectively.

`capabilities()` lets a driver honestly declare what it cannot enforce, rather than
silently pretending. The Docker driver reports
`{ enforcesEgress: true, isolationLevel: 'container', remoteTarget: false }` — it
*does* enforce egress, via an internal network with a proxy-only route (§12), which
is why default-deny egress is in Phase 1's non-negotiable baseline (§17).
`isolationLevel` (`container` | `gvisor` | `vm`) matters most for sandboxes, where a
plain container is a weak boundary around unreviewed code; the hardening baseline is
in §12, where S6's measured answer is recorded — `container` is adequate for staging
and production apps, and the **sandbox** question stays open until S5.
`remoteTarget` drives the image-promotion rule (§13). The control plane surfaces declared-but-unenforced policy as a warning
on the app, not as a silent gap.

### Lifetime policies

| | **sandbox** | **staging** | **production** |
|---|---|---|---|
| Lifetime | destroyed after 45 min idle | hibernated after 7 days idle | always-on (hibernate opt-in) |
| Hostname | `{slug}.{sandbox zone}` | `{slug}.{staging zone}` | `{slug}.{production zone}` — see §23 |
| Listener | internal | internal | public |
| `exec` | yes | no | no |
| Egress | broad (registries), via forced proxy | spec-declared | spec-declared |
| Data | disposable volumes | persistent, resettable | persistent, backed up |
| Secrets | throwaway only | environment secrets | environment secrets |
| AI key | app key | app key | app key |
| Approval | none | none | first launch + sensitive diff |

**Hostnames belong to §23, not to this table.** The environment kind is carried by
the **zone**, not by a suffix on the label, and the slug is the only app-supplied
part of any hostname. This row previously read `{slug}-sbx-{id}` / `{slug}-staging` /
`{slug}`, which put all three kinds in one zone; it was corrected on 2026-08-31 to
match §23, which is the section that settles what the names are. See §23 for the
reason the suffix scheme was wrong rather than merely different.

**Rule, stated concretely because it is easy to violate by accident: a sandbox
never receives staging or production secrets.** It receives the app's
own key and its own throwaway database credentials. Nothing else.

**A room** is stopped after 45 minutes idle, and its files, conversation and database
are kept 7 days, or up to 30 when its last save is in doubt. It holds no model key, no
secret of any environment and no git credential.

### Instance state machine

```
pending → building → provisioning → starting → healthy
                                       ↓          ↕
                                    failed   hibernated ⇄ waking
                                                  ↓
                                             destroying → gone
```

One reconciliation loop **per project, serialized**. No two reconciliations of the
same project run concurrently, which removes an entire class of race conditions at
no cost. Failures back off exponentially and surface as an `Event`; there is no
silent retry.

Per D10, Phase 1 implements these transitions as a straight-line function driven
by API calls. Phase 4 wraps that same function in the loop.

### Redeploys

**A redeploy does not interrupt the app.** `ensureInstances` starts the new set beside
the set serving and makes each ready without touching the route; the route then moves
in one in-place change, and the call resolves only once the hostname is shown to reach
**each** new instance **by its identity, never by a status** — the edge's wildcard
answers `200` for a hostname it holds no route to. A set any member of which never
becomes ready leaves the previous set serving, untouched, and is removed once its
Incident is captured (§14). Every other instance of the environment is then retired in the
background: it drains until nothing is in flight to it, for at most a platform-wide
120 s, and only then are its container, its files and its AI key (§10) removed. A
retire never changes what a hostname reaches, and a driver refuses to retire any
instance the hostname reaches. Both releases share the database during the drain; the
blueprint's knowledge pack teaches expand, migrate, contract (§25), and nothing in
Phase 1 checks it. What remains is the connection reset an edge configuration reload
causes — about one request in 300 per change, on any app, measured 2026-09-15 — which a
browser retries for an idempotent request and not for a `POST`.

Decided by Rich on 2026-09-14 (the requirement, and that it lives in this contract so
every driver inherits it) and 2026-09-15 (what "not interrupted" means, the drain bound,
a failed release keeping the previous one serving, and retiring every instance that is
not serving). The measurements are in `plans/2026-09-15-p4c-brief.md`.

### Hibernation and wake-on-request

The edge holds the incoming request, asks the control plane to wake the instance,
and proxies through once it is healthy. **The exact mechanism is S4's question**, not
a settled design: a response body cannot be streamed and then replaced by a proxied
response, so the options are a retry window at the edge (Caddy's `lb_try_duration`)
for short waits, or a holding page that polls and reloads for longer ones. The
difference matters to both user experience and timeouts, so the spike decides it. Because
services are dedicated per app (D3), the database hibernates with the app, so an
idle app consumes nothing. This is what makes C5's ~500-app case affordable.

### Ending an app: archive and delete

Courses end, and an app a faculty member has finished with must stop running and stop
costing without the platform forgetting that it existed. **Both operations are the
project owner's (§13), in an interactive session with step-up (§20); they are
*person-only* (D24), so a delegated token is refused them outright.**

**Archive switches an app off, and can be undone.** The project is marked archived
first, so nothing new starts; then every environment's instances are retired — the
serving one included — and each of its hostnames answers a platform page saying the app
has been switched off, never another app and never nothing. Its agent sessions end and
their keys are revoked (§10); its delegated tokens are revoked and its pending actions
expire; its backing services stop; its SP registrations with the Manifest IdP are
removed, meaning the sandbox's and, on a laptop, staging's (§9, §21). A registration
with UBC IAM, whether staging's or production's, is UBC's record and is left as it
is. **Its code, its data, its secrets and its records are kept.** Every step is
idempotent, and an interrupted archive is finished on retry or at the control plane's
next boot. Restoring makes it an ordinary project again, and its next deploy brings
it back on its kept data; an archived project can be read and restored, and nothing
else. A launched app can be archived — that is its owner switching production off for
its students, which is why it asks for step-up — and its IAM registration and privacy
assessment are untouched, because they are UBC's records and not the platform's.

**Delete archives, then destroys what archive kept — the repository, every data volume
and every secret — for a project that has never launched.** Its row and its audit trail
remain, append-only (§20), so the audit log still says what happened to it, and its
slug is released for another project. **A launched project is never deleted by its
owner**: its data is disposed of under `data.retention_days` and UBC's sunset procedure
(§9, §19), which are the Privacy Office's, and its canonical hostname stays held (D26).

Auto-sunset of dormant apps (§15) is still not designed here; it would archive, never
delete.

---

## 12. Networking, routing, secrets

### Edge

Caddy, driven by its JSON admin API from `routing/`. Two listeners:

- **internal** — sandbox and staging. On UBC infra, bound to an internal-only
  address. On the laptop, loopback.
- **public** — production only.

The staging-is-UBC-only requirement is met by listener assignment, not IP
allowlisting: a misconfigured allowlist leaks quietly, whereas a route bound to
the wrong listener is simply unreachable.

**Routes added at runtime live only in the running Caddy config**, so restarting the
edge discards every one of them (S1 lost a live app's route by restarting Caddy). The
control plane re-applies every route **at its own boot**, from its Route records (§6);
an edge restarted while the control plane runs keeps no routes until the next boot or
redeploy, which Phase 4's reconciler closes. **A route is changed in place** — `PATCH`
by `@id` — **never removed and re-added**: delete-then-insert leaves a gap the edge's
wildcard answers with a `200` (4 of 320 requests across 20 moves, measured 2026-09-15;
S1's earlier 400 of 400 predates classifying responses by body), and every admin change
reloads the configuration, which resets about one request in 300. Every route sets
`X-Manifest-Instance` to the instance that answered, which is how a deploy proves the
edge reaches each instance it started (§11).
Use `PUT` on `…/routes/0` to insert — `POST` appends, which lands the route *behind*
the wildcard whose `terminal: true` then swallows it.

**The control plane is served through the edge, and the edge refuses it to app and
sandbox networks.** Clients reach the API on Manifest's own origins — the reference
console's and the faculty front-end's (§21) — so the edge forwards the control plane's
paths there. But the edge is attached to every
app network — that is how traffic reaches an app — and it answers any hostname asked of
it **by address**, whether or not the name resolves inside the app: measured 2026-09-16
from inside a deployed app, `getent hosts console.manifest.internal` failed and a request
to the edge's address for that name was answered, with the app's own network address as
the source. Name resolution is therefore not a boundary, and every route that forwards to
the control plane **refuses a request arriving from an app or sandbox network**, by
source. Without this, untrusted app code — and in Phase 3 an agent in a sandbox — could
reach every unauthenticated control-plane path. §16's security tier proves the refusal,
paired with the same request succeeding from the host.

### DNS

A hostname in this system is resolved from **two different places** — the
developer's browser on the host, and a process inside a container — and it must
resolve correctly from both, because a SAML `entityID` and ACS URL must match
byte-for-byte in both contexts (§9).

`*.manifest.localhost` fails that test. It resolves fine on the host (verified on
macOS: `dscacheutil` returns both `::1` and `127.0.0.1`), but **inside a container
`.localhost` is the container's own loopback** — so an app container fetching
`SAML_IDP_METADATA_URL` would call itself, and Manifest's health checks would do
the same. It also does not resolve at all on Linux, where glibc special-cases
`localhost` but not `*.localhost`, which breaks any colleague not on a Mac.

The design is therefore:

- **`*.manifest.internal`**, served by **dnsmasq**.
- **Not `*.manifest.test`.** S7 found that Laravel Valet claims the entire `.test`
  TLD — its own dnsmasq on port 53 answering `address=/.test/127.0.0.1`, plus nginx
  on ports 80 and 443 — and several UBC developers run Valet. The failure is quiet:
  names resolve, so DNS looks healthy, and requests land on the wrong web server.
  `.internal` was reserved by ICANN in July 2024 for exactly this purpose and will
  never be delegated publicly.
- On the host, `/etc/resolver/manifest.internal` points at it. Scoped to
  `manifest.internal` rather than all of `.internal`, because Docker's own
  `host.docker.internal` and `gateway.docker.internal` live in that TLD and must
  keep resolving. The same scoping rule that protects a developer's other projects
  protects Docker's names here.
- Containers receive it as their resolver. This is **per-container** (`--dns` takes
  an IP and no port), not a Docker network setting, so the driver configures every
  workload container explicitly. On Docker Desktop `--dns` sets the **upstream** for
  Docker's embedded resolver rather than replacing it, so container-to-container
  service names keep working — provided our dnsmasq forwards non-zone queries back
  to `127.0.0.11`.

**Settled by S7** (`docs/superpowers/spikes/S7-findings.md`). The host needs these
names to resolve to a loopback address while containers need an address they can
route to, and a single A record cannot serve both. `--address` is global to a
dnsmasq **process**, not per-interface — verified, so interface-bound views do not
exist. The answer is **two dnsmasq processes, run as two containers**:

- **Containers** — `--listen-address=<dnsmasq-A's platform-network IP>`,
  `--address=/manifest.internal/<Caddy's platform-network IP>`. Workload containers
  get `--dns <dnsmasq-A's IP>`.
- **Host** — `--listen-address=<dnsmasq-B's platform-network IP>`,
  `--address=/manifest.internal/127.0.0.2`, published to the host as
  `127.0.0.1:7153` (UDP **and** TCP). `/etc/resolver/manifest.internal` carries
  `nameserver 127.0.0.1` and `port 7153`.

Two containers rather than two processes in one, because each needs
`--bind-interfaces` on a different address and a container has one platform-network
IP; `docker logs` then also separates host queries from container queries, which is
most of the debugging value when this misbehaves.

Three flags are load-bearing and none is obvious:

- **`--local=/manifest.internal/`** — without it dnsmasq answers AAAA with
  **SERVFAIL** rather than NODATA, and both musl and glibc treat SERVFAIL on either
  half of a dual-stack lookup as total failure. The symptom is
  `curl: could not resolve host` **while `dig +short` returns the correct A record**.
- **`--server=127.0.0.11`** — forwards everything outside the zone to Docker's
  embedded resolver. Without it, `--no-resolv` makes dnsmasq authoritative for the
  whole namespace and containers lose service names and external resolution alike.
- **`--bind-interfaces`** — required to bind one address rather than the wildcard.

Verified end to end: `https://console.manifest.internal/` returns the same response
from the host browser, host `curl` and inside a container, with a trusted
certificate and no port in the URL — including names allocated at runtime through
Caddy's admin API.
- Everything binds `127.0.0.1` explicitly; relying on `::1` produces intermittent
  failures under Node's IPv6-first resolution order.
- UBC: a wildcard DNS record per listener.

**The names themselves — the zone per environment kind, custom production domains
and their verification and certificates — are §23.** This subsection settles only
how a name resolves in both contexts.

### Egress — default deny, every environment (D18)

All environments route outbound traffic through a forced HTTP(S) proxy. The policy
is **deny by default**: a platform baseline (the registry mirror, LiteLLM, the
Manifest IdP) plus whatever the app declares in `egress.allow`.

**`egress.allow` may name only destinations outside the platform.** It may not name
the platform's own zone (`*.manifest.internal`, and each environment zone at UBC) or
a platform service (`manifest-*`); such an entry is refused at validation as
`EGRESS_ALLOW_INVALID`, before deploy. The destinations an app legitimately reaches
on the platform — the package mirror, the AI proxy and the Manifest IdP — are the
baseline the platform adds, never something an app declares, so a platform surface in
`egress.allow` has no honest use. It also closes an east-west path: the egress proxy
is dual-homed onto the platform network (it is the app network's only route out), so
a platform name in `egress.allow` would open a proxy tunnel from the app to a platform
service — the control plane's database, or the edge — across the boundary this section
exists to hold, and that boundary must not rest on the service's own credentials. The
refused set is derived from the reserved labels (§23) and the platform zones, not
written as literals, because the zones differ at UBC. This is defense in depth behind
the edge's own source check (§21), which already refuses the control-plane routes to
every app and sandbox network.

Sandboxes get a wider baseline than production, but **that baseline is the package
mirror, not the public registries** — Verdaccio is the only dependency source, which
is what makes C1's offline claim true and what gives the supply-chain controls below
something to enforce. Production is narrower still: an app that suddenly needs a new
outbound destination is a signal, not a convenience.

`capabilities()` still reports what a driver cannot enforce, and any
declared-but-unenforced policy surfaces as a warning on the app rather than a
silent gap.

### East-west isolation

Dedicated per-app services (D3) provide nothing if every container shares one
bridge network. Each app+environment gets its own network, and the following are
denied by default:

- app → any other app or its services
- app or sandbox → the control plane API
- app or sandbox → LiteLLM's admin **routes**. **Not a port rule.** LiteLLM serves
  admin and proxy traffic on a *single* port (S3), so this is enforced per key with
  `allowed_routes` (§10). That control is stronger than a network rule would have
  been: it holds regardless of how the app reaches the proxy, and it is what stops
  an app key minting a child key that outlives it.
- app or sandbox → the IdP administrative interface
- app or sandbox → `169.254.169.254` and any cloud/hypervisor metadata endpoint
- app or sandbox → UBC management subnets

### Container hardening baseline

Applies to every app, service and sandbox container, on every driver:

- **The container runtime socket is never exposed to a workload container.** This
  is the primary container-escape path and it is worth naming explicitly: the
  reference compose file at `/Users/rich/Developer/coder.com/docker-compose.yml` mounts
  `/var/run/docker.sock`, and that pattern is deliberately rejected here. The
  control plane's own socket access is unreachable from any container network.
- never `--privileged`; `cap-drop ALL` with a minimal, documented add list
- `no-new-privileges`, read-only root filesystem with explicit tmpfs mounts
- the default seccomp profile, never `unconfined`
- the blueprint runs the app as a **non-root UID** — verified enforced (S1)
- **user-namespace remapping where the daemon provides it.** S1 found Docker Desktop
  does **not**: `docker info` reports only `seccomp` and `cgroupns`, with no `userns`.
  Every other item in this list genuinely enforces there (`CapEff` all zeros,
  `NoNewPrivs=1`, `Seccomp=2`, read-only root, `pids` and memory ceilings), so this is
  the one baseline item the local Docker driver cannot deliver. It is reported through
  `capabilities()` rather than assumed, and it matters most for S6's sandbox
  judgement.
- resource ceilings including `pids` and disk, not only CPU and memory. **`pids`
  enforces; disk does not on Docker Desktop.** `--storage-opt size=` is accepted by
  the daemon and recorded in `HostConfig`, and a 128 MB write into a 64 MB quota
  succeeds — the containerd `overlayfs` snapshotter has no project-quota backing.
  Disk is therefore reported through `capabilities().enforcesDiskQuota` rather than
  assumed, exactly as user-namespace remapping is above; without that,
  `InstanceSpec.resources.diskMi` reads as a ceiling and is not one.
- **an init as PID 1 in every app container**, so a process the app starts and abandons
  is reaped rather than left holding one of the container's `pids` (measured: twenty
  orphaned `sleep`s held twenty, P5a sitting 2)

`DriverCapabilities.isolationLevel` (`container` | `gvisor` | `vm`) records the
strength of the boundary a driver actually provides. A plain container is a weak
boundary for a sandbox running unreviewed code; recording that honestly is what
lets us upgrade sandboxes to a stronger runtime later without redesign.

**The measured answer, for what was measured.** S6 ran on 2026-09-07 against a
**staging** app with this baseline applied: twelve probes, every denial paired with a
positive control, and the app still serving at the end. For **staging and production
apps the level is `container`** — shared kernel, no gVisor, no Kata — and that is
recorded as adequate. **For rooms, S8 answers it** (2026-12-24):
`container`, with its settings, for a developer's machine and test accounts. For real
instructors, a second kernel (gVisor), once it is measured, and pi has built under it,
on the machine that will run it.

### The builder

Build time is the most privileged moment in the pipeline (D13), so the builder is a
specified component, not an implied one:

- **Ephemeral per build**, created and destroyed by the driver.
- **Holds no control-plane credential** — no database access, no driver access, no
  secrets. It receives a source tree, a blueprint-generated Dockerfile and a
  registry push token scoped to one repository path. **That token is implemented
  with `registry:2`'s bearer-token auth against an issuer the control plane runs.**
  Three details are load-bearing and only the first is obvious: the **client**
  performs the token exchange, so the realm does not need to be reachable from the
  builder's internal network; the token carries the **base** repository as well as
  the scoped path; and the token endpoint must implement the **OAuth2 POST form
  grant**, because that is what Docker 29 and BuildKit send. Missing the last one
  costs a morning: `request.body` is `undefined`, every grant comes back empty, and
  the symptom is a scope refusal on a correct credential — indistinguishable from
  the policy working.
- **Network-restricted to the package mirror and the registry.** Nothing else,
  including the control plane. This is what makes "network-restricted builder" in
  §20's control map a real control rather than an aspiration. Implemented as a Docker
  **`--internal` network holding the builder alone**; verified in S1 by confirming the
  builder cannot reach the public npm registry while the mirror and registry stay
  reachable. The registry and mirror are **dual-homed** onto an ordinary network as
  well, because a container attached *only* to an internal network **loses its
  published ports** and would then be unreachable from the host.
- **Rootless BuildKit**, so a malicious dependency's build script cannot reach the
  host daemon. **On Docker Desktop, run `moby/buildkit:<version>-rootless` as a
  non-privileged container and attach buildx's `remote` driver to it** (S1). Buildx's
  own `docker-container` driver runs the rootless image *inside a `--privileged`
  container*, which satisfies "rootless" while contradicting the hardening baseline
  below. Two further settings are required and neither is discoverable from the error
  messages: the daemon must listen on its **default unix socket** (a `--addr tcp://…`
  makes the `docker-container://` transport time out), and `buildkitd.toml` needs
  `[dns] nameservers = ["127.0.0.11"]`, because BuildKit generates its own
  `resolv.conf` for `RUN` steps and Docker service names otherwise do not resolve.
- **Bounded — by four separate mechanisms, not one.** The sentence this replaces
  read as a single setting and is nothing of the kind:
  - **steps in flight** — BuildKit's `max-parallelism`
  - **cache size** — `maxUsedSpace`, which is applied to the cache **after** a
    build rather than as a ceiling during one
  - **concurrency per project and globally** — the **control plane** counts builds;
    BuildKit has no notion of a project
  - **the build timeout** — **destroying the ephemeral builder**. BuildKit has no
    timeout setting at all, so the bound is the driver killing the container.

It appears in §21's local inventory as a transient container, not a long-running
service.

### Supply chain

The agent installs packages it chose, sometimes packages it hallucinated —
*slopsquatting*, where an attacker registers a plausible name an LLM invents, is a
live attack class aimed squarely at this workflow.

- dependencies resolve through a **private registry mirror** with an allowlist, or
  allowlist. (Quarantine-on-first-use is the Phase 4+ alternative; v1 picks the
  allowlist, because two mechanisms would be built and neither finished.)
- committed lockfiles are required; builds fail without one
- install scripts disabled where the ecosystem allows it
- base images pinned by digest, not tag
- an SBOM is produced per build and retained with the Release (Syft or equivalent,
  in the local inventory)

**Offline behaviour, stated because scanners age badly.** Vulnerability databases go
stale without network. `make seed` pulls the scanner database; `make doctor` reports
its age. Secret scanning and lockfile enforcement are pattern-based and run fully
offline, so they never degrade. Vulnerability scanning **warns rather than blocks**
when its database is older than 7 days, and the staleness is recorded on the Release
— a local developer is not stopped, and a stale scan can never be mistaken for a
clean one.
- dependency and secret scanning run as **platform-mandatory build gates** on
  every build — they are not app-declared and cannot be waived by an app. A
  Critical or High finding blocks **only when a fix is published**. One with no
  available fix is recorded on the Release and reported to the owner for §20's
  fleet-wide rebuild, exactly as a base-image finding is — a gate that blocks on
  what nobody can fix stops deployments without making anything safer.

### Backups

Production `ServiceInstance` volumes are snapshotted nightly by a Manifest-owned
job, one per service instance, through a `Driver.snapshotService()` call. Retention
comes from `data.retention_days`. Staging and sandbox volumes are never backed up —
staging is resettable by design and sandbox data is disposable. This is the
centrally-owned answer to the backup fan-out cost accepted in D3.

### Secrets

Envelope-encrypted in Postgres (libsodium sealed box). The master key comes from a
file locally and from Vault/KMS on UBC infra. Secrets are never written to git,
are injected at container start as environment variables or mounted files, and are
scrubbed from the control plane's own `process.env` at boot so that any child
process it spawns cannot read them. Rotation is re-inject plus instance restart.

---

## 13. Releases and approvals

A **Release** is immutable: `Build` (image digest) + `AppSpec` + resolved config.

**Promotion never rebuilds.** Production runs the exact digest that staging ran.
This eliminates dependency drift between what was tested and what is public.

**Deploying a release never takes down the one it replaces.** If the new release does
not become ready, the previous release keeps serving and the failure is an Incident
(§11, §14).

### First production launch is a checklist, not a button (D19)

Because every production app needs its own IAM registration and PIA (C4), the
first launch is gated on `LaunchReadiness` — external state Manifest tracks and
drives, rather than a single approval click:

| Item | Owner | Blocking |
|---|---|---|
| UBC IAM's registration is in force (recorded `active`, not lapsed since) and covers the release; a change asked for or filed does not unregister it | UBC IAM, package generated by Manifest (§9) | yes |
| `PrivacyAssessment` is `approved` | UBC Privacy Office, draft generated by Manifest (§9) | yes |
| Pre-production rehearsal passed (D21) | Manifest, automated | yes |
| Dependency and secret scans clean (§12) | Manifest, automated | yes |
| Admin approval of the release | platform admin | yes |

The first two have multi-week lead times, so Manifest surfaces them the moment a
project is created — not at the point the owner asks to go live. A faculty member
should never discover the existence of a PIA on the day they wanted to launch. **They
run in UBC's order, one after another**: the privacy assessment; then, for a CWL app,
its staging registration with UBC's staging IdP (§9), which gates signing in at the
staging address rather than going live; then, once staging is registered and the owner
has tested it there, the production registration. All three are surfaced the moment a
project is created, each saying what it waits on. Each of the three is drafted by
Manifest, sent by the owner to the Manifest team, and submitted by the team to UBC,
and each says, while it waits, **who has it and for how long** — the team from the day
the owner sent it, UBC from the day the team submitted it.

**The owner asks for the administrator's approval** on the release serving staging,
and the request waits in the administrators' queue (§26) with how long it has waited —
so the one approval a launch needs from a person at the platform is never waited for
without being asked for.

### Gate (D9)

1. **First launch to production** — requires the full `LaunchReadiness` checklist
   above.
2. **Subsequent releases** — self-serve, *unless* `spec/isSensitiveDiff()` reports
   a change to a sensitive field (§7), in which case the release re-escalates. A
   change to `auth.attributes` that adds an attribute UBC IAM has not registered
   additionally requires an IAM change request — which the owner asks for, through
   the Manifest team (§9) — to reach `active` before the release can deploy. A removal re-escalates like any sensitive change, and
   does not wait on IAM: the app then asks for less than UBC releases, which a
   change request can narrow later.

The approval record captures a `diff_snapshot`: image digest, `manifest.yaml`
diff, services requested, CWL attributes requested, resource delta, and an
AI-written plain-English summary of what changed since the last approved release.

### Integrity of the gate

- Approval binds to an **immutable image digest**, and deployment verifies that
  digest before starting anything. Binding to a tag would let a later push
  silently replace approved content.
- The image registry **rejects pushes from app and sandbox contexts**. Only the
  builder may push. Without this, "promotion never rebuilds" is defeated by
  overwriting a tag.
- Approval is a non-repudiable record: actor, timestamp, and the exact diff shown
  at decision time. Approving requires step-up re-authentication (§20).
- **Images built on a developer laptop never reach UBC infrastructure.** Developer
  machines are arm64; UBC infrastructure will be x86-64, and "promote the exact
  digest" makes an architecture mismatch unresolvable at deploy time rather than
  build time. Everything reaching *UBC* staging or production is built by CI on the
  target architecture.

  The rule is scoped to the **driver**, not the environment kind: laptop builds go
  to a `local/` registry namespace, and a driver whose `capabilities()` declare a
  remote target refuses it. A laptop's own staging environment runs on the local
  Docker driver and accepts `local/` images — which is what makes the Phase 1
  journey (§1) possible offline. Attaching the rule to "staging and production"
  would have forbidden the only image a laptop can produce.

### Residual risk, stated plainly

**The gate reviews `manifest.yaml`, not code.** Under D9, after an app's first
production launch, arbitrary code changes reach production without human review;
only changes to the sensitive fields §7 lists re-escalate. This is an accepted trade
for faculty velocity, not an oversight. The compensating controls are the
containment measures in §20 — default-deny egress, network isolation, least
privilege, edge-enforced protections — which are what make unreviewed code
tolerable in production at all.

### Roles

- **Who may build** — a faculty member (by CWL affiliation) or a platform admin. Everyone else who signs in is told it is
  not open to them yet. Only a person who may build is added to a project; one who stops being faculty keeps the projects
  they are on, and starts nothing new.
- **platform admin** — approves releases, sets quotas, manages blueprints and the
  model catalogue, sees the whole fleet.
- **project owner** — the faculty member. Full control of their own project.
- **collaborator** — an invited co-instructor (a TA once *who may build* includes TAs). Same as owner except member
  management, archiving and deletion.

---

## 14. Observability

- Every `Event` carries a **faculty-legible** `human_message` alongside
  `machine_detail`. *"Your app couldn't start — it's asking for a database it
  hasn't declared"*, not `exit code 1`.
- One WebSocket stream per project (D23.2) carries provisioning — the project created,
  its repository seeded, its `manifest.yaml` validated (§22 step 3) — build logs as
  they are written, instance state transitions, incidents, approval decisions, and every other audit
  `Event` the platform records — §9's SP registrations and §10's app-key rotations
  among them. A connection that arrives late is replayed the project's recent events.
  **Live tailing of a running application's own output is not v1**: it would carry
  whatever the application prints, which is the hardest text to redact (below).
  **A bounded read of an instance's recent output is, in the sandbox only.** A
  project member, or a delegated token holding the capability for it, may read the
  last lines of a sandbox instance's output. The read is bounded in lines and in
  bytes, made on request and never streamed, and redacted at read with the rules that
  redact `Incident.log_tail`. The sandbox serves the Manifest IdP's test users and
  never a real person (D6), which is what makes its output readable. **Staging and
  production serve real people**: staging CWL holders in staging, and real staff and
  students in production (§9). So the output of both is refused, each by a code that
  names that rule, and an Incident's `log_tail` stays the only window onto either.
  The rule is decided by the environment's kind, not by its IdP. A laptop's staging,
  which keeps the fake sign-in (§21), is refused all the same, so nothing built
  against a laptop reads what UBC's staging will refuse.
- Per-app metrics: request count, error rate, p95 latency, memory, AI spend.
  Sufficient for a faculty dashboard; not a general-purpose metrics system.

### Incidents

A crash loop or failed health check produces a structured `Incident`: exit reason,
last 200 log lines, the failing check, and the diff since the last healthy release.

The `Incident` is deliberately shaped to be handed **straight back to an AI agent
as a repair prompt**. The app broke; the platform has already assembled everything
needed to fix it; the faculty member never reads a stack trace. This closes the
loop from "AI builds it" to "AI keeps it running" and costs almost nothing, since
the data is captured regardless.

### Redaction at capture

That same feature is the platform's most reliable exfiltration path, and it
crosses a model-provider boundary. Applications log connection strings, tokens and
whole environment dumps as a matter of routine.

Therefore `Incident.log_tail`, build logs and `Event.machine_detail` are
**redacted at capture, never at display** — the unredacted form is never persisted.
Redaction matches every value in the app's own secret set (an exact, high-confidence
match), plus entropy and pattern heuristics for tokens and credential-bearing URLs.

Third-party error bodies are captured under the same rule. **LiteLLM's
key-revocation error contains the masked key *and the full key hash*** (S3), so it
must never be surfaced verbatim in an `Event`; the control plane maps LiteLLM
failures to its own codes rather than passing the body through. That mapping cannot
rely on LiteLLM's `type` field alone — a route denial arrives in a different envelope
with no `type` at all, and key-over-budget and end-user-over-budget share
`budget_exceeded` while needing different faculty-legible messages. §16 pins the
mapping to the LiteLLM version in the inventory.

This is defence in depth, not a guarantee: heuristics miss things. It is one reason
production secrets never reach a sandbox (§11) and why the blast radius of any
single app's secrets is limited to that app and environment.

---

## 15. Extension hooks

Deliberately built now because they are cheap today and expensive to retrofit.
Everything else on the ambition list can wait.

| Hook | Shipped in v1 as | Unlocks later |
|---|---|---|
| `Instance.kind` (`web`\|`worker`\|`cron`) | always `web` | scheduled jobs and background workers |
| `integrations: []` in the spec | reserved, must be empty | LTI 1.3 launch inside Canvas; roster/class-list integration via `FakeAcademicAPI` and `canvas-bridge`. **Each environment reaches its own world** (D6): the sandbox reaches a stand-in such as `FakeAcademicAPI`, staging reaches UBC's staging instances of Canvas and the academic API, and production reaches the real ones |
| `data: {classification, retention_days}` | **partly enforced already**: `classification` gates model routing at spec validation (D17); `retention_days` drives backup retention (§12). Placement is the unenforced part. | FIPPA-driven placement constraints |
| `Project.forked_from` | **used from Phase 2** — the showcase ships with forking (§27) | remix at scale; provenance across a fleet of derived apps |
| `Project.visibility` / `published` | **used from Phase 2** — the showcase (§27) | department- and faculty-scoped galleries; curation |
| `IamRegistration` / `PrivacyAssessment` submission state | a human submits and pastes a ticket reference | **direct submission to UBC IAM and the Privacy Office** when a machine interface exists on their side (§9). Modelled now as a state transition with a swappable driver, so nothing is unpicked later |
| `auth.audience` — *who* may sign in, not just *whether* | reserved; today an app admits any valid CWL holder | **roster-scoped access**: only students registered in a named course section. Needs the roster integration below, but the *question* is asked from day one because the answer changes the attribute request and the PIA even while the answer is "everyone with a CWL" |
| `checks: []` in the spec | reserved, must be empty | *app-declared* checks. Platform-mandatory scanning (dependency, secret) does **not** use this field — it runs on every build regardless (§12). Unlocks the automated WCAG accessibility gate before public launch (a legal requirement for UBC; `tlef-starter` already carries Playwright a11y configs). |
| Platform-initiated `AgentSession` | **Phase 3**, with sandboxes — an AgentSession has nothing to attach to before then. Callable by any client holding a delegated token (D24). **A session a client starts for an agent outside a sandbox is Phase 2** (§10) — it needs no sandbox, because it has no `exec`. | self-healing apps: crash at 2am, repair sandbox opens, owner accepts a release in the morning |
| A code `Reviewer` for what the agent wrote | **Phase 2**: an interface with a null implementation, whose verdict is an honest `not_performed`, a real caller on the build/approval path, and a **non-blocking** `LaunchReadiness` item. It reviews nothing and says so (D33). | static analysis of the source — offline (C1), **advisory before blocking** for the reason §12 gives for the scan gate — and then LLM review of the release diff, whose own control is a corpus of **planted defects** the reviewer must catch on every run, because a model that stops noticing fails silently |

**Named but explicitly not designed here:** auto-sunset of dormant apps (falls out
of hibernation plus Events), cost and carbon attribution per department (falls out
of Events plus LiteLLM spend), and app export as repo + compose file (falls out of
`manifest.yaml` plus the blueprint).

---

## 16. Testing

The highest-leverage decision: a **fake Driver**, an in-memory implementation of
the interface. It lets the entire control plane — reconciler, approval logic, API,
routing decisions — be tested with no Docker, no network, in milliseconds. Most of
the system becomes ordinary test-first development.

| Tier | Covers |
|---|---|
| **Unit** | spec parse/validate/diff/sensitivity, state-machine transitions, policy decisions, injection-contract rendering. Pure functions, no I/O. |
| **Driver contract suite** | One suite every driver must pass. The k8s driver later proves itself against the exact tests the Docker driver passes — this is what keeps the abstraction honest rather than aspirational. It covers **continuity** as well as lifecycle: which instance a hostname reaches before and after a redeploy, that a never-ready instance leaves the previous one serving, and that a retire waits for a request in flight — never longer than its bound — and refuses the serving instance (§11). |
| **Authorization contract suite** | Every API route, exercised as owner, collaborator, unrelated user, and admin. IDOR is the likeliest bug class in a multi-tenant control plane, so tenant isolation is a test tier rather than a code-review hope. |
| **Injection-contract drift** | The §8 table is asserted against the blueprint: every variable the blueprint reads is injected, and `SAML_ENVIRONMENT` is never absent. This is what keeps §8 honest — it was wrong once, from being written against memory of the libraries rather than against them. |
| **AI-path regression** | An embedding through the blueprint asserts its **dimension**, not merely that a vector came back — without `encoding_format: 'float'` the toolkit silently returns 192 near-zero values in place of 768 (§21, S3), and every other assertion still passes. A *streamed* completion through `default-chat` asserts non-empty content, which a thinking model fails silently. LiteLLM's over-budget, revoked-key, expired-key and route-denied responses are pinned to the mapping in §20, against the LiteLLM version in §21's inventory. |
| **Identity-path regression** | A production release whose `auth.attributes` exceed `IamRegistration.registered_attributes` fails at build; a production environment never resolves to the Manifest IdP or to UBC's staging IdP; a staging environment never resolves to UBC's production IdP, and resolves to the Manifest IdP only on a laptop (§21); a sandbox environment never resolves to real UBC Shibboleth, staging or production; certificate expiry within 90 days raises an alert. |
| **Security regression** | Secrets never appear in captured logs, incidents or events; a sandbox cannot reach the control plane or a metadata endpoint; **an app or sandbox cannot reach the control plane *through the edge* either** — addressing the edge directly, with the console's hostname — while the same request from the host succeeds (§12); **a room's door refuses `/key/generate` and every other admin route, and the key is nowhere in the room** (there is no admin *port* to block — §10, §12 — so this asserts the `allowed_routes` confinement, and a key minted without it is the negative control); a spec with a `runtime.build` block or a non-path `auth.callback` is rejected; a `very-high` app (or `confidential`, its alias) cannot resolve an off-premise model. **Every denial in this tier is paired with a positive control** — the same probe succeeding from a bridge network — **and a control that cannot be paired is reported as unpaired rather than omitted.** A matrix of denials with no positive control is indistinguishable from a matrix where the probe tool is missing or the address never resolved, and S6's first run produced exactly that. One probe's control needs the internet, which the rest of the tier does not, so the tier says out loud when a pairing could not be made. |
| **Contract** | The OpenAPI document is generated from the routes and checked in; drift fails CI. `manifest-mock` is validated against the same document, so a front-end built against the mock cannot compile against a contract the real API does not serve. |
| **Integration** | Real Postgres, real Docker driver, one tiny fixture app; Supertest per route. |
| **Acceptance** | The §1 journey, driven twice against the same published API: by a human in the reference console, and headlessly in CI by a script using the same generated client. Two independent clients over one contract. |
| **API completeness** | `console/` imports nothing but `contract/`. A violation fails the build — this is what makes "the API is sufficient" a checkable claim rather than an assertion. |

### The proof app

Deliberately tiny; exercises every integration on one page:

> log in with CWL → write a note to its own Mongo → ask the LLM a question →
> display the answer.

If that runs on a MacBook, the platform is real.

---

## 17. Phasing

### Phase 0 — Spikes (throwaway code; each answers one question)

| ID | Question |
|---|---|
| **S2** | *Run first.* Does SimpleSAMLphp's SQL metadata source actually work such that inserting a row registers a functioning SP? A "no" reshapes §9, and that is worth learning in an afternoon rather than in month two. |
| **S1** | Docker round-trip: repo → image → routed, healthy container with a bound database. |
| **S3** | LiteLLM + Ollama + virtual keys + budgets on macOS. |
| **S4** | Wake-on-request: can Caddy hold a request while the control plane starts an instance? |
| **S5** | Sandbox `exec` with an agent running inside, producing a commit. |
| **S7** | **The local baseline boots.** The full platform stack of §21 plus the dnsmasq/`manifest.internal` resolution design, on a clean machine, offline after seeding. This is the spike that decides whether C1 is a real constraint or an aspiration, and it is cheap — run it early. |
| **S6** | **Container isolation.** With the hardening baseline of §20 applied, what can a hostile process in a sandbox actually reach — the runtime socket, the control plane, another app's database, a metadata endpoint? Establishes whether plain containers are adequate for sandboxes or whether gVisor/Kata is needed, and produces the security regression tests. |

**S7 runs first, alongside S2.** Phase 1a's entire deliverable is the local baseline,
so S7 is its prerequisite rather than a nice-to-have — and it must settle the
split-horizon DNS question §12 leaves open. S2 runs first among the rest because a
"no" reshapes §9. S1 and S3 follow. **S6 is required before Phase 3** (the first time
untrusted code executes with `exec`), and earlier is better; it must also test the
host-gateway exposure recorded in §21's divergences. S4 and S5 may run alongside
Phases 1–2.

### Phases

**Phase 1 is three increments, not one.** As first written it pulled in fifteen of
the seventeen modules in §5 plus the whole of §21 — a platform, not an increment. It
also could not be sequenced honestly, because D22's "the console proves the API is
complete" is a *retrospective* check that wants the API to exist, while §1's "the
journey must be clickable" wants the console to co-evolve with it. Splitting resolves
both. A fourth increment, **1b+**, was placed between 1b and 1c on 2026-09-14, so that
the contract and the console describe redeploys as they will be.

| Phase | Deliverable | Question answered |
|---|---|---|
| **1a — Baseline & deploy spine** | S1–S3 + S7 applied. §21's local stack (dnsmasq/`manifest.internal`, custom Caddy + trusted CA, Postgres, registry, Verdaccio, egress proxy, builder), `make seed/up/reset/doctor`. Driver interface + Docker driver + fake Driver + driver contract suite. Spec parse/validate, local git driver, service provisioning, staging deploy, routing. **The blueprint *machinery*** — the §25 registry, descriptor parsing, `checkBlueprintCompatibility()` and major-version pinning — plus **one minimal blueprint**, because under D13 the builder needs a Dockerfile from somewhere and D30's argument applies to the builder, health check, service catalogue and injection contract that all live here. **All cross-cutting security lands here**: container hardening, per-app networks, default-deny egress, authorization contract suite. **Demo:** a fixture app routed and healthy at a `manifest.internal` URL, from a clean checkout, offline. | Does C1 hold, and is the containment real? |
| **1b — Identity, secrets & AI** | SP auto-provisioning against the metadata mechanism S2 selects, per-app keypairs, `secrets/` envelope encryption, the §8 injection contract, the **`node-ts-mongo` blueprint *content*** against 1a's machinery — auth component, attribute bridge, AI wiring, knowledge pack — LiteLLM client with the classification-gated model catalogue, events, WS streaming, redaction at capture, incidents. **Demo:** the proof app — CWL login, writes to its own Mongo, asks the LLM — driven by `curl`. | Is the loop real? |
| **1b+ — Redeploys that do not interrupt** | §11's redeploy guarantee in the `Driver` contract and both drivers; in-place route moves verified by identity; background drain and retire of every instance that is not serving; Route records, re-applied at boot; a shared session store in `node-ts-mongo@1`. **Demo:** the proof app redeployed twice and failed once, under a request loop and a signed-in student asking questions, with no failed request. | Can an app change while people are using it? |
| **1c — Contract & clients** | OpenAPI generation under `/v1`, versioned TS client, `manifest-mock`, delegated tokens and `PendingAction` (D24), the knowledge pack API (D25), **blueprint starters (§25)**, **reserved labels and the slug check (§23)**, `console/` with its import boundary **on one origin with the API, behind the edge (§21)**, a read-only `LaunchReadiness` view, **the audience question at project creation (§24) and a read-only fleet list**, the CI acceptance script. **Demo:** the §1 journey, clickable, run twice over one contract. | Is the API complete? *Whether a second developer can reproduce all of it on another machine is tracked separately and is not part of 1c's acceptance (2026-09-16).* |
| **2 — Environments & approvals** | production environments, promotion by digest, the `LaunchReadiness` *gate* (1c ships only its read-only view), sensitive-diff escalation, approvals with step-up re-auth, **custom domains end to end (§23), the audience tiers' production effects (§24), and the showcase with forking (§27)**, the admin console built around its queue (§26), IAM registration package + PIA draft generation, **and the authoring slice of the API — a project's files listed, read and committed, its history, and its app secrets' values, with the API's own documentation served beside it (§22)**, **and agent sessions outside a sandbox — a model key charged to the person (§10) — and an intake key before a project exists, which the platform pays for (§10)** | Is it safe, and can we get an app legitimately launched? |
| **3 — Sandboxes** | agent `exec`, rooms, each with a door that holds its key, preview routes; a chat pane added to the reference console against the same API; the **MCP server** (§22), making "bring your own agent" real. **The separate front-end project, which began against Phase 2's authoring slice, gains sandboxes, `exec` and the chat pane.** | Can an AI build here? |
| **4 — Reconciler & hibernation** | straight-line path becomes the loop; wake-on-request | Does it scale down? |
| **5 — UBC infra driver** | k8s or VM driver passing the contract suite; real deployment | Does it leave the laptop? |

**Security lands in 1a, not spread across the three.** §3.5's framing means
containment has to be true before anything runs; retrofitting per-app networks and
egress policy after services and routing exist is exactly the rework this document
avoids elsewhere.

**Two boundaries corrected, because they contradicted §1 and §9.** `secrets/` was
listed as Phase 2 but Phase 1's CWL login needs the SAML private key and
`SESSION_SECRET` — it is a **1b** module. `LaunchReadiness` was listed as Phase 2 but
§1 and §22 step 7 put "request production and see the gate" in the Phase 1 journey —
so **1c** ships the read-only view and **Phase 2** ships the gate that blocks on it.

**The blueprint descriptor is a Phase 1 item, not a Phase 5 one (D30).** It is the
only piece of §23–§26 that cannot be deferred: everything else adds capability to a
platform that already works, whereas a descriptor added after the fact is a
refactor of the builder, the health check, the service catalogue and the injection
contract at once. §23's custom domains and §24's capacity tiers both need
production environments, so both belong in Phase 2 with them — but §24's *question*
is asked at project creation, so 1c collects the answer even though nothing acts on
it until Phase 2.

**Start the proof app's IAM registration and PIA during Phase 1.** Both have
multi-week external lead times (C4). Sequencing them after Phase 2 would leave a
finished platform idling on tickets; running them in parallel means Phase 2 ends
with a genuinely launchable application. This also exercises the registration
package generator against a real IAM reviewer while it is still cheap to change.

Each phase ends in something demonstrable in a browser.

---

## 18. Non-goals

- A general-purpose PaaS. Manifest serves AI-built UBC teaching and research apps.
- Long-lived human-attached dev environments (SSH, port forwarding, IDE attach,
  persistent home directories). Coder's core product; dead weight here, because
  our users never open a terminal.
- Multi-language buildpack **auto-detection**. One blueprint in v1. Additional
  blueprints are explicit and admin-published (§25); nothing is ever inferred from
  the contents of a repository.
- A metrics or logging platform. Manifest surfaces what faculty need and forwards
  the rest.
- Programmatic registration with real UBC IAM (C4).

---

## 19. External dependencies and open questions

| Item | Status | Owner |
|---|---|---|
| SimpleSAMLphp SQL metadata source works as required | **Verified 2026-08-29 (spike S2)** against SimpleSAMLphp 2.4.9 — a row registers a working SP with no reload. Attribute release needs `core:AttributeLimit` plus registration-time validation (§9) | Manifest team |
| Final UBC target infrastructure (RHEL 9 VMs vs Kubernetes) | Undecided; Phase 5 blocked on it, Phases 0–4 are not | UBC IT |
| **UBC IAM registration for the Manifest control plane itself** — Manifest is an SP for its own CWL login (§9) | Blocks deploying the control plane to UBC infrastructure | UBC IAM + Manifest team |
| **Platform-level PIA for the control plane** (separate from each app's) | Blocks UBC deployment | UBC Privacy Office |
| On-prem model endpoints and their LiteLLM configuration | Exists; needs a logical-name mapping | Manifest team |
| Wildcard DNS and certificates on UBC infra | Needed at Phase 5 | UBC IT |
| **Privacy Impact Assessment — resolved: one per production app** (C4). Manifest generates the draft (§9); the owner reviews and signs. A platform-level PIA covering the control plane itself is still needed separately. | Blocks every production launch, and sending an app's staging registration (§9) | UBC Privacy Office + project owner |
| **UBC IAM registration — one per production app** (C4). Manifest generates the package (§9); turnaround is external and multi-week. | Blocks every production launch | UBC IAM + Manifest team |
| Access to UBC's staging IdP (`authentication.stg.id.ubc.ca`), for every CWL app's staging environment (§9) and for the pre-production rehearsal (D21) | Needed at Phase 2 for the rehearsal; before any app's staging serves at UBC for the rest | UBC IAM |
| **UBC IAM registration, one per CWL app's staging environment** (§9): reviewed by people, with a wait. Manifest drafts and tracks it as a second kind of `IamRegistration` (§9) | Blocks signing in at an app's staging address | UBC IAM + Manifest team |
| **Whether a privacy assessment covers an app's staging use by real people** (staging CWL holders, the owner's colleagues and students among them), or staging needs cover of its own (§9) | Open; needed before any app's staging serves at UBC | UBC Privacy Office |
| **Whether D21's rehearsal keeps a purpose** once staging signs people in against UBC's staging IdP every day (§9) | Open; the rehearsal stays a blocking item until it is answered | UBC IAM + Manifest team |
| **Independent security review / penetration test** | Required before the first public production app | UBC IT Security |
| **Incident response ownership.** When a manifested app is breached at 3am, who responds? The faculty owner cannot. | Must be named before public launch | To be assigned |
| Breach notification procedure, and data disposal on app sunset | Required before public launch | UBC Privacy Office |
| Private package registry mirror (§12 supply chain) | Needed at Phase 1 | Manifest team |
| **The production GitHub organisation for manifested apps** (D5's driver 2, §20) — dedicated to Manifest; members may not create public repositories or make one public; GitHub push protection on (GitHub Secret Protection, a paid Team or Enterprise add-on), with Manifest's secret rules as custom patterns | Needed before driver 2 serves UBC; not needed locally | UBC IT + Manifest team |


---

## 20. Security architecture

§12 covers network, container, egress and supply-chain controls; §13 covers gate
integrity; §14 covers redaction. This section holds the controls that belong
nowhere else, and maps everything back to §3.5.

### Manifest's own front door

- Session cookies `Secure`, `HttpOnly`, `SameSite=Lax`; server-side session store;
  rotation on privilege change. **Phase 1 deliberately diverges: its sessions are
  stateless signed cookies carrying the role they were issued with, and there is no
  server-side store** (decided by Rich, 2026-09-17). Two consequences are accepted
  rather than overlooked: **a role change reaches a person only when they sign in
  again** — measured when the first administrator was made out of band — and **a
  session cannot be revoked before its own expiry**. The store and its rotation
  remain the design; the phase that needs either owes them, and this divergence is
  the reason to build it. **Delegated tokens do not inherit the divergence** — they
  have a server-side record with revocation from the start (§6, D24), because
  revocation is not optional for a credential an agent holds. The asymmetry between
  the two credential classes is deliberate.
- CSRF protection on every state-changing route, **as an `Origin` check**: every
  mutation carrying a session cookie, and every event-stream upgrade carrying one,
  must name **the origin it arrived on — the reference console's or the faculty
  front-end's (§21), each a platform setting and never read from the request**. The
  mechanism matters here because every deployed app is *same-site* with both —
  `<slug>.staging.<zone>` beside `console.<zone>` and `app.<zone>` — so
  `SameSite=Lax` alone would send the session on a form an app's untrusted code
  submits. **A sign-in is bound to the browser that started it**:
  the assertion must return with the nonce a short-lived cookie set when the sign-in
  began, or it is refused, because proving an assertion answers a request the control
  plane made does not prove this browser made it.
- **Admin bootstrapping is explicit:** the first administrator is created by a
  documented out-of-band procedure, never by "first user to log in wins" — or named in a platform setting of PUIDs, which is
  authoritative when it is set, reconciled at every sign-in and audited as a `RoleChange`. Role
  changes are audited, as a `RoleChange` (§6) carrying who made the change and why.
- **Step-up re-authentication** for the privileged set — promoting a release to
  production, approving a release, reading a secret, changing a quota, changing
  project membership — plus setting the value of a production secret, which only an interactive session may do at all, because it is what a live app presents to a real service, plus archiving or deleting a project, which take an app away from its students (§11), plus running D21's rehearsal, which puts an unapproved release on production's public listener while its sign-in runs (§9), plus the admin-only actions of changing the model catalogue
  and publishing a blueprint. A stolen admin session must not be sufficient to put an
  app on the public internet. Promoting, reading a secret, changing a quota and
  changing membership are exactly D24's forbidden delegated-token capabilities.
  Approving a release is not one of them — it is a separate decision from promotion
  (§13) — and belongs to a stricter class, the *person-only* actions of D24, which no
  token can hold at all; the two admin actions are additionally restricted to
  platform admins. Keeping the lists aligned is a test, not a convention. Setting a production secret is step-up-guarded and session-only without being one of D24's four: a token is refused it outright, as it is refused project creation. **The list is named once and enforced
  from Phase 1c, with that alignment test; step-up's own second authentication round
  trip lands with the routes it protects** (decided by Rich, 2026-09-17). The
  privileged set is therefore defined and tested before the mechanism that will
  guard it exists — which is the point: D24's central refusal needs the list now,
  and a second authentication flow built ahead of the routes and the console that
  would exercise it is a flow that ships untested.
- Multi-factor authentication for administrators, delegated to CWL where available.

### Credential classes (D24)

| | Obtained by | Carries |
|---|---|---|
| **Interactive session** | CWL login in a browser; `Secure`/`HttpOnly`/`SameSite` cookie, CSRF-protected | everything the user is entitled to; step-up re-auth for the most privileged actions |
| **Delegated token** | minted by the user in an interactive session, scoped to **one** project and a capability set, with an expiry and a revocation | the build loop **inside that one project**: read, build, release, deploy to sandbox and staging, set the values of its app's declared secrets for sandbox and staging, stream events, start a model session for its agent (§10), *request* production. **Not project creation, archiving or deletion, or D21's rehearsal**, which need an interactive session (D24, §9, §11) |

A delegated token can **never** hold production promotion, secret read, quota change
or member management, regardless of how it was minted. Requesting one of those
produces a `PendingAction` that a human resolves in an interactive session. This is
enforced centrally at the authorization layer, not per-route, so a new privileged
route cannot accidentally omit it. **Removing a person from a project revokes every token
they minted on it, ends their agent sessions there, and closes their open streams** — a
removal that left their agent working would not be a removal.

**An agent key or an intake key (§10) is neither class.** Each authenticates to
LiteLLM's model routes and nothing else, carries no capability on the control plane,
and is issued to a credential of one of the two classes above, never instead of one.
An intake key is issued only to an interactive session, because it belongs to no
project and a delegated token belongs to one.

Delegated tokens carry **per-token rate limits and quotas**. The edge limits in this
section protect deployed apps; the control-plane API needs its own, because a
third-party agent is code the platform did not write, running on a machine it does
not control.

### Machine-actionable errors

Agents read error responses and act on them. Every error carries a stable code and a
remediation hint alongside the human-readable message — the same discipline that
makes §14's faculty-legible events work, extended to clients that are programs. This
improves the console too; it is not extra work done only for third parties.

**Every answer carries a request id** (`x-request-id`), and every refusal carries it in its
body too, so a person's support report meets the platform's own line for that request:
every refusal is logged with its id, its time, the operation and its code — never its
message. **A refusal about a limit carries the limit as fields** — whose it is, over what
period, how much, and when it lifts — and a refusal that names something already started
carries its id, so a client acts on fields rather than parsing a sentence.

### Authorization

Every route carries an explicit ownership check against `ProjectMember`. Because
IDOR is the most likely defect class in a multi-tenant control plane, this is
enforced by the authorization contract suite in §16 rather than by convention.

### The edge as a control point

Application code is untrusted, so baseline protections live where an app cannot
remove them. Caddy applies, on every route:

- security headers: CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`,
  `frame-ancestors`
- per-app and per-IP rate limits, sized to the app's audience (§24): per address, per
  minute, 600 for `solo`, 6,000 for a `class` or the `public`, 12,000 for a
  `large_course`; 6,000 in sandbox and staging. A class may share one address
- request body size caps
- optionally Coraza / OWASP CRS on public production routes

For the length of one load rehearsal (§24), the staging route of the app being
rehearsed does not limit the load generator's own address; every other client keeps
its limit, and the exemption is cleared when the rehearsal ends, and at boot.

**These are not stock Caddy.** Rate limiting and Coraza are third-party modules
requiring an `xcaddy` build, so §21's inventory carries a **pinned custom Caddy
image**, built during `make seed` — the platform builds its own images rather than
pulling them where it must (this one, its resolver, egress proxy and IdP), and builds
§24's load generator there too, from its release binary, checksum-verified.
S7 built it successfully and recorded two constraints that belong in §12's
supply-chain review: **Coraza pins the Caddy version** (`coraza-caddy/v2@v2.6.0`
requires `caddy/v2@v2.11.4` and xcaddy refuses any other, so upgrading Caddy is
gated on Coraza), and **`caddy-ratelimit` has exactly one published release ever**
(`v0.1.0`) — a single-version dependency inside what this section calls the
highest-leverage control in the platform.
Security headers and the admin API are stock. Deferring the custom build would mean
calling the edge "the highest-leverage control in the platform" while shipping only
part of it.

One configuration point protects the whole fleet. This is the highest-leverage
control in the platform.

### Availability

- **Wake-on-request is an amplification primitive** — one unauthenticated request
  starts a container *and* a database. Wake is rate-limited per app and globally,
  with a cap on concurrent wakes and a queue beyond it.
- Build concurrency is bounded per project and globally; builds have timeouts.
- Sandboxes carry `pids` and disk ceilings (§7) as well as CPU and memory.

### Vulnerability management

*Phase 4+ unless noted. Specified here so the interfaces anticipate it; none of it
is needed to answer Phase 1's question.*

Dedicated per-app service containers (D3) make patching *harder*, not easier: 500
apps means 500 Mongo and Qdrant instances that will not update themselves. This is
the security half of the "version sprawl" cost accepted in D3, and it needs a
control-plane capability rather than a script written later:

- service images are **platform-owned and platform-pinned**; apps choose a
  supported version line, not an arbitrary tag *(Phase 1 — it is how services get
  provisioned at all)*
- a fleet-wide **"rebuild every app on base image X"** operation, with staged
  rollout and per-app health verification
- forced rolling upgrade of service containers on a CVE above an agreed severity
- dependency scanning as a platform-mandatory build gate (§12), reported to owners

### Audit integrity

The `events` table is append-only **by grant**, not by convention: the application
role holds no `UPDATE` or `DELETE` privilege on it. Events ship to write-once
storage; hash chaining is available if tamper evidence is later required. Reading
another project's events is an administrator action and is itself logged.

### Key management

- Application secrets use envelope encryption: per-secret data keys wrapped by a
  master key. Master-key rotation re-wraps data keys without re-encrypting
  plaintext, so rotation is cheap enough to actually happen.
- The master key comes from a file locally and from Vault/KMS on UBC
  infrastructure. **It must not share a backup domain with the Postgres
  ciphertext** — a single restored backup must never yield both halves.
- **Production SP private keys** are the highest-value identity secrets (§3.5):
  one per production app, registered with real UBC Shibboleth, long-lived by
  necessity (D20). They are held per app+environment so that a compromise is
  contained to a single application, and their expiry is tracked (§9).
- The Manifest IdP signing key is held separately from application secrets (§9)
  with its own rotation procedure. It signs only for test users (D6).

### Git driver

- GitHub App private key held in the same custody class as the master key;
  installation tokens are short-lived and scoped per repository — **though GitHub
  does not confine creation to a token's repositories: any token holding the
  administration permission can create one in the organisation, so the token that
  creates a repository carries that permission alone, is used for that one call, and
  is never kept, and no administration token ever leaves the control plane.**
- Webhook payloads verified by HMAC before any processing.
- **Repositories are private by default and enforced private.** A public repository
  containing a course application leaks student data immediately and irreversibly.
- Push-time secret scanning on both drivers, from one set of rules. **A push Manifest
  makes** — its own commits, and in time a sandbox's — is scanned before it leaves and
  refused if it carries a secret. **A push to a driver-1 repository** is refused by that
  repository's own hook. **A push made directly to GitHub cannot be blocked by
  Manifest** (GitHub.com runs no custom pre-receive hooks): its commits are scanned as
  soon as Manifest learns of them, by webhook or fetch, a detection raises an Event
  naming the commit, the path and the rule — never the value — and the commit is not
  built. The secret is then on GitHub and must be treated as exposed. Blocking such a
  push at GitHub is GitHub's push protection, which the production organisation
  enables (§19).
- A room holds no git credential. Its files are taken out, read as a stranger's,
  checked, and committed by the platform (D14).

### The blueprint is a security multiplier

Whatever the blueprint contains is replicated into every application on the
platform. Secure session configuration, security headers, CSRF protection, input
validation, output encoding, parameterised queries, non-root UID, a health
endpoint that leaks nothing — done once, inherited 500 times.

Correspondingly, a vulnerability in the blueprint is a vulnerability in every app.
The blueprint therefore gets human security review on every change, which is
affordable precisely because there is only one of them (§17, Phase 1).

### Control map

| Threat (§3.5) | Primary controls |
|---|---|
| Prompt-injected agent acts as confused deputy | D14 (no mutating credential in sandbox); human-triggered infrastructure actions; no git credential in a room |
| Container escape from a sandbox | §12 hardening baseline; no runtime socket; `isolationLevel`; spike S6 |
| Lateral movement between tenants | per-app networks; dedicated services (D3); authorization contract suite |
| Assertion phishing via SP registration | D15 derived ACS; read-only IdP metadata user; ACS-change alerting |
| Silent attribute escalation | D16 (gated in every environment); IdP-enforced attribute release in the sandbox (and a laptop's staging, §21), and in staging and production UBC's release of only what IAM registered; in production, `auth.attributes` must be a subset of `IamRegistration.registered_attributes`, enforced at build (§9) |
| Production SP certificate expiry breaking a live app | D20: `cert_expires_at` tracked, escalating alerts from 90 days, renewal as a tracked IAM change |
| An app reaching production without a PIA or IAM registration | `LaunchReadiness` blocks deployment on both (§13); surfaced at project creation, not at launch |
| Personal information reaching an off-premise model | D17 classification-constrained model routing, in U1's levels: `high` only to models everything behind which runs on UBC's hardware or keeps none of what it is sent; LiteLLM log retention policy |
| Secret exfiltration through logs | §14 redaction at capture; per-app+env secret scoping; push-time secret scanning |
| Malicious or hallucinated dependency | §12 supply chain: registry mirror, lockfiles, disabled install scripts, SBOM, scanning |
| Build-time RCE | D13 blueprint-managed Dockerfiles; credential-free, network-restricted builder |
| Unreviewed code reaching production | **Still accepted under D9** — containment remains the control: egress default-deny, network isolation, least privilege, edge controls. A `Reviewer` seam exists from Phase 2 with **no implementation behind it** (§15, D33); static analysis and diff review are tracked hardening items, and **until one lands nothing reviews code**. |
| Stolen admin session approves a release | step-up re-authentication; non-repudiable approval records; digest binding |
| Resource exhaustion / DoS | wake rate limiting; build concurrency caps; `pids` and disk ceilings; edge rate limits |
| Stale, unpatched service containers | platform-owned images; fleet-wide rebuild; forced rolling upgrades |


---

## 21. Local development topology

C1 makes this a requirement, not a convenience. The bar is that **a new developer
reaches a working loop from a clean checkout**, so everything here is designed to
be verifiable rather than described.

### Platform inventory

Ten long-running containers, plus three host processes (control plane, admin UI,
console) and Ollama as a host application. The builder and scanner are transient,
created per build and destroyed:

| Component | Port | Notes |
|---|---|---|
| Caddy (edge) | 80, 443 | Both listeners on loopback locally. **Custom `xcaddy` build** (§20). **80 and 443 are the likeliest conflict on any developer machine** — both are held by Laravel Valet's nginx on the author's right now — so `make doctor` checks them explicitly and both are overridable. **Prefer a loopback alias to a port override** (S7): `sudo ifconfig lo0 alias 127.0.0.2 up`, then bind Caddy to `127.0.0.2:80`/`:443`. A port in the host URL breaks the byte-for-byte hostname parity §9 requires, whereas the alias keeps host and container URLs identical and leaves the conflicting service untouched. The alias does not survive a reboot, so `make up` re-adds it. |
| Builder | — | Transient, per build; rootless BuildKit (§12) |
| Scanner + SBOM | — | Transient, per build; database age reported by `make doctor` (§12) |
| dnsmasq | 7153 | Serves `*.manifest.internal`; see §12. **Two processes** — one answering containers, one answering the host — because `--address` is global to a dnsmasq process (S7) |
| Postgres | 7103 | **One server, three databases**: control plane, LiteLLM, IdP metadata — consistent with D11 and worth ~400 MB on a 16 GB machine. The IdP metadata database needs **two roles**: a read-only one for SimpleSAMLphp's metadata source (`CONNECT`, schema `USAGE` and `SELECT` only — §9) and a separate one the control plane writes SP rows with. SimpleSAMLphp's session store is a further client, and it writes (§9) |
| Manifest IdP (SimpleSAMLphp) | 7122 | Deliberately *not* 6122 — that is already taken by the standalone `docker-simple-saml` on this machine |
| LiteLLM | 7106 | Virtual keys and budgets against the shared Postgres. Reaches Ollama on the host via `extra_hosts: host.docker.internal:host-gateway` and `api_base: http://host.docker.internal:11434` (S7, S3). Runs with **`STORE_MODEL_IN_DB`** — the model catalogue must be DB-held, not file-held (§7) — and **without `--detailed_debug`**, which would write student prompts into the log pipeline (§7). One port serves both admin and proxy traffic, so key confinement is `allowed_routes` (§10). Deployed **by digest**, recorded in `infra/images.lock` — litellm 1.102.0, `sha256:32cfd7a4…` — because `ghcr.io/berriai/litellm:main-stable` is a moving tag (it moved between 2026-09-07 and 2026-09-09). It was re-pinned from 1.98.0 on 2026-10-03: 1.98.0 charged a streamed call by its own count of the visible text, not the provider's reported usage, so a model's reasoning tokens went uncharged (the UBC AI Gateway plan's F32). This is the version §16 pins the AI error mapping to. The capable model, when configured, is a commercial provider reached through the same LiteLLM — by way of UBC's AI Gateway, this LiteLLM's upstream provider, with one credential only it holds, or directly — with the network on; offline, the gateway answers it with its fallback, the on-premise model (§7), so nothing offline depends on the provider, and `default-chat` stays the model every offline path uses (C1) |
| Registry (`registry:2`) | 7107 | Required: §13 binds approval to a digest and restricts pushes |
| Verdaccio | 7108 | The private package mirror §12 mandates; also what makes offline installs possible |
| Egress proxy | 7109 | Default-deny must exist locally, or an app works here and fails in staging |
| GitHub fake | 7110 | **Opt-in** (`make github-up`, compose profile `github`) — a GitHub-compatible test double for D5's driver 2: App installation tokens, private repositories, git over HTTP and HMAC-signed webhooks. **It is not GitHub**: its answers are held to GitHub's own published schemas and test vector, and checked against a real GitHub App by an opt-in conformance run. |
| Mailpit | 7111 (SMTP), 7112 (inbox) | The laptop's mail sink: the faculty front-end's server, and the platform's own emails to the Manifest team (§26), send to it. Messages in memory only; no relay, so nothing leaves the laptop. On UBC infrastructure, UBC's SMTP relay takes its place. |
| Control plane | 7100 | **Host Node process**, not a container — it needs the Docker socket, which §12 forbids mounting into *workload* containers while explicitly permitting the control plane's own access. Running on the host sidesteps the question and iterates faster. **It cannot reach container IPs** on Docker Desktop (S1), so health checks and readiness polling go through the edge or a published port, never the container address. **Clients reach it through the edge on the console's origin (§21), never on this port**; the edge refuses those routes to app and sandbox networks (§12). |
| Admin UI (Vite) | 7101 | Host process |
| `manifest-mock` | 7102 | Host process; needed only when working on the front-end without the platform |
| Reference console (§22) | 7104 | Host process (Vite). Served at `console.manifest.internal` through Caddy, **on the same origin as the API**, leaving `app.manifest.internal` for the separate front-end project |
| Ollama | 11434 | **Host application** — Metal GPU access is unavailable from a container. `make seed` pulls a **non-thinking** chat model and an embedding model by name; a thinking model streams no content at all (§21, S3) |

Git uses the local driver (bare repositories on disk), so it needs no container.
**Driver 2 runs against the GitHub fake above**, which only the driver-2 acceptance
starts.
The 7100–7199 block was chosen to avoid the ports already in use on this machine
(3000, 4000, 5001, 6060, 6118, 6122, 8020, 8050–8052, 8768, 11434); `make doctor`
verifies they are free rather than assuming it.

Per project, per environment: the app container plus its declared services
(typically one Mongo). Qdrant is opt-in, not part of the default blueprint —
running one per app per environment is affordable on UBC infrastructure and is not
affordable on a laptop.

### Hardware floor and resource budget

| | |
|---|---|
| Minimum | 16 GB RAM, 4 cores, 40 GB free disk, **≥8 GB (decimal, i.e. 8,000,000,000 bytes) allocated to the Docker VM** — state the unit or `make doctor` cannot implement the check: the author's machine reports 8.32 GB decimal but 7.75 GiB binary, and passes or fails depending on the reading |
| Recommended | 32 GB |
| Rough budget | platform ~3 GB · Ollama chat model ~6 GB · embedding model ~1 GB · each app environment ~0.5 GB |

At 16 GB, cap concurrent local instances at two and set the sandbox idle timeout to
10 minutes. **Hibernation (§11) is what makes the laptop case viable at all** — the
same mechanism that makes 500 apps affordable on UBC infrastructure is what keeps a
laptop from thrashing.

### TLS

Caddy's internal CA issues the certificates, but the root must be trusted in
**three** places (S7 — the earlier "two" missed one):

1. the **macOS keychain**, for browsers and `curl`;
2. **container** trust stores via `NODE_EXTRA_CA_CERTS`, for server-side SAML
   metadata fetches and LiteLLM calls;
3. the **host Node processes** — control plane, admin UI and console are host
   processes in the inventory above, and Node ignores the macOS keychain, so they
   need `NODE_EXTRA_CA_CERTS` exported too.

This is automated in `make seed`, but it is not silent: `security add-trusted-cert`
**prompts for a password** even under `sudo`. D12 should not be read as claiming
otherwise.

### Commands

| | |
|---|---|
| `make seed` | **The only step needing network.** Pulls digest-pinned base images **and pushes them into the local registry** — S1 found this is required, not incidental: BuildKit re-resolves every `FROM` against a registry on each build, and the Docker daemon's own cache is invisible to the rootless worker, so a base image that is merely pulled leaves the build failing offline. Blueprints therefore reference base images **from the local registry**, never from Docker Hub. Also warms Verdaccio with the blueprint's dependency closure, pulls Ollama models, installs the resolver file and trusts the CA. |
| `make up` | Boots the stack. Works offline after seeding. |
| `make reset` | Destroys all projects, volumes and registry contents; keeps the seed cache. |
| `make doctor` | **The reproducibility tool.** Checks Docker running and VM memory, Ollama up with the required models present, resolver file installed, CA trusted, ports free, disk space, and architecture. Every "works on my machine" report should start with its output. |

### The front-end in the local topology

The faculty-facing front-end is a first-class citizen of this stack (C1). It is
served at `app.manifest.internal` **through the same Caddy**, so cookie scope, CSRF
origin and SAML redirect origins match production rather than being accidentally
different on a bare Vite port.

**The reference console and the API share one origin.** `console.manifest.internal`
serves the console, and the edge forwards the control plane's paths on that same
origin — the versioned API (`/v1/…`, the event stream included) and the sign-in
endpoints — to the control plane. The console's session cookie, its CSRF origin and the
control plane's own SAML return URL (§9) are then one HTTPS origin, as they will be in
production, with no cross-origin requests and no CORS. The control plane's SP is
registered for that origin. Those forwarded routes refuse app and sandbox networks
(§12). **The faculty front-end's origin is `app.<production zone>` —
`app.manifest.internal` on the laptop** (settled 2026-09-27, ahead of Phase 3, because
the front-end project began against Phase 2's authoring slice; `app` is a reserved
label, §23). It keeps the same two rules: same-origin through the edge, and
unreachable from app code. The edge forwards the control plane's paths on it exactly
as on the console's; the control plane accepts a session on either origin, judging
each request against the origin it arrived on; and each origin keeps its own cookie,
so a person signs in on the origin they are using — which is why Manifest's own SP is
registered for both (§9).

Front-end developers are not required to run the platform. `manifest-mock` (§5,
§16) serves the published contract from fixtures — including scripted WebSocket
streams for build logs, deploy transitions and incidents — so the common case is
one process, not eight containers plus a language model.

**Sequencing for the front-end team:** the contract, the mock and the reference
console land in **Phase 1c** — so the team starts against an API that has already
been driven end to end by two real clients, not a paper contract. Production and
approvals arrive in Phase 2; the live agent loop needs sandbox `exec` and WS
streaming, so it is genuinely available in **Phase 3**.

### What offline AI does and does not prove

A 4–8B model through Ollama exercises the *mechanism* end to end: key minting,
budget enforcement, streaming, the agent's tool loop, incident-to-repair. It does
not represent the *quality* of an agent building a full-stack application, which at
that size will be poor.

**The local chat model must stream content**, and `make seed` pulls one deliberately rather than inheriting whatever the developer has in Ollama. It may be a non-thinking model, or a thinking model whose mapping switches thinking off with Ollama's own `think: false`, which a request cannot override the way it overrides `reasoning_effort`. A thinking model with thinking on streams its reasoning as `reasoning_content` deltas, which the toolkit's stream callback discards, so the console receives **zero chunks, an empty string and no error**. S3 measured 1,677 reasoning frames and zero content frames from a 4B thinking model asked to count to five, and the same model measured 0 content frames in 260 on 2026-09-24 before its mapping switched thinking off. `make verify` therefore asserts that a *streamed* completion through `default-chat` returns non-empty content, not merely that a completion succeeds, and the AI-path regression tier (§16) asserts that a request asking for reasoning cannot change that. The `-reasoning` names (§7) are the deliberate exception.

Offline mode is for verifying plumbing and for CI. A developer with network points
LiteLLM at a real provider by changing one line — which is exactly what LiteLLM's
model groups and §7's logical model names were chosen to make possible.

### Gates that cannot exist offline

| Gate | Local behaviour |
|---|---|
| `IamRegistration` in force (§9) | Admin override, **recorded as an override** in the audit log |
| `PrivacyAssessment` approved (§9) | Admin override, recorded |
| Pre-production rehearsal (D21) | Skipped; recorded |

The checklist is exercised in full and the deploy path is identical. What differs
is that three items are satisfied by a recorded human override rather than an
external system. The gate is never silently bypassed — an app that reached
production locally carries visible evidence of how it got there.

### Honest divergences from production

Stated so nobody discovers them at the wrong moment:

1. The control plane runs as a host process, not a container.
2. **The two Caddy listeners are real and separate** — `srv0` on `127.0.0.2:443` for
   sandbox, staging and the platform's own names (the console, the IdP, `edge.`), `srv1`
   on `127.0.0.3:443` for production — so a route bound to the wrong one is genuinely
   unreachable and §12's fail-closed claim is tested rather than modelled. **What
   remains divergent: both addresses are loopback on one host, so there is no network
   separation to enforce between them** — a process on this machine can reach either,
   and the separation production provides is topological where this one is only a
   listener assignment. The **readiness probe** reaches the public listener by port
   (`:8443` inside the container), because the container-side resolver answers one
   address for the whole zone; that port is in a probe URL and never in a
   faculty-facing one.
3. One Postgres server holds three databases; production separates them.
4. **Developer laptops are arm64 and UBC infrastructure is x86-64.** Laptop-built
   images are never promoted (§13); CI builds everything that leaves the laptop.
5. The Manifest IdP serves test users only; no real Shibboleth is involved (D6). **On
   the laptop it serves staging as well as the sandbox.** At UBC, staging signs real
   people in against UBC's staging IdP and reaches UBC's staging services (§9, §15).
   A laptop cannot reach those offline (C1), so a laptop's staging keeps the
   sandbox's fake sign-in and stand-ins, and proves nothing about a staging
   registration. Whatever rests on staging serving real people still holds on the
   laptop, because it is decided by the environment's kind and not by its IdP:
   staging's recent output is refused here too (§14).
6. `Driver.capabilities().isolationLevel` is `container`, the weakest level (§12).
   S6 measured that as **adequate for staging and production apps** on 2026-09-07;
   for **rooms**, S8 found it enough for a developer's machine and test accounts alone (§12).
7. **Embeddings through LiteLLM's Ollama path ignore `encoding_format`.** The
   OpenAI Node SDK (≥ 4.75) defaults the format to base64 and then decodes the
   reply unconditionally, so an `embed()` call that does **not** pass
   `encoding_format: 'float'` gets 192 near-zero values where 768 floats belong —
   with no error, in a test that otherwise passes. Blueprints pass it explicitly and
   §16 asserts the *dimension*, not merely that a vector came back. This is a
   silent-corruption divergence rather than a convenience one: a RAG index built
   without the option is garbage that reads as poor retrieval quality. Whether a
   commercial provider behind LiteLLM behaves the same way is unmeasured (S3).
8. **Platform and builder containers can reach the developer's own machine — app
   containers cannot.** **S7 narrowed this and S6 closed it for apps.** The zone
   resolves, for containers, to Caddy's address on the platform network rather than
   to the host gateway, so `*.manifest.internal` hands no container a route to the
   host. Beyond that, every **app** network is created `--internal`: it has no
   gateway at all, so the developer's machine is **unroutable rather than merely
   policed**. Measured 2026-09-07 (`docs/superpowers/spikes/S6-findings.md`): from an
   app network both `host.docker.internal:27017` and `:6333` fail at `curl` exit
   **6** — the name never resolves — while `:6333` answers exit **0** from a bridge
   container, so the ports are genuinely open and it is the app network that has no
   route.

   What remains is narrower and is what this divergence now covers: **platform
   containers and the builder** run on routable networks and Docker provides
   `host.docker.internal` and `gateway.docker.internal` there independently of our
   DNS, while a developer machine listens on far more than Manifest's ports
   (MongoDB, MySQL, other projects' databases; all three are live on the author's
   machine now). LiteLLM depends on that route by design — Ollama is a host
   application (§21). So this is a property of the platform's own containers, not a
   hole in tenant isolation, and §12's east-west denials are topology rather than
   policy for everything an app runs.


---

## 22. The public API and its reference clients

### Why this section exists

The faculty-facing front-end is a separate project (§5), which creates a specific
risk: an API designed in the abstract, discovered to be insufficient months later
by a team that cannot change it quickly. The countermeasure is to build a client in
this repo, in Phase 1, that drives the entire journey — and to constrain it so that
any gap in the API becomes a build failure rather than a conversation.

### The reference console (D22)

`console/` is a small web client with one job: **prove the public API is complete
and sufficient.** It is not the product.

**Quality bar: plain but presentable.** No design system, no branding, system
fonts, minimal CSS — coherent enough that a pilot faculty member can be walked
through it, obviously not polished enough that anyone mistakes its choices for
product decisions. The real experience is the separate front-end project's job.

**The rule that makes it work:** `console/` imports *only* the generated client
from `contract/`. A lint boundary and a test enforce this. If the console needs
something the API does not expose, the API is incomplete — and that is discovered
in Phase 1, while it is cheap, rather than in Phase 3 by a team blocked on it.

**A hard constraint on scope:** no capability may exist in the console that is not
available through the published API. The console never gets a shortcut.

### The journey it drives

Phase 1 — no AI authoring yet, since sandboxes arrive in Phase 3, so "describe your
app" is "choose a blueprint and a starter" (§25):

1. Log in with CWL (Manifest IdP, test user)
2. Create a project — name, blueprint and starter, and who it is for (§24)
3. Watch provisioning: repository created from the blueprint's skeleton and the
   chosen starter, `manifest.yaml` validated
4. Trigger a build; build logs stream live
5. Deploy to staging; instance state transitions stream live
6. Open the running app; log in with CWL *inside* it; write a note; ask the LLM
7. Request production; see `LaunchReadiness` (§13) with its blocked items and why

Phase 3 adds a chat pane, sandbox lifecycle and agent streaming — to the same
console, against the same API.

### Agent rooms (Phase 3)

A delegated token may hold **`agent:room`**, for its one project and never for production.
With it a client opens or wakes a room, reads and lists its rooms, sets what the app being
tried may ask of the models, writes files in, runs a program in it over a WebSocket, watches
its door over another, and stops or removes it. An administrator sees every room. The
operations are named in [the rooms' own design](./2026-12-29-agent-rooms-design.md).

### The third reference client: MCP (Phase 3)

`mcp/` is a thin MCP server over the published API, so any MCP-capable agent gets
Manifest as native tools and the knowledge pack (D25) as MCP resources. Subject to
the same import rule as the console: it may use nothing but `contract/`.

Its value is not only convenience. Console (human), CI script (automation) and MCP
(agent) are **three independent clients over one contract**, which is much stronger
evidence that the API is genuinely client-agnostic than two clients written by the
same person in the same week.

It lands in Phase 3, when sandboxes make the agent story real. The delegated token
model it depends on lands in Phase 1, because CI needs it regardless.

### The CI half comes free

The acceptance harness is a **script using the same generated client** (§16). Same
journey, same contract, headless, no browser automation. Two independent clients
over one API is also the cheapest possible evidence that the API is genuinely
client-agnostic rather than shaped around one consumer.

### API design principles (D23)

Flexibility for the future front-end is preserved by constraints, not intentions:

1. **Resource-oriented, never view-oriented.** No `GET /dashboard` returning a blob
   shaped for today's layout — that quietly makes the API a function of one UI, and
   the real front-end then cannot diverge without server changes. Resources, plus
   an explicit `?expand=` where round-trips genuinely hurt.

2. **One event stream per project, not polling.** Build logs, instance state
   transitions, incidents and approval decisions all flow over
   `WS /v1/projects/:id/events` (item 8). A polling API bakes in an assumption about UI shape;
   a stream lets a chat interface, a dashboard, a CLI or a notification bot all
   react to the same source.

3. **Agent-framework agnostic.** No agent SDK type appears anywhere in the API
   surface. Sandbox lifecycle, `exec`, file operations and output streams are
   exposed as primitives, so any harness — or a plain shell script — can drive
   them. Vibonarium pinned `pi` to `0.79.3` and recorded that SDK's release
   velocity as a standing hazard; that dependency must not reach this API.

4. **The API is the only integration point**, authentication included: an
   interactive session cookie for browsers, a scoped delegated token for agents,
   CLI and CI (D24). Nothing a client needs is available only through a side
   channel — including the **agent knowledge pack**, which is served over the API
   and versioned with its blueprint (D25) so a third-party agent can learn the
   platform's conventions without ever running inside it — **and the API's own
   documentation, served the same way, so that an agent learns how to drive the
   platform from the platform**.

5. **No server-held UI state.** The server owns domain state; clients own
   presentation state. Otherwise the API accretes fields like `sidebarCollapsed`
   and every client inherits one client's habits.

6. **Idempotency keys on every mutating action.** Clients retry, and users
   double-click. Creating a project twice because a request was replayed is the
   kind of defect that is trivial to prevent now and miserable to retrofit.

7. **Errors are machine-actionable** (§20): stable codes plus remediation hints, so
   an agent can correct itself rather than surfacing a wall of text to its user.

8. **The contract is versioned and generated from the routes** (§16). Drift between
   the implementation, the OpenAPI document and `manifest-mock` fails CI, so a
   front-end built against the mock cannot compile against a contract the real API
   does not serve. **The version is a major-version path prefix: every resource route
   and the event stream are served under `/v1/`.** A breaking change is a new prefix
   served beside the old one, never an edit to `/v1`. Endpoints that are not resources
   — the browser-mediated sign-in endpoints, whose URL is registered with the IdP (§9),
   and platform-internal endpoints such as the registry's token realm — sit outside the
   versioned contract, and the contract says so rather than omitting them silently.

9. **Long-running work answers at once and finishes on the event stream.** Starting a
   build answers `202` with the build running; its log lines stream as they are
   written and its end arrives as an event, so no client holds a request open for the
   length of a build. **A deploy is the stated exception**: it answers once the new
   instance serves or has failed with an Incident (§11), because that is seconds when
   healthy and bounded by the readiness timeout when not, and a deploy that answered
   before it knew would hand every client the same wait to rebuild. **So are archiving
   and deleting a project** (§11), for the same reason: each answers once its names are
   switched off and its instances retired — seconds, bounded by the drain — and a client
   that was answered before the app was down would hand every person the same wait to
   rebuild.

---

## 23. Hostnames and custom domains

§12 settles how a name *resolves*. This section settles what the names **are**, who
chooses them, and what it takes to put an app on a name the platform does not own.

### The three platform zones

Each environment kind is served from one zone, and the zone is **platform
configuration — one setting each**, not something derived from the app. The only
app-supplied part of any platform hostname is the project slug:

```
<slug>.<zone for that environment kind>
```

| Environment | UBC zone | Example |
|---|---|---|
| sandbox | `manifest.sandbox.apps.ltic.ubc.ca` | `chem-labs.manifest.sandbox.apps.ltic.ubc.ca` |
| staging | `manifest.staging.apps.ltic.ubc.ca` | `chem-labs.manifest.staging.apps.ltic.ubc.ca` |
| production (canonical) | `manifest.apps.ltic.ubc.ca` | `chem-labs.manifest.apps.ltic.ubc.ca` |

On the laptop the same three settings hold the `manifest.internal` equivalents
(`chem-labs.sandbox.manifest.internal`, `.staging.`, and
`chem-labs.manifest.internal`). All three were verified serving with a trusted
wildcard certificate in S7.
The zones differ between deployments; the derivation rule does not, which is what
lets the same code path build every hostname.

Because the app contributes only a slug that is already validated as
`^[a-z][a-z0-9-]{2,38}$` (§7), hostname construction cannot be steered by app
content. This is D15's reasoning applied to routing rather than to SAML: nothing
free-text reaches a hostname.

**Why the environment kind is in the zone and never a suffix on the label.** The
obvious alternative — one zone, with `{slug}-staging` and `{slug}-sbx-{id}` beside
`{slug}` — collides across tenants, because those suffixes are themselves legal
slugs. A project named `chem-labs-staging` and the staging environment of a project
named `chem-labs` both resolve to `chem-labs-staging`, and whichever was created
first owns the name. In a platform where faculty create projects self-serve, that is
squattable: register `chem-labs-staging` before someone registers `chem-labs`, and
their staging traffic arrives at your app. Putting the kind in the zone makes the
collision unrepresentable — `chem-labs.staging.<zone>` and `chem-labs-staging.<zone>`
are different names by construction, with no reserved-suffix list to maintain and
keep in sync with §7. This is the reasoning the two paragraphs above depend on, and
it is why §11's lifetime table now points here.

**Some labels are reserved, and a project cannot take them as its slug.** The Manifest IdP
(`idp`), the reference console (`console`), the separate front-end (`app`) and the admin
console (`admin`) are served at `<label>.<production zone>`, which is exactly the shape of a
production app's canonical hostname — so a project whose slug is one of those labels would
claim the platform's own hostname the day it reached production. Beyond the platform's own
names, a hostname is read by people as a claim about what is behind it, and some names are
looked up by software nobody pointed at them, and at a university a department's name reads
as the department. The reserved list therefore has six groups, each with its reason:

| Group | For example | Why |
|---|---|---|
| **Manifest's own surfaces** | `idp` `console` `app` `admin` `api` `www` `manifest` `docs` `status` | the platform serves, or will serve, these names itself |
| **Sign-in and identity** | `login` `signin` `sso` `saml` `cwl` `shibboleth` `account` `password` | a UBC-looking hostname that reads as a sign-in page is a phishing page whether or not anyone meant it to be |
| **Environments and infrastructure** | `sandbox` `staging` `production` `test` `demo` `edge` `proxy` `registry` `mail` `vpn` | reads as a tier or a platform component rather than as one person's app |
| **Names software looks up automatically** | `wpad` `isatap` `autodiscover` `autoconfig` `mta-sts` `openpgpkey` | proxy auto-discovery, IPv6 transition, mail-client configuration, mail transport policy and key discovery resolve these names without being asked to — a project holding one could receive traffic, and credentials, meant for something else |
| **UBC — the University, its campuses and its shared services** | `ubc` `ubco` `ubcv` `okanagan` `vancouver` `canvas` `workday` `kaltura` `ipeer` `slack` `teams` `arc` `sauder` `allard` `ctlt` `ssc` | reads as the University itself, one of its campuses, a service it runs for everyone, or a unit by its everyday name |
| **UBC — academic units** | `chemistry` `chem` `computer-science` `cpsc` `faculty-of-science` `law` `nursing` `psyo` | every faculty, school, college, department and course subject in UBC's academic calendars, by name **and** by abbreviation — a hostname made of one reads as that unit's own official service. **Generated from the calendars, not typed** (below) |

Labels shorter than three characters (`id`, `ns`, `mx`) need no entry: §7's slug rule
already refuses them. **Matching is on the whole label**, never a prefix or a substring — a
prefix list would refuse `login-help-desk` and `test-prep`, which are legitimate course
tools, and a lookalike such as `cw1` is an administrator's review, not a rule.

The list is **platform configuration held in one place — `infra/reserved-labels/`**, where each
label carries a sentence saying what it stands for, which is what the slug check returns. The
first five groups are hand-maintained and extended by administrators (`labels.yaml`). The UBC
academic group is **generated** from the Vancouver and Okanagan academic calendars'
course-subject and faculty listings (`ubc-academic.yaml`, by `generate-ubc-academic.mjs`), because
UBC adds and renames units: an administrator re-runs the generator, reviews the diff and commits
it, and the generator refuses to write a list shorter than the calendars yielded when it was
written, so a redesigned page cannot silently un-reserve a department. On 2026-09-16 the six
groups held **755** labels, 678 of them generated. A test fails when the edge serves a platform
name the list does not contain. **Adding a label never
renames an existing project**: a project that already holds a newly reserved label keeps it,
and is reported to administrators (§26) to be handled with its owner. This is not the
reserved-suffix list rejected above: that one would have had to track every legal slug; this
one names a bounded set of labels, each for a stated reason.

**One sandbox environment per project at a time**, so its hostname is stable and
predictable. Concurrent sandboxes, if they are ever needed, take a suffixed slug;
the zone scheme does not change.

### Checking a slug before creating a project

Every client that creates projects — the reference console, the separate front-end, an agent
— should be able to tell a person whether a name will work **while they are typing it**, not
after they submit. So the API offers one read that answers exactly the question project
creation will:

`GET /v1/slugs/{slug}` → `{ "slug": "…", "available": true }`, or `"available": false` with
`"reasons"`: a list of `{ code, message, hint }` in §20's error shape.

- **One function answers both.** The check and project creation (and any rename, §7) call the
  same validation, so the codes cannot disagree: the slug rule (`SLUG_INVALID`), a reserved
  label (`SLUG_RESERVED`, whose message says what the label stands for and why its group is
  reserved — *"`chem` is UBC's course subject code for Chemistry"*), and a slug another project
  holds (`SLUG_TAKEN`). A check is advisory — creation checks again, and a name taken between
  the two is refused at creation with the same code.
- **A `200` either way.** The request succeeded; the answer is about the name. A `4xx` would
  make "this name is taken" indistinguishable from "you are not allowed to ask".
- **Authenticated, rate-limited, and it says nothing about the holder.** A taken slug is
  `SLUG_TAKEN` and nothing more — no owner, no project id, no environment — because a global
  namespace already reveals that a name exists to anyone who tries to create it; the check
  must not reveal anything creation does not. It is covered by §16's authorization contract
  suite like every other route, and a delegated token (D24) may call it.

### Certificates for the platform zones

One wildcard certificate per zone — `*.manifest.sandbox.apps.ltic.ubc.ca` and the
other two — covers every app in that tier, because every platform hostname is
exactly one label deep. Three certificates for the whole fleet, renewed centrally,
with no per-app issuance on the critical path of a deploy. On the laptop, Caddy's
internal CA serves all three (§21).

### The canonical hostname is permanent (D26)

Every project has a production canonical hostname from the moment it exists, and it
never changes. A custom domain is **added alongside it**, never in place of it.

Three things depend on that permanence:

- The SP `entityID` and ACS URL registered with UBC IAM (§9). These must be stable
  for the life of the app; a rotating hostname would mean a rotating registration.
- Health checks, internal tooling and the event stream, which should not care what
  a faculty member typed into a domain field last week.
- Failure behaviour. If a custom domain lapses, is mistyped, or its department
  restructures its DNS, the app degrades to *a working app on an ugly URL* rather
  than to an outage.

`Route.kind` distinguishes the two. Both point at the same instance; only the
canonical route is created automatically.

### Custom production domains

A custom domain is production-only, and only on the public listener. Sandbox and
staging are bound to the internal listener (D12) precisely so they cannot be
reached from outside UBC, and a custom domain is a request to be reachable — the
two are contradictory, so the API rejects the combination rather than quietly
ignoring it.

**Lifecycle.** `Domain` moves through `pending → verified → attached`, with
`failed` and `detached` as exits:

1. **Requested.** The owner enters `labs.chem.ubc.ca`. Manifest allocates a
   verification token and shows the two records to be created — worded as a request
   the owner can forward to whoever runs that zone, since a faculty member almost
   never controls departmental DNS themselves:

   ```
   labs.chem.ubc.ca.                       CNAME  chem-labs.manifest.apps.ltic.ubc.ca.
   _manifest-challenge.labs.chem.ubc.ca.   TXT    "manifest-domain-verification=<token>"
   ```

2. **Verified.** Manifest polls until both records resolve. The CNAME proves
   traffic will arrive; the **TXT proves *this project* was authorised to claim the
   name**, which the CNAME alone does not — without it, a department that had
   already pointed a name at the platform could have it claimed by whichever
   project asked first.

3. **Attached.** Attaching is a change to the public edge, so it is done by an
   **administrator in an interactive session** (D14) and is never available to a
   delegated token — the owner requests, an admin attaches.
   Certificate issuance happens here, and it works by construction: the CNAME
   already directs the ACME challenge at the edge that is answering it. Verification
   and issuance are one event rather than two independent failure modes.

**Apex domains and departments that cannot CNAME** take the upload path: an A
record to the public edge plus a certificate supplied by the department or by UBC
IT. This is not a loophole. Uploaded certificates are tracked with an expiry date
and alarmed months ahead, exactly as SP certificates are under D20 — an unnoticed
expiry silently kills a live course application mid-term, and it does not matter
whether the certificate was issued automatically or by hand.

**After attachment, checking continues.** DNS blips, so a failed check does not
detach anything; it marks the custom route degraded, notifies the owner, and leaves
the canonical route serving. Detachment is always an explicit human action.

### Choosing a domain must precede IAM registration (D27)

**This is the ordering constraint faculty are most likely to get wrong, and it is
expensive.** For an app with `auth.provider: cwl`, the ACS URL is part of what UBC
IAM registers (§9, D15), and it must carry the hostname the browser is actually on
or the assertion will not be accepted. So:

- The custom domain question is asked **at registration time**, inside the launch
  readiness flow — not offered later as a convenience setting.
- Adding or changing a custom domain after registration is an **IAM change
  request** with the same multi-week external turnaround as the original (C4).
  Manifest generates it and tracks it like any other, but it cannot make it fast.
- Apps with `auth.provider: none` have no such constraint and may add, change or
  remove custom domains freely.

The platform states this at the moment of choice rather than discovering it at
launch. A five-second decision in week one otherwise costs a month in week twelve.

### What this adds to launch readiness

`LaunchReadiness` (§13) gains a domain item: either *canonical only — no action* or
*custom domain verified and attached*. For a CWL app it is ordered **before** the
IAM registration item, because the registration consumes its answer.

---

## 24. Audience and scale

C3 says faculty never see infrastructure. That has been read so far as "no YAML, no
containers", but it applies just as much to capacity: a faculty member can answer
*who is this for*, and cannot answer *how many replicas*. This section is C3
applied to sizing.

### Two questions, asked of a human (D29)

Both live on the `Project`, set through an interactive session, and **neither is a
`manifest.yaml` field**:

**How many people?**

| `scale` | Means | Rough ceiling |
|---|---|---|
| `solo` | Me, or me and a few colleagues | ~25 |
| `class` | One course section | ~400 |
| `large_course` | A large course, or several sections | ~5,000 |
| `public` | Anyone with the link, including people outside UBC | unbounded |

**Do they all arrive at once?**

| `burst` | Means |
|---|---|
| `steady` | Usage spreads across days — a booking tool, a reference app |
| `synchronised` | Everyone arrives inside a few minutes — used live in a lecture, or opened the moment registration does |

Burstiness is asked separately because it is a different engineering problem with
the same headcount: 200 students across a week is trivial, and 200 students at
10:03 on Tuesday because the URL went on a slide is not.

**Why not in `manifest.yaml`.** Two reasons, and the second is the load-bearing
one. First, it is a statement about people rather than about code, so it does not
belong in a file that describes the app. Second, `manifest.yaml` is
**agent-writable**, and capacity costs real money — a field an agent can edit is a
field an agent can be talked into multiplying twentyfold. Under D14 that makes it a
human decision by construction.

### What each answer actually changes — production only

| | `solo` | `class` | `large_course` | `public` |
|---|---|---|---|---|
| Instances | 1 | ≥2 | ≥3 with headroom | ≥3 with headroom |
| Hibernation (§11) | yes | not during term | never | never |
| Backups | weekly | daily | daily | daily |
| Alerting | none | health only | health + saturation, paged | health + saturation, paged |
| Edge rate limiting, per address, per minute (§20) | 600 | 6,000 | 12,000 | 6,000, plus abuse controls |
| Extra launch gate | — | — | load rehearsal | load rehearsal + security review |

**Instances are exactly 1, 2, 3 and 3**, each at the manifest's own resources —
*headroom* is the third instance, which carries the app while another is replaced or
has died. Production's count is read from the audience at each deploy; a faculty app
runs correctly on several because it keeps nothing a person needs in its process's
memory — its sessions are in its own database (§8, the blueprint).

`burst: synchronised` additionally pre-warms capacity ahead of a window the owner
declares, because **wake-on-request (§11) is correct for `solo` and wrong here** —
a cold start is invisible to one person checking a tool on Thursday and is a failed
lecture for 200 people at 10:03. The two features are not in tension; they serve
different rows of the same table.

`public` carries the extra scrutiny not because of headcount but because its users
are unauthenticated, which removes CWL as an accountability layer and widens §3.5's
"student using a manifested app" actor to anyone.

### Sandbox and staging ignore all of it

Both are always one small instance that hibernates when idle, whatever the project
says — with exactly one exception, the rehearsal below. That keeps iteration cheap
and the fleet's idle cost near zero, but it means **staging does not test load by
default**, and that divergence must be stated rather than discovered.

The mitigation mirrors D21's IdP rehearsal: for `large_course` and `public`, launch
readiness includes a **load rehearsal** against staging with production-shaped
capacity temporarily granted. An app whose first contact with its real audience is
launch day will fail on launch day, and that is as true of capacity as it is of
identity.

**The owner or a collaborator runs it** — or an administrator, giving their reason
(§26) — as D21's rehearsal is run, in their own session and stepped up, and it is
one at a time across the platform; while it runs, nothing else is deployed to that
app's staging. Manifest redeploys the release serving staging **in production's
shape for the audience** — its instances, at production's resources, behind one
balanced route — and puts the audience's arrival on it through the edge: for
`large_course` and `public`, **500 people arriving within a minute and staying five
minutes** (`synchronised`) **or arriving over five minutes** (`steady`). **Each
arriving person asks for three pages — the app's front page, its health path and
its sign-in — and then one every ten seconds while they stay; no page's images or
scripts are fetched.** So `synchronised` is **75 requests a second for the first
minute, then 50 a second for five minutes**, and `steady` is **10, 20, 30, 40 and
50 a second, a minute each**. It **passes** when at least 99% of requests are
answered — **anything but a server error, the edge's own rate limit or a
timeout** — the 95th percentile is under two seconds, and every instance stays
healthy with no exit and no out-of-memory exit; **a generator that reached less
than nine-tenths of the rate asked is a failure, never a pass.** Then staging is
given back its own shape. The numbers are platform settings (§26), these their
defaults. The item is met by the newest passing rehearsal of the release that would
launch, at the audience — its scale and its burst — it was run for; after launch,
it is asked again only when the audience is raised.

### Audience is not `resources`

`manifest.yaml`'s `resources` block sizes *one instance* and is bounded by the
project quota (§7); audience decides *how many of them run in production* and
under which policies. The two compose and neither
subsumes the other — which is why one is a spec field the agent may write and the
other is not.

### Changing the answer

Upward is a request an admin approves, because it consumes shared capacity and
budget; it appears in the admin queue (§26) with the owner's justification.
Downward is immediate and needs no approval. Both are recorded with actor and
timestamp on the project, so "why is this app running three instances" always has
an answer.

---

## 25. Blueprints as a pluggable catalogue

A blueprint is Manifest's equivalent of a Coder template: an admin-published,
versioned definition of what a generated app looks like. §18 keeps "one blueprint
in v1" and keeps auto-detection a non-goal. This section is about making the second
blueprint a **new folder rather than a rewrite** (D30).

### The failure being prevented

Ship one blueprint with no descriptor and the platform grows implicit Node
assumptions in the builder, the health-check convention, the service catalogue and
the injection contract — none written down, all load-bearing, and every one of them
discovered the week someone asks for Python. The cost of avoiding this is small
precisely because there is currently one blueprint to describe.

### The descriptor

Each blueprint ships a `blueprint.yaml` at its root, parsed into `Blueprint.descriptor`:

```yaml
blueprint: node-ts-mongo
major_version: 2
listed: true                      # false: the platform's own test fixture; listBlueprints omits it, and it still resolves
schema_versions: [1]              # manifest: versions this blueprint understands

runtime:
  language: typescript
  base_image: <digest-pinned reference>
  default_port: 3000
  health_path: /healthz
  run_as_uid: 10001

provides:
  services: [mongo, qdrant]       # service types this blueprint can bind
  auth_providers: [cwl, none]
  ai: true

defaults:
  resources: { cpu: 0.5, memory: 512Mi, pids: 256, disk: 2Gi }

injection:
  contract: v1                    # which §8 table this blueprint reads

dockerfile: ./Dockerfile.tmpl     # blueprint-managed, per D13
knowledge_pack: ./agents/         # served over the API, per D25

starters:                         # complete apps a project can start from
  - name: proof-app
    path: ./starters/proof-app/   # laid over the skeleton at project creation
    summary: CWL sign-in, a private note, and a question answered from your notes
```

**A blueprint the platform keeps for its own tests declares `listed: false`**: it is never
offered to a person or an agent choosing where to start, and a project already made from
it keeps building.

### Starters

A **starter** is a complete, deployable application published with a blueprint and
laid over its skeleton when a project is created — the Phase 1 stand-in for "describe
your app" (§22). The skeleton stays what it is: the minimal base an agent builds on,
carrying the blueprint's auth component, AI wiring and pinned dependencies. A starter
adds an app's own code and a `manifest.yaml` that declares what that app needs.

- **Copied once, never linked.** The files land in the new project's repository as its
  first commit, and the project owns them from then on; a later change to the starter
  changes no existing project.
- **Validated when the blueprint is loaded** — its `manifest.yaml` against §7 and against
  the blueprint's own descriptor — so a starter that cannot pass validation is never
  offered.
- **Published by administrators with the blueprint** (below), and versioned with it.
- **`node-ts-mongo@1`'s first starter is §16's proof application**, so §22's step 6 —
  sign in inside the app, write a note, ask the LLM — is reachable from a project a
  person created in the console.

### What this changes in the control plane

**Validation becomes two stages.** Schema validation (§7) is unchanged. It is
followed by a **compatibility check against the blueprint's descriptor**, which
produces errors of a distinctly more useful kind:

```
blueprint node-ts-mongo@2 cannot bind service type "postgres"
  (supported: mongo, qdrant)
blueprint node-ts-mongo@2 does not support auth.provider "cwl"
```

**Project creation seeds from the descriptor**: the new repository's first commit is the
blueprint's skeleton with the chosen starter laid over it (above), and that commit's
`manifest.yaml` is what step 3 of §22's journey validates.

**And four assumptions become lookups**, which is the whole point: the builder asks
the descriptor for the language and base image rather than knowing them; the health
check asks for the path rather than defaulting to `/healthz`; the service catalogue
is intersected with `provides.services` rather than being global; and the injection
contract is a version the blueprint names rather than the only table that exists.

`spec/` therefore exposes `checkBlueprintCompatibility(spec, descriptor)` alongside
its existing schema validation, and no module outside `blueprints/` names a
language.

### Publishing and versioning

Blueprints are published by administrators, never by faculty and never by an agent
— they are the one artifact in the system that *is* reviewed on every change (§20),
and that property only holds while the set of people who can change them is small.

Apps pin a major version. A major bump is already one of §7's seven sensitive
fields, so moving an app to a new blueprint major re-escalates to approval (D9);
under D13 the blueprint *is* the build definition, so this is a change to every
layer beneath the app and is gated accordingly.

**v1 ships exactly one catalogue entry.** The registry, the descriptor and the
version pinning all exist anyway, because they are what make entry two cheap.

---

## 26. The admin console

§5 places `admin-ui/` in this repo and §17 lands it in Phase 2. This section says
what it is for.

### Administration is a role, not a second API (D31)

The admin console consumes the same public API as `console/`, `mcp/` and the CI
harness, with administrative capability granted by role. A private admin API would
drift from the public one, and would become the place where capabilities
accumulate that faculty clients then cannot have — the exact failure D22's import
rule exists to prevent. The import boundary that binds `console/` binds
`admin-ui/`.

Cross-project and fleet-wide reads are therefore **admin-scoped endpoints on the
public API**, documented in the same OpenAPI document as everything else.

### The primary screen is the queue

Not the fleet list. Manifest's design deliberately routes a specific, enumerable
set of actions through human judgement — C4, D9, D14, D19, D24, D27, D29 — so the
number of people waiting on an administrator is the platform's central operational
metric rather than an afterthought.

Every queue item is derived from an entity that already exists:

| Queue item | Source | Decided by |
|---|---|---|
| Release awaiting approval | `ApprovalRequest`, answered by an `Approval` (D9) | admin |
| Confirmation of a delegated-token action | `PendingAction` (D24) | the requesting user, in *their* queue — listed here because it is the same mechanism |
| IAM registration to submit or amend | `IamRegistration` (D19): `sent` — the owner sent it, for the team to submit to UBC IAM; `sent` from `active` — a change for the team to file with UBC IAM; `submitted`, or a change request filed — with UBC IAM, for its answer to be recorded | admin + UBC IAM |
| Privacy assessment to submit | `PrivacyAssessment` (D19): `sent` — the owner sent it with their answers, for the team to submit to the Privacy Office; `submitted` — with the Office, for its answer to be recorded | admin + Privacy Office |
| Verified domain awaiting attach | `Domain` (D28) | admin |
| Audience upgrade request | `Project.audience` (D29) | admin |
| Launch item needing an override | `LaunchReadiness` | admin, recorded as an override |

Each item shows what is being asked, by whom, what changes if it is granted, the
diff where there is one, and **how long it has waited**. The console's headline
health number is the age of the oldest item, because a queue that is merely long is
working and a queue that is stale is not.

**The Manifest team is told, not left to look.** When an owner sends a launch record
(§9), or asks for a release's sign-off (§13), Manifest emails the team's address — one
address, set as deployment configuration — saying which app, what was sent or asked,
and by whom, with a link to the item in the admin console. The email carries nothing a
person wrote: not the draft, not the owner's answers, not a sign-off request's note.
Those are read in the console, where reading is authorised and audited. An email that
cannot be delivered is logged and changes nothing else: the queue is the record, and
the email is how the team hears of it.

### The other screens

- **Fleet** — every app: owner and department, environments and their state, current
  release digest, audience tier, domains, last deploy, open incidents, AI spend this
  month.
- **People** — every user, role, the projects they own or collaborate on, last seen,
  and their outstanding delegated tokens.
- **Spend** — AI spend by project and by end user, which D8's per-user attribution
  already produces. Answers "which of 300 students spent the budget" without a
  bespoke report. It also shows what the platform spends on intake (§10): the month's
  spend against the intake budget, and the spend by person.
- **Platform settings** — the values §10 leaves to an administrator. They are the
  monthly agent budget's default and any one person's, and the intake model, whose
  change is a change to the model catalogue and takes its step-up (§20), and the capable
  model's provider, model and level, and its fallback, the AI Gateway's address and the catalogue
  entries it answers (§7), and whether the building agent of a project above the capable model's
  level may call it (§7), each of whose changes is a change to the model catalogue too, with its
  step-up. They are
  also intake's bounds: a key's cap and life, the keys a person may start in a day,
  and the platform's monthly intake budget. And the load rehearsal's profile and pass
  mark (§24). Each change is audited with its actor
  (below).
- **Health and risk** — open incidents (§14); certificates expiring within 90 days,
  covering both SP certificates (D20) and uploaded custom-domain certificates
  (D28); policies a driver reports it cannot enforce (§12 `capabilities()`); failed
  vulnerability scans (§20); apps still pinned to a superseded blueprint major.
- **Audit** — the append-only log (§20), filterable by actor, project and action.

### Non-repudiation

Every administrative action is audited with its actor. **An administrator who is not a
member of a project and uses an owner's capability on it** — deploying, committing,
setting a secret, adding or removing a person, renaming, archiving, restoring or
deleting, running the rehearsal, starting an agent session, answering someone's agent,
minting a token — **additionally gives a reason, sent with the request** (the
`Manifest-Admin-Reason` header), and is refused without one. The reason is stored with
the audit entry beside the actor, and shown to the project's people in their event
stream. An administrator's own duties — approving or rejecting a release, recording
UBC's answers (§9), and setting a project's quota — are theirs by definition, already
name them, and need no reason beyond what their own records ask; an administrator who
is a member of the project is asked no reason for what their own role on it allows —
beyond it (deleting, archiving or restoring, managing people, promoting, as a
collaborator), they act as an administrator and give one; a read is not an action. A token an
administrator mints on another person's project is minted with a reason, and its later
actions name the token. §3.5 lists insider risk as a real threat with a stated need
for non-repudiation; this is where that is discharged.

### Scope

An operations tool for the team running the platform: a queue, tables, filters, and
the actions the API exposes, on the same public API as every other client (D31). It is
designed with the same care as the faculty product and shares its vocabulary — the
same states, and the same way of naming who a wait belongs to — while showing its
reader exactly the infrastructure detail C3 keeps from a faculty member. It does
**not** inherit `console/`'s deliberately plain quality bar: that bar is what keeps
the reference console a reliable proof that the API is complete (§22), and it stays
there.

---

## 27. The showcase and forking

`Project.visibility`, `Project.published` and `Project.forked_from` have been in the
domain model since §6 with no section describing what they are for. This is that
section.

### The problem it solves

Forty faculty members will independently describe a rubric tool, a queue, a booking
page. Each description will be slightly different, each build will burn model
budget, and each result will be reviewed, registered and assessed separately. The
platform's most valuable asset after its first year is not any single app — it is
**the set of apps that already work and have already been through review.**

### Publishing

An owner may publish a project to the showcase. Publishing exposes, to every
authenticated Manifest user:

- the description, the blueprint, and the `manifest.yaml` — what it needs, in
  platform terms
- a screenshot or short description supplied by the owner
- provenance: what it was forked from, and how many projects have forked it
- whether it is live, and roughly what audience it serves (`Project.audience`)

Publishing exposes **no data, no secrets, no logs, no user list and no running
instance.** A published project is a description and a recipe, never a running
system — the showcase is a catalogue, not a hosting tier.

`visibility` remains the access control on the project itself; `published` is the
separate act of listing it. The two are deliberately not one flag: an owner may
want colleagues to collaborate on a project without it appearing in an institutional
gallery, and may want a gallery entry for an app whose repository stays closed.

### Forking (D32)

Forking creates a **new project owned by the person who forked it**, seeded from the
source project's code and `manifest.yaml`, with `forked_from` set.

What a fork carries: the code, the spec, the blueprint pin, the description.

**What a fork never carries**, and this is the whole of the security argument:

| Not copied | Why |
|---|---|
| The database and its contents | The source app's data is its owners' and often its students'. A fork is a new app with an empty database, always. |
| Secrets | Envelope-encrypted per project (§12). A fork gets none and must supply its own. |
| The SP keypair and IAM registration | Registered to a specific `entityID` and ACS URL for a specific app (§9, D15). A fork is a different app and needs its own registration; copying one would mean two applications presenting the same identity to UBC. |
| The privacy assessment | Assessed against a specific owner, audience and purpose. A different course with a different roster is a different assessment. |
| Custom domains | Verified against a specific project (§23, D28). |
| `Project.audience` | Reset to unanswered. A tool built for 14 people being forked for 900 is exactly the case the question exists to catch. |
| Production approval | A fork has never been approved. It starts at the beginning of the gate. |

A fork therefore **inherits the work and none of the trust.** That is the correct
default: the expensive part of the source project was the design and the code, and
the parts that are not copied are precisely the parts that are specific to a person,
a cohort and a purpose.

### What forking does inherit, usefully

The generated PIA draft and registration package for a fork are seeded from the
source project's approved ones. The owner still reviews, signs and sends their own
— but they start from a document that a reviewer has already accepted for a
substantially similar app, rather than from nothing. Over time this is where most of
the showcase's value accrues.

### Scope

Phase 2, alongside production environments and approvals. The showcase is a list, a
detail page and a fork button; curation, ratings, categories and search beyond a
text filter are explicitly out of scope until there is enough in it to need them.
