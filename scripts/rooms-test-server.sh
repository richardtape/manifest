#!/usr/bin/env bash
# A PLATFORM FOR A CLIENT'S TESTS OF ROOMS, until it is stopped (Ctrl-C or TERM): the real API, real rooms and a real door, on
# the throwaway database of rooms-test-db.sh. Nothing of the platform that runs beside is asked or changed, but that a
# container named below is put on this server's own network while it runs. From a worktree that has no `.env`.
#
#   ROOMS_IMAGE=sha256:… ROOMS_ANSWERS=/a/file.json bash scripts/rooms-test-server.sh
#
#   ROOMS_IMAGE     the agent's image, by its digest
#   ROOMS_ANSWERS   where to write the url, the project and the tokens
#   ROOMS_MODEL     <container>[:port] that answers as the gateway (4000). Unset: a stub that says hello
#   ROOMS_MIRROR    <container>[:port] that npm installs from (4873), such as manifest-verdaccio. Unset: the same stub
#   ROOMS_AT_ONCE   how many rooms run at once (2)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
eval "$(bash scripts/rooms-test-db.sh)"
# Its repositories are in a folder of its own: a run of the unit tier removes the one that all tests share (2026-12-30).
ITS_OWN=$(mktemp -d "${TMPDIR:-/tmp}/rooms-test-server.XXXXXX")
export TMPDIR="$ITS_OWN"
cd packages/control-plane
corepack pnpm exec tsc
exec node --import ../../scripts/lib/without-vitest.mjs dist/api/rooms.serve.testing.js
