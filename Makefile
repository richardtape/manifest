# The whole developer interface. C1's bar is that a new developer reaches a
# working loop from a clean checkout, so every target here is part of that claim.
SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help
# --env-file is required: Compose resolves a bare `.env` against the compose
# file's directory (infra/), not the repo root. See infra/lib/common.sh.
#
# LITELLM_DIGEST is read from infra/images.lock and passed in the ENVIRONMENT,
# which Compose resolves ahead of --env-file. Deliberately not written into
# .env: images.lock is already the one place digests live (`make seed` writes
# it), and a copy in .env would be a second source that drifts the first time
# somebody re-seeds without re-running this. Empty until `make seed` has run,
# and compose.yaml's `:?` then says so by name.
LITELLM_DIGEST := $(shell awk '$$1 ~ /berriai\/litellm/ {print $$2}' infra/images.lock 2>/dev/null || true)
# See infra/lib/common.sh for why the fallback is a digest that cannot exist.
LITELLM_DIGEST := $(or $(LITELLM_DIGEST),sha256:0000000000000000000000000000000000000000000000000000000000000000)
COMPOSE := LITELLM_DIGEST=$(LITELLM_DIGEST) docker compose -f infra/compose.yaml -p manifest --env-file .env

.PHONY: help seed refresh-vulndb up down reset github-up github-down github-conformance doctor verify demo demo-identity demo-ai demo-redeploy demo-journey demo-token demo-production demo-releases demo-capacity demo-load demo-github demo-authoring demo-frontend demo-launch demo-faculty-ready demo-gateway demo-levels demo-console admin-ui demo-admin ci-acceptance host-setup host-undo

# Every compose target needs .env to exist — `--env-file` on a missing file is a
# hard error, not a warning. `make seed` also writes it; this makes `make up` on
# a fresh clone explain itself instead of failing inside Compose.
.env:
	@cp .env.example .env && echo "created .env from .env.example"

help:  ## Show this help
	@grep -E '^[a-z-]+:.*?## ' $(MAKEFILE_LIST) \
	  | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

seed: .env  ## The only step needing network. Run once, then work offline.
	@bash infra/seed/seed.sh

refresh-vulndb:  ## Refresh the vulnerability database — weekly, with the network on. Touches only manifest-grype-db.
	@bash scripts/refresh-vulndb.sh

doctor:  ## Can this machine run the platform? Works with nothing up.
	@bash scripts/doctor.sh

verify:  ## Is the running platform correct? Needs `make up` first.
	@bash scripts/verify.sh

up: .env  ## Boot the platform. Works offline after `make seed`.
	@bash infra/lib/ensure-alias.sh
	@bash infra/lib/ensure-edge-relay.sh
	@bash infra/lib/ensure-registry-auth.sh
	@bash infra/lib/ensure-idp-keypair.sh
	@bash infra/lib/ensure-cp-sp-keypair.sh
	@bash infra/lib/ensure-master-key.sh
	@bash infra/lib/ensure-github-fake.sh
	@$(COMPOSE) up -d --wait
	@bash infra/lib/ensure-caddy-config.sh
	@bash infra/lib/ensure-mirror-config.sh
	@bash infra/lib/ensure-idp-sql.sh
	@bash infra/lib/ensure-app-role.sh
	@echo
	@echo "  platform up. Next: make doctor && make verify"
	@echo "  edge: https://edge.manifest.internal/   console and API: https://console.manifest.internal/v1/"

# `--profile github`: a bare `compose down` EXITS 0 and leaves a profiled service running,
# with the platform network "still in use" (measured 2026-09-24, the D5 plan's [M13]) — so
# without it the GitHub fake would survive `make down` and nothing would say so.
down:  ## Stop everything. Data, seed cache and CA survive.
	@$(COMPOSE) --profile github down

github-up: up  ## D5 driver 2's GitHub fake (profile github), on 127.0.0.1:7110.
	@$(COMPOSE) --profile github up -d --wait github-fake
	@echo "  GitHub fake up on http://127.0.0.1:7110 — start the control plane with MANIFEST_SOURCE_DRIVER=github to use it"

github-down:  ## Stop the GitHub fake. Its repositories survive until `make reset`.
	@$(COMPOSE) --profile github stop github-fake

# REAL GitHub, at Rich's yes and with the network on, EACH TIME: it creates two private
# repositories in his organisation and deletes them (the D5 plan, Task 6). SKIPPED — not a
# failure — without a registered App or the network.
github-conformance:  ## The GitHub fake checked against REAL GitHub. Opt-in; network; Rich's yes.
	@bash scripts/github-conformance.sh

# manifest-verdaccio-storage is deliberately NOT destroyed, for the same reason
# manifest-caddy-data is not: it is seed output, not project state. Its config
# says "cache: true IS the offline story", and re-warming it needs the network,
# so wiping it would make `make reset` quietly break C1's offline claim.
# The registry IS wiped because it also holds per-app images; the base images
# are pushed back afterwards from the daemon, which needs no network.
reset: .env  ## Destroy projects, volumes and registry contents. KEEPS the seed cache and the CA.
	@echo "This destroys all project data, the registry contents, the databases and the GitHub fake's repositories."
	@echo "It KEEPS infra/images.lock, the Ollama models, the npm mirror cache and the Caddy CA."
	@read -p "Type 'reset' to continue: " ans; [ "$$ans" = reset ] || exit 1
	@$(COMPOSE) --profile github down
	@docker volume rm -f manifest-pgdata manifest-registry-data manifest-buildkit-cache manifest-github-fake-data 2>/dev/null || true
