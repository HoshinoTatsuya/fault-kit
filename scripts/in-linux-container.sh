#!/usr/bin/env bash
# Run a command in a throwaway Linux container (node:24-bookworm-slim,
# without a network). This is how specs and mutations of code that sends signals to processes
# (`src/process/`) run: an error in computing a pid inside the container hits only
# the container's processes, not the user's processes on the developer's machine.
#
# The package directory is mounted at the same path (pnpm symbolic links
# resolve), node_modules are the host's; the native binding of the jest resolver for
# Linux comes from a volume prepared by scripts/prepare-linux-deps.sh.
#
# FAULT_KIT_IN_CONTAINER=1 — the command already runs in a throwaway Linux container
# (a CI job): it is run as is. Without docker and without this variable — a refusal,
# not a run on the host.
set -euo pipefail
if [[ "${FAULT_KIT_IN_CONTAINER:-}" == 1 ]]; then
  if [[ "$(uname -s)" != Linux ]]; then
    echo "FAULT_KIT_IN_CONTAINER=1 is set outside Linux ($(uname -s)): process specs run only in a Linux container" >&2
    exit 1
  fi
  exec "$@"
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${FAULT_KIT_LINUX_IMAGE:-node:24-bookworm-slim}"
ARCH="$(docker run --rm --network none "${IMAGE}" node -p 'process.arch')"
VERSION="$(sed -nE "s/^  unrs-resolver@([0-9.]+):\$/\1/p" "${ROOT}/pnpm-lock.yaml" | head -1)"
VOLUME="fault-kit-linux-deps-${ARCH}-${VERSION}"
if ! docker volume inspect "${VOLUME}" >/dev/null 2>&1; then
  echo "no volume ${VOLUME} with the linux binding of the jest resolver: run scripts/prepare-linux-deps.sh" >&2
  exit 1
fi
NAME="fault-kit-linux-$$"
# Remove the container if the script itself was killed (the run ceiling, Ctrl+C): the docker client does not stop it when it dies.
trap 'docker rm -f "${NAME}" >/dev/null 2>&1 || true' EXIT
# As the host user: the files the command writes (the group runner cache, reports) stay
# the user's own. As root on Linux the next step on the host got EACCES on them.
docker run --rm --init --network none --cpus 2 --memory 3g --name "${NAME}" \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "${ROOT}:${ROOT}" -v "${VOLUME}:/linux-deps:ro" -w "${ROOT}" \
  -e NODE_PATH=/linux-deps/node_modules -e FAULT_KIT_IN_CONTAINER=1 -e CI=true \
  "${IMAGE}" "$@"
