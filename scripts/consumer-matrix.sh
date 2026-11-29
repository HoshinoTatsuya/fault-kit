#!/usr/bin/env bash
# Consumer matrix: the built package (npm pack) is installed into throwaway
# projects with different module settings (CommonJS, node16, nodenext, ESM with
# nodenext and with bundler, node10 without the exports map), strict +
# exactOptionalPropertyTypes everywhere and WITHOUT skipLibCheck: the package declarations are checked
# by the consumer's compiler. Subpaths are taken from the `exports` map of package.json, not
# from a list here: a new entry point will not stay unchecked. In each project —
# tsc, loading each entry point at runtime (require for CJS, import for ESM) and,
# for CJS projects, ts-jest.
#
# Run: scripts/consumer-matrix.sh (or pnpm run test:consumers) under the shared
# run lock. Directories come from mkdtemp and are removed at the end.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/fault-kit-consumers-XXXXXX")"
cleanup() {
  case "${WORK}" in
    "${TMPDIR:-/tmp}"/fault-kit-consumers-*) rm -rf "${WORK}" ;;
  esac
}
trap cleanup EXIT

(cd "${ROOT}" && pnpm build >/dev/null && npm pack --silent --pack-destination "${WORK}" >/dev/null)
TARBALL="$(ls "${WORK}"/hoshinotatsuya-fault-kit-*.tgz)"

# Package entry points from the exports map: '.' → '@hoshinotatsuya/fault-kit', './tcp' → '@hoshinotatsuya/fault-kit/tcp'.
# bash 3.2 (macOS) has no mapfile — reading line by line.
ENTRIES=()
while IFS= read -r entry; do
  ENTRIES+=("${entry}")
done < <(node -e '
  const p = require(process.argv[1]);
  for (const key of Object.keys(p.exports)) {
    if (key.endsWith(".json")) continue;
    console.log(key === "." ? p.name : p.name + key.slice(1));
  }' "${ROOT}/package.json")
if [[ "${#ENTRIES[@]}" -lt 6 ]]; then
  echo "the exports map gave ${#ENTRIES[@]} entry points — no fewer than 6 were expected"; exit 1
fi

# An import of each entry point + use of types with optional fields (exactOptionalPropertyTypes)
# + an assertion that no export became any (an unresolvable type silently turns into any).
CONSUMER_TS="$(
  for index in "${!ENTRIES[@]}"; do echo "import * as entry${index} from '${ENTRIES[index]}';"; done
  cat <<'TS'
import { expectPendingThrough, expectSameMembers, type Deadline } from '@hoshinotatsuya/fault-kit';
import { FaultProxy, DROP_MODE, type FaultProxyOptions } from '@hoshinotatsuya/fault-kit/tcp';
import { FakeDnsServer, dockerDnsArgs, type FakeDnsServerOptions } from '@hoshinotatsuya/fault-kit/dns';
import { holdLock, LOCK_MODE, terminateBackends, type LockHoldOptions, type BackendFilter } from '@hoshinotatsuya/fault-kit/postgres';
import { RedisFaults, REDIS_PAUSE_MODE, type RedisCommander } from '@hoshinotatsuya/fault-kit/redis';
import { spawnBehindShell, LineReader, type SpawnBehindShellOptions } from '@hoshinotatsuya/fault-kit/process';

type IsAny<T> = 0 extends 1 & T ? true : false;
type NotAny<T> = IsAny<T> extends true ? never : true;
export const typed: [
  NotAny<typeof FaultProxy>, NotAny<typeof FakeDnsServer>, NotAny<typeof holdLock>, NotAny<typeof RedisFaults>,
  NotAny<typeof spawnBehindShell>, NotAny<typeof expectPendingThrough>, NotAny<typeof LineReader>,
] = [true, true, true, true, true, true, true];

const proxyOptions: FaultProxyOptions = { host: '127.0.0.1', port: 5432 };
const dnsOptions: FakeDnsServerOptions = { records: { 'api.test': ['10.0.0.1'] } };
const lockOptions: LockHoldOptions = { lockTimeoutMs: 100, only: true, timeoutMs: 500 };
const filter: BackendFilter = { applicationName: 'worker', anyDatabase: true };
const spawnOptions: SpawnBehindShellOptions = { stdio: 'ignore', killLimit: 8 };
const window: Deadline = { turns: 3 };
export const usage = {
  start: () => FaultProxy.start(proxyOptions),
  dns: () => FakeDnsServer.start(dnsOptions),
  lock: (url: string) => holdLock(url, 'jobs', LOCK_MODE.share, lockOptions),
  kill: (pool: { query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> }) => terminateBackends(pool, filter),
  pause: (admin: RedisCommander) => new RedisFaults(admin).pause(100, REDIS_PAUSE_MODE.write),
  spawn: () => spawnBehindShell('true', [], spawnOptions),
  window: (work: Promise<unknown>) => expectPendingThrough(work, window),
  members: () => expectSameMembers([1], [1]),
  modes: [DROP_MODE.close, dockerDnsArgs({ ndots: 1 })],
};
TS
  printf 'export const entries = [%s];\n' "$(for index in "${!ENTRIES[@]}"; do printf 'entry%s, ' "${index}"; done)"
)"