# Per-app resources. `mf-` is ours and per-app; `manifest-` is the platform's;
# everything else on this machine belongs to somebody else and is NEVER touched —
# `docker-simple-saml-saml-idp-1`, `qdrant-local-dev`, `mongodb` and
# `mongo-express` in particular. `make verify` asserts all four are still present
# afterwards, because a typo in the filter below would remove somebody's work and
# nothing else would notice.
#
# The filter is Docker's `name=^mf-`, not a `grep`, and `-I{}` gives ONE
# invocation per resource so a single stubborn container does not abandon the
# rest. NO `xargs -r`: it is GNU-only and BSD xargs already handles empty input.
# `-v` REMOVES THE CONTAINER'S ANONYMOUS VOLUMES with it. Without it this target
# is itself a source of defect 24's leak, which the driver was fixed for in Task 6:
# `mongodb/mongodb-community-server` declares BOTH `/data/db` and `/data/configdb`
# as VOLUMEs and only the first is bound to a named one, so every service container
# removed without `-v` orphans an anonymous volume. Measured 2026-09-07: six left
# behind by this session's resets. The named `mf-…-data` volumes are removed
# separately below, deliberately — that is D3's data and its removal is the
# `reset` verb's whole point.
	@docker ps -aq --filter 'name=^mf-' | xargs -I{} docker rm -f -v {} 2>/dev/null || true
# DISCONNECT THE PLATFORM NEIGHBOURS FIRST. `ensureAppNetwork` attaches
# manifest-caddy and manifest-dns-containers to every app network by design (the
# edge is the only thing that can reach an app, and an --internal network cannot
# forward a DNS query off itself), so `docker network rm` fails with "has active
# endpoints" while they are up. This target happens to work anyway because
# `down` runs above and stops them — but that makes correctness an accident of
# ordering, and the `|| true` below would hide the failure completely. Measured
# 2026-09-07: five app networks survived a cleanup that reported success.
	@for n in $$(docker network ls --format '{{.Name}}' | grep '^mf-'); do 	  for c in $$(docker network inspect $$n --format '{{range .Containers}}{{.Name}} {{end}}'); do 	    docker network disconnect -f $$n $$c 2>/dev/null || true; 	  done; 	done
	@docker network ls -q --filter 'name=^mf-' | xargs -I{} docker network rm {} 2>/dev/null || true
	@docker volume ls -q --filter 'name=^mf-' | xargs -I{} docker volume rm -f {} 2>/dev/null || true
	@echo "  re-mirroring base images into the fresh registry (no network needed)"
	@$(COMPOSE) up -d --wait registry >/dev/null
	@bash infra/seed/mirror-images.sh
	@echo "reset done. THE DATABASE IS EMPTY: re-apply migrations before \`pnpm test\`"
	@echo "  or the control plane — RUNBOOK's 'Running the control plane' has the command."
	@echo "infra/secrets/ was NOT removed — master.key seals every stored secret,"
	@echo "and the fake GitHub App's credentials live beside it (§20's one custody class)."
	@echo "Destroying master.key is not a reset: every stored secret is sealed to it (§20)."
	@echo "manifest-caddy-data was NOT removed — the trusted CA lives there,"
	@echo "and the mirrored base images are back, so the machine is still offline-capable."
	@echo "Run: make up"

demo: up  ## P3's acceptance: the fixture app from a bare repo to a healthy URL.
	@bash scripts/demo.sh

demo-identity: up  ## P4a's acceptance: a real CWL login, and a note one person cannot see.
	@bash scripts/demo-identity.sh

demo-ai: up  ## P4b's acceptance: the proof app answers a question, charged to one person.
	@bash scripts/demo-ai.sh

demo-redeploy: up  ## P4c's acceptance: a redeploy nobody using the app notices.
	@bash scripts/demo-redeploy.sh

demo-journey: up  ## P5a's acceptance: §22's journey through the edge, by nothing but the generated client.
	@bash scripts/demo-journey.sh

demo-token: up  ## P5b's acceptance: an agent runs the build loop on a delegated token, and a human answers it.
	@bash scripts/demo-token.sh

demo-production: up  ## P6a's acceptance: an app reaches production with every blocking item honestly met.
	@bash scripts/demo-production.sh

demo-releases: up  ## P6b's acceptance: a launched app's next release — self-serve, re-escalated, and the IAM change request.
	@bash scripts/demo-releases.sh

demo-capacity: up  ## A1's acceptance: a launched class app on two instances — a redeploy, a dead member and a crash loop. Either driver.
	@bash scripts/demo-capacity.sh

