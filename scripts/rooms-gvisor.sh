#!/usr/bin/env bash
# THE ROOMS' DOCKER TESTS UNDER BOTH WALLS, in a Linux VM of their own: Docker Desktop has no gVisor. The VM is made, used and
# removed by this script, and has no folder of this laptop. This laptop's own Docker is asked for two images and nothing else.
#
#   bash scripts/rooms-gvisor.sh           make the VM, run under an ordinary container and under gVisor, remove it
#   KEEP=1 bash scripts/rooms-gvisor.sh    the same, and keep the VM: `limactl delete -f mf-rooms` removes it
#   WALLS=gvisor …                         one of the two
#
# It needs Lima, 7 GB of memory while it runs, about 15 GB of disk, and the internet for Ubuntu's Docker and for gVisor.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
VM=mf-rooms
SOCKET="$(mktemp -d /tmp/mf-rooms.XXXXXX)/docker.sock"
MONGO=mongodb/mongodb-community-server:7.0.28-ubi8
unset DOCKER_CONTEXT

finish() {
  pkill -f "L $SOCKET" 2>/dev/null || true
  rm -rf "$(dirname "$SOCKET")"
  [ -n "${KEEP:-}" ] || limactl delete -f "$VM" >/dev/null 2>&1 || true
}
trap finish EXIT

if ! limactl list --format '{{.Name}}' 2>/dev/null | grep -qx "$VM"; then
  limactl start --tty=false --name="$VM" --cpus=4 --memory=7 --disk=25 --mount-none --containerd=none template://ubuntu-24.04
  limactl shell --workdir=/tmp "$VM" bash -s <<'INSIDE'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
while sudo fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1; do sleep 1; done
sudo apt-get update -q >/dev/null
sudo apt-get install -yq docker.io bzip2 >/dev/null
cd /tmp
FROM=https://storage.googleapis.com/gvisor/releases/release/latest/$(uname -m)
curl -fsS -O "$FROM/gvisor.tar.bz2" -O "$FROM/gvisor.tar.bz2.sha512"
sha512sum -c gvisor.tar.bz2.sha512
sudo tar -xjf gvisor.tar.bz2 -C /usr/local/bin
sudo /usr/local/bin/runsc install
sudo systemctl restart docker
sudo usermod -aG docker "$USER"
INSIDE
fi
# From here every `docker` is the VM's; the two images are read from this laptop's before.
ssh -F ~/.lima/"$VM"/ssh.config -fN -o ControlMaster=no -o ControlPath=none -o ExitOnForwardFailure=yes \
  -L "$SOCKET":/var/run/docker.sock "lima-$VM"
VMS="unix://$SOCKET"
WHERE=$(DOCKER_HOST=$VMS docker info --format '{{.OperatingSystem}}')
case "$WHERE" in
  *"Docker Desktop"* | "") echo "rooms-gvisor: this is not the VM's Docker ($WHERE)" >&2; exit 1 ;;
esac
echo "rooms-gvisor: in $WHERE, $(limactl shell --workdir=/tmp "$VM" runsc --version | head -1)"
for image in node:24-alpine "$MONGO"; do
  DOCKER_HOST=$VMS docker image inspect "$image" >/dev/null 2>&1 || docker save "$image" | DOCKER_HOST=$VMS docker load -q
done
export DOCKER_HOST=$VMS

# What stands there for this machine's own ports, and for the platform's containers: by the same names, in the VM alone.
listen() { echo "require('http').createServer((q,r)=>r.end('here')).listen($1,'0.0.0.0')"; }
docker network inspect manifest-platform >/dev/null 2>&1 || docker network create manifest-platform >/dev/null
stand_in() { # name port network
  docker inspect "$1" >/dev/null 2>&1 || docker run -d --restart unless-stopped --name "$1" --network "$3" --memory 64m \
    node:24-alpine node -e "$(listen "$2")" >/dev/null
}
stand_in manifest-postgres 5432 manifest-platform
stand_in manifest-caddy 443 manifest-platform
stand_in manifest-idp 80 manifest-platform
stand_in manifest-registry 5000 manifest-platform
stand_in stand-in-7100 7100 host
stand_in stand-in-7106 7106 host

# A folder of its own: every run of the tests empties the one they share, and would spoil another that is under way.
TMPDIR="$(dirname "$SOCKET")/tmp"; export TMPDIR; mkdir -p "$TMPDIR"
FAILED=0
for wall in ${WALLS:-container gvisor}; do
  echo "rooms-gvisor: ===== $wall"
  MANIFEST_TEST_DOCKER=1 MANIFEST_ROOM_TEST_WALL=$wall MANIFEST_ROOM_TEST_MEMORY=1 \
    node_modules/.bin/vitest run --project docker src/runtime/rooms || FAILED=1
done
exit "$FAILED"
