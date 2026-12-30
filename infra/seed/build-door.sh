#!/usr/bin/env bash
# THE DOOR OF AN AGENT'S ROOM (packages/door), as manifest-door:local in Docker's own store, where the control plane finds it.
# `make seed` runs it, and so does whoever changes the door. Its base is one that blueprints use too, so a rebuild is offline.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
docker build -q -t manifest-door:local packages/door >/dev/null
echo "     manifest-door:local built"