demo-load: up  ## The load rehearsal's acceptance: a large course's app rehearsed under its arrival — a pass, then a fall-over. Either driver; ~13 minutes.
	@bash scripts/demo-load.sh

# D5's driver 2 end to end against the GitHub fake (the D5 plan's Task 15). It needs the
# control plane on DRIVER 2 — MANIFEST_SOURCE_DRIVER=github — which every other demo must not
# have; on driver 1 it stops at step 0 and creates nothing (RUNBOOK, `make demo-github`).
demo-github: github-up  ## D5's acceptance: an app whose code is on (fake) GitHub — needs the control plane on driver 2.
	@bash scripts/demo-github.sh

# The authoring API's acceptance (its Task 13): an agent builds a bulletin board from the bare
# skeleton through the API, and people use it. It runs on EITHER driver — step 0 asks which, and
# picks board-local or board-github — so it needs `up` and no more; on driver 2, `make github-up`
# first, as the control plane's own start does (RUNBOOK, `make demo-authoring`).
demo-authoring: up  ## The authoring API's acceptance: an agent builds a bulletin board through the API — either driver.
	@bash scripts/demo-authoring.sh

# The front-end enablement plan's acceptance (its Task 15): what the faculty front-end at
# https://app.manifest.internal needs, driven end to end through the app origin — a person's
# session, a front-end server's token, a model session, text and bytes, recent output, people,
# archive and delete. It runs on EITHER driver, as demo-authoring does: step 0 asks which, and
# picks frontend-local or frontend-github (RUNBOOK, `make demo-frontend`).
demo-frontend: up  ## The front-end enablement plan's acceptance: a front-end's server on the app origin drives it all — either driver.
	@bash scripts/demo-frontend.sh

# The launch path plan's acceptance (its Task 15): a faculty member takes an app to production
# themselves — the three records drafted and sent in UBC's order, an administrator's sign-off asked
# for and given, the launch — then a launched app's people, credentials and models. It runs on
# EITHER driver, as demo-frontend does: step 0 asks which, and picks launchpath-local or
# launchpath-github (RUNBOOK, `make demo-launch`).
demo-launch: up  ## The launch path plan's acceptance: a faculty member launches an app themselves — either driver.
	@bash scripts/demo-launch.sh

# The faculty-ready plan's acceptance (its Task 11): __Host- cookies through the edge, a refusal's
# reference, the test blueprint unlisted, a model session's replay, an init as PID 1, an
# administrator's reason (as no member, and as a collaborator beyond the role), an agent's question
# ending with its token, a removal recorded once, and an app's single logout answered Success. EITHER
# driver: step 0 picks facultyready-local or facultyready-github (RUNBOOK, `make demo-faculty-ready`).
demo-faculty-ready: up  ## The faculty-ready plan's acceptance: what stood before a faculty member's first day — either driver.
	@bash scripts/demo-faculty-ready.sh

# The UBC AI Gateway plan's acceptance (its Task 6): the capable model and the gateway's own models answered BY UBC's
# AI Gateway through an agent's key, each call charged exactly; the gateway's own spend rising by what Manifest charged;
# the key in no log and no database row. NEEDS THE NETWORK AND THE KEY (.env's UBC_AI_GATEWAY_API_KEY) — in no offline
# or CI step. Driver 1 or the GitHub fake, never real GitHub (RUNBOOK, `make demo-gateway`).
demo-gateway: up  ## The UBC AI Gateway plan's acceptance: models answered by UBC's AI Gateway, charged exactly — the network on.
	@bash scripts/demo-gateway.sh

# The U1 plan's acceptance (its Task 7): Manifest's data classes as UBC's U1 levels — D17's refusal in U1's words, an
# earlier name never widening, a level stored and answered by its U1 name, the agents' models by rank and by the builder
# exception, a token refused a high project's staging Incidents, and the privacy assessment's three sentences. Offline;
# EITHER driver: step 0 picks levels-local or levels-github (RUNBOOK, `make demo-levels`).
demo-levels: up  ## The U1 plan's acceptance: data classes as UBC's U1 levels — either driver, offline.
	@bash scripts/demo-levels.sh

demo-console: up  ## P5c: serve the reference console and print the checklist a person clicks.
	@bash scripts/demo-console.sh

admin-ui:  ## P11: the administrator's console on 7101 and its own mock on 7113 — no platform needed.
	@bash scripts/admin-ui.sh

# P11's acceptance, the headless half (its Task 12): the console built, its mock's demo fleet fresh, and Chrome
# headless walking nine checks — the headline, a release approved through the step-up, UBC's answer read back,
# the fleet, a project's page, Health and Settings. No control plane, no Docker, no network.
demo-admin:  ## P11's acceptance: the administrator's console walked headless on the demo fleet — no platform needed.
	@bash scripts/demo-admin.sh

ci-acceptance: up  ## 1c's acceptance, headless: the gates with their counts, and both journeys.
	@bash scripts/ci-acceptance.sh

host-setup:  ## The four privileged steps. Prompts for a password.
	@sudo bash infra/host/host-setup.sh

host-undo:  ## Reverse every host change. Leaves Valet untouched.
	@sudo bash infra/host/host-undo.sh
