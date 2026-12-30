#!/usr/bin/env bash
# CAN AN AGENT'S ROOM OPEN HERE (§11, §12)? What `make doctor` says of it, and why not. bash 3.2 compatible.

# A setting as the control plane is given it: from the environment, or from .env. That one line alone is read.
rooms_setting() {
  local value
  eval "value=\${$1:-}"
  [ -n "$value" ] || [ ! -f "${ROOMS_ENV_FILE:-.env}" ] ||
    value=$(sed -n "s/^$1=\([^ #]*\).*/\1/p" "${ROOMS_ENV_FILE:-.env}" | tail -1)
  echo "$value"
}

rooms_can_open() {
  local wall images entry image
  wall=$(rooms_setting MANIFEST_ROOM_WALL)
  case "$wall" in
    container) ;;
    gvisor)
      docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q '"runsc"' ||
        { echo "MANIFEST_ROOM_WALL=gvisor, and Docker has no runtime named runsc: no agent's room opens. Install gVisor on this machine"; return 1; } ;;
    '') echo "no wall is chosen, so no agent's room opens. In .env: MANIFEST_ROOM_WALL=container for a developer's machine and test accounts, or gvisor for real instructors"; return 1 ;;
    *) echo "MANIFEST_ROOM_WALL is '$wall': it is container or gvisor, and the control plane refuses to start with another"; return 1 ;;
  esac
  docker image inspect manifest-door:local >/dev/null 2>&1 ||
    { echo "the image of a room's door, manifest-door:local, is not built. Run: bash infra/seed/build-door.sh"; return 1; }
  images=$(rooms_setting MANIFEST_ROOM_IMAGES)
  [ -n "$images" ] ||
    { echo "no image is allowed for rooms, so none can be asked for. In .env: MANIFEST_ROOM_IMAGES=<name>=sha256:<digest>"; return 1; }
  for entry in $(echo "$images" | tr ',' ' '); do
    image=${entry#*=}
    docker image inspect "$image" >/dev/null 2>&1 ||
      { echo "the room image '${entry%%=*}' is not on this machine, and nothing fetches it as a room opens"; return 1; }
  done
  echo "wall: $wall. Images: $(echo "$images" | tr ',' '\n' | sed 's/=.*//' | tr '\n' ' ')"
}
