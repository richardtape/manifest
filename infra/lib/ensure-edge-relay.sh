#!/usr/bin/env bash
# THE EDGE'S RELAYS MUST BE LISTENING BEFORE `make up` IS WORTH RUNNING (2026-11-24).
#
# Docker Desktop 4.97+ cannot publish 80 or 443 on a loopback alias, so the edge publishes
# high ports on 127.0.0.1 and three launchd relays carry EDGE_IP:80, EDGE_IP:443 and
# PUBLIC_EDGE_IP:443 to them (infra/lib/common.sh; installed by `make host-setup`). Without
# them every container comes up healthy and NOTHING answers at any platform URL — a
# connection refused that reads as "the edge is down". So this says which relay is missing
# and what puts it back, and stops, before compose runs.
#
# It asks the SOCKET, not launchd: launchd answers on a relay's port whether or not Caddy is
# up behind it, so this passes with nothing running and fails only when the relay itself is
# absent. NOT called by `make seed`: host-setup needs the CA that seed mints.
#
# macOS ships bash 3.2 and a BSD userland: no `mapfile`, no GNU-only flags.
set -euo pipefail
cd "$(dirname "$0")/../.."
. infra/lib/common.sh

missing=""
while IFS=: read -r label addr port target; do
  nc -z -w 2 "$addr" "$port" 2>/dev/null || missing="$missing $label($addr:$port->127.0.0.1:$target)"
done <<RELAYS
$(edge_relays)
RELAYS
[ -z "$missing" ] && exit 0

cat <<EOS
The edge's relays are not listening:$missing
Docker cannot publish ports 80 and 443 on the platform's loopback addresses (Docker Desktop
4.97 and later), so launchd carries them to the ports it does publish. Install them with:

    make host-setup

It is additive and \`make host-undo\` removes it; Laravel Valet is not touched.
EOS
exit 1
