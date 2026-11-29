#!/usr/bin/env bash
# Prepares a docker volume with the native binding of the jest 30 resolver (unrs-resolver) for
# the Linux container in which the process specs run (scripts/in-linux-container.sh).
# The package's node_modules are installed for the host system (on macOS — the darwin binding),
# while jest in the container looks for the linux binding. We add it neither to package.json
# nor to the lock: only this volume needs it. The version is the same as unrs-resolver's
# in pnpm-lock.yaml; the archive integrity is checked against the lock before unpacking.
#
# Run once (downloads a ~0.8 MB archive from the configured npm registry):
#   scripts/prepare-linux-deps.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${FAULT_KIT_LINUX_IMAGE:-node:24-bookworm-slim}"
ARCH="$(docker run --rm --network none "${IMAGE}" node -p 'process.arch')"
VERSION="$(sed -nE "s/^  unrs-resolver@([0-9.]+):\$/\1/p" "${ROOT}/pnpm-lock.yaml" | head -1)"
if [[ -z "${VERSION}" ]]; then
  echo "pnpm-lock.yaml has no unrs-resolver: jest without the native resolver — the volume is not needed"; exit 1
fi
NAME="@unrs/resolver-binding-linux-${ARCH}-gnu"
INTEGRITY="$(grep -A1 "'${NAME}@${VERSION}':" "${ROOT}/pnpm-lock.yaml" | sed -nE 's/.*integrity: (sha512-[^}]+)\}.*/\1/p')"
if [[ -z "${INTEGRITY}" ]]; then
  echo "pnpm-lock.yaml has no integrity for ${NAME}@${VERSION}"; exit 1
fi
VOLUME="fault-kit-linux-deps-${ARCH}-${VERSION}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/fault-kit-linux-deps-XXXXXX")"
cleanup() {
  case "${WORK}" in
    "${TMPDIR:-/tmp}"/fault-kit-linux-deps-*) rm -rf "${WORK}" ;;
  esac
}
trap cleanup EXIT
(cd "${WORK}" && npm pack "${NAME}@${VERSION}" --silent >/dev/null)
TARBALL="$(ls "${WORK}"/*.tgz)"
ACTUAL="sha512-$(openssl dgst -sha512 -binary "${TARBALL}" | openssl base64 -A)"
if [[ "${ACTUAL}" != "${INTEGRITY}" ]]; then
  echo "the integrity of ${NAME}@${VERSION} does not match pnpm-lock.yaml: ${ACTUAL}"; exit 1
fi
docker volume create "${VOLUME}" >/dev/null
docker run --rm --network none -v "${VOLUME}:/deps" -v "${WORK}:/src:ro" "${IMAGE}" sh -c \
  "rm -rf '/deps/node_modules/${NAME}' && mkdir -p '/deps/node_modules/${NAME}' && tar -xzf /src/$(basename "${TARBALL}") -C '/deps/node_modules/${NAME}' --strip-components=1"
echo "volume ${VOLUME} is ready: ${NAME}@${VERSION}"
