#!/usr/bin/env bash
# A THROWAWAY POSTGRES FOR THE TESTS of a worktree that has no `.env`. `pnpm test` EMPTIES the database it is given, and the
# one that `.env` names is the running platform's, with people's apps in it. This one is on 17103, and is nobody's.
#
#   eval "$(bash scripts/rooms-test-db.sh)"     starts it, brings its tables up to date, and sets the three addresses
#   docker rm -f -v rooms-test-postgres         removes it
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
NAME=rooms-test-postgres
if [ -e .env ]; then
  echo "rooms-test-db: there is a .env here, so this is not a worktree for tests" >&2
  exit 1
fi
if ! docker start "$NAME" >/dev/null 2>&1; then
  docker run -d --name "$NAME" --label manifest.room.test=postgres --memory 512m -p 127.0.0.1:17103:5432 \
    -e POSTGRES_USER=manifest -e POSTGRES_PASSWORD=throwaway -e POSTGRES_DB=manifest_control \
    -v "$PWD/infra/postgres/initdb:/docker-entrypoint-initdb.d:ro" postgres:16-alpine >/dev/null
fi
for _ in $(seq 1 30); do
  docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U manifest -d manifest_control && break
  sleep 1
done
# ensure-app-role.sh always speaks to the platform's own Postgres, so its SQL alone is taken from it.
sed -n "/^psql_control <<'SQL'/,/^SQL$/p" infra/lib/ensure-app-role.sh | sed '1d;$d' |
  docker exec -i -e PGOPTIONS="-c manifest.app_password=throwaway" "$NAME" \
    psql -q -v ON_ERROR_STOP=1 -U manifest -d manifest_control >&2
AT=127.0.0.1:17103
export MANIFEST_ADMIN_DATABASE_URL="postgres://manifest:throwaway@$AT/manifest_control"
(cd packages/control-plane && node_modules/.bin/drizzle-kit migrate) >&2
echo "export MANIFEST_DATABASE_URL=postgres://manifest_app:throwaway@$AT/manifest_control"
echo "export MANIFEST_ADMIN_DATABASE_URL=$MANIFEST_ADMIN_DATABASE_URL"
echo "export MANIFEST_IDP_DATABASE_URL=postgres://manifest:throwaway@$AT/manifest_idp"