SPEC_TS="import { entries } from './consumer';

it('each package entry point loads and exports something', () => {
  expect(entries.map((entry) => Object.keys(entry).length > 0)).toEqual(entries.map(() => true));
});
"

RUNTIME_CJS="const names = JSON.parse(process.argv[1]);
for (const name of names) { const m = require(name); if (Object.keys(m).length === 0) { console.error('empty: ' + name); process.exit(1); } }"
RUNTIME_ESM="const names = JSON.parse(process.argv[1]);
for (const name of names) { const m = await import(name); if (Object.keys(m).filter((k) => k !== 'default').length === 0) { console.error('empty: ' + name); process.exit(1); } }"
NAMES_JSON="$(printf '%s\n' "${ENTRIES[@]}" | node -e 'console.log(JSON.stringify(require("fs").readFileSync(0, "utf8").trim().split("\n")))')"

failures=0
run_case() {
  local label="$1" module="$2" resolution="$3" type="$4" jest="$5"
  local dir="${WORK}/${label}"
  mkdir -p "${dir}/src"
  cat >"${dir}/package.json" <<JSON
{
  "name": "consumer-${label}",
  "private": true,
  "type": "${type}",
  "dependencies": {
    "@hoshinotatsuya/fault-kit": "file:${TARBALL}",
    "pg": "8.18.0"
  },
  "devDependencies": {
    "@types/jest": "30.0.0",
    "@types/node": "24.0.15",
    "@types/pg": "8.23.1",
    "jest": "30.5.2",
    "ts-jest": "29.4.5",
    "typescript": "5.9.3"
  }
}
JSON
  local resolution_line=""
  if [[ -n "${resolution}" ]]; then
    resolution_line="\"moduleResolution\": \"${resolution}\","
  fi
  cat >"${dir}/tsconfig.json" <<JSON
{
  "compilerOptions": {
    "module": "${module}",
    ${resolution_line}
    "target": "ES2023",
    "lib": ["ES2023", "esnext.disposable"],
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "esModuleInterop": true,
    "skipLibCheck": false,
    "types": ["jest", "node"],
    "noEmit": true
  },
  "include": ["src"]
}
JSON
  printf '%s\n' "${CONSUMER_TS}" >"${dir}/src/consumer.ts"
  if [[ "${type}" == "module" && "${resolution}" == "nodenext" ]]; then
    printf '%s' "${SPEC_TS}" | sed "s#'./consumer'#'./consumer.js'#" >"${dir}/src/consumer.spec.ts"
  else
    printf '%s' "${SPEC_TS}" >"${dir}/src/consumer.spec.ts"
  fi
  cat >"${dir}/jest.config.js" <<'JS'
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
};
JS
  # jest 30.5+ pulls in @parcel/watcher with an install script; pnpm 11+ refuses to install without a decision.
  cat >"${dir}/pnpm-workspace.yaml" <<'YAML'
packages:
  - '.'
allowBuilds:
  '@parcel/watcher': false
YAML
  (cd "${dir}" && pnpm install --prefer-offline --silent >"${dir}/install.log" 2>&1) || {
    echo "${label}: installation failed"; tail -5 "${dir}/install.log"; failures=$((failures + 1)); return
  }
  if (cd "${dir}" && node_modules/.bin/tsc -p tsconfig.json >"${dir}/tsc.log" 2>&1); then
    echo "${label}: tsc — green"
  else
    echo "${label}: tsc — RED"; head -8 "${dir}/tsc.log"; failures=$((failures + 1))
  fi
  if [[ "${type}" == "module" ]]; then
    (cd "${dir}" && node --input-type=module -e "${RUNTIME_ESM}" "${NAMES_JSON}" >"${dir}/runtime.log" 2>&1) && ok=1 || ok=0
  else
    (cd "${dir}" && node --input-type=commonjs -e "${RUNTIME_CJS}" "${NAMES_JSON}" >"${dir}/runtime.log" 2>&1) && ok=1 || ok=0
  fi
  if [[ "${ok}" == 1 ]]; then
    echo "${label}: runtime of ${#ENTRIES[@]} entry points — green"
  else
    echo "${label}: entry point runtime — RED"; head -5 "${dir}/runtime.log"; failures=$((failures + 1))
  fi
  if [[ "${jest}" == "jest" ]]; then
    if (cd "${dir}" && node_modules/.bin/jest --maxWorkers=2 >"${dir}/jest.log" 2>&1); then
      echo "${label}: ts-jest — green ($(grep -E '^Tests:' "${dir}/jest.log"))"
    else
      echo "${label}: ts-jest — RED"; grep -E 'TS[0-9]+|Tests:' "${dir}/jest.log" | head -5; failures=$((failures + 1))
    fi
  fi
}

run_case commonjs commonjs node10 commonjs jest
run_case node16 node16 node16 commonjs jest
run_case nodenext nodenext nodenext commonjs jest
run_case bundler-esm esnext bundler module tsc-only
run_case nodenext-esm nodenext nodenext module tsc-only

if [[ "${failures}" -gt 0 ]]; then
  echo "consumer matrix: ${failures} red"
  exit 1
fi
echo "consumer matrix: all green"
