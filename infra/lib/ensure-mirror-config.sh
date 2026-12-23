#!/usr/bin/env bash
# Make the running package mirror match infra/verdaccio/config.yaml.
#
# Verdaccio reads the file ONCE, as it starts, and `docker compose up -d` does not recreate a container because
# a bind-mounted file's CONTENT changed (ensure-caddy-config.sh, which this is made like). Its settings say who
# may add a package, so a mirror still running on older ones is one that anybody may add to.
#
# The marker is in the container's own /tmp, not in its volume: a new container has none, and has read the file
# as it is. One restart too many costs a few seconds, and nothing it holds.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FILE="${MIRROR_CONFIG:-$ROOT/infra/verdaccio/config.yaml}"
CONTAINER="${MIRROR_CONTAINER:-manifest-verdaccio}"
MARKER=/tmp/manifest-config-sha256

docker inspect "$CONTAINER" >/dev/null 2>&1 || exit 0

want=$(shasum -a 256 "$FILE" | awk '{print $1}')
have=$(docker exec "$CONTAINER" cat "$MARKER" 2>/dev/null || true)
seen() { docker exec "$CONTAINER" sha256sum /verdaccio/conf/config.yaml 2>/dev/null | awk '{print $1}' || true; }

[ "$want" = "$have" ] && [ "$(seen)" = "$want" ] && exit 0

echo "  restarting the package mirror, to read its settings as they are now"
docker restart "$CONTAINER" >/dev/null
up=no
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" wget -qO- http://127.0.0.1:4873/-/ping >/dev/null 2>&1 && up=yes && break
  sleep 1
done
if [ "$up" = no ]; then
  echo "  the package mirror did not answer within a minute of its restart: docker logs $CONTAINER" >&2
  exit 1
fi
if [ "$(seen)" != "$want" ]; then
  echo "  the mirror still reads other settings after a restart — recreate it: docker compose -f infra/compose.yaml -p manifest --env-file .env up -d --force-recreate verdaccio" >&2
  exit 1
fi
docker exec "$CONTAINER" sh -c "printf '%s' '$want' > $MARKER"
