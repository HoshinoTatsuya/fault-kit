# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow semantic versioning
with the pre-1.0 rule that a minor version may break the API (each such version has a
**Migration** section).

## [Unreleased]

### Documentation

- README: when to prefer Toxiproxy.

## [0.4.2] — 2026-12-14

### Documentation
- `SECURITY.md`: how to report a vulnerability privately (a GitHub private security advisory), what to
  expect and which versions get fixes; both READMEs link it.

## [0.4.1] — 2026-12-08

### Changed
- PostgreSQL 19 is supported: the full suite passes on 19.0, including the `holdSnapshot` VACUUM proof
  (0 of 500 dead rows removed under the holder, all 500 after `release()`), `CREATE INDEX CONCURRENTLY`
  failing with 55P03 under `holdWriter` and each lock mode visible in `pg_locks` as itself.
- The `terminateBackends` refusal for a server older than 15 now names 15–19 as supported
  (`requires Postgres 15+ (supported: 15–19)`).
- CI runs the `check` job on Postgres 15, 16, 17, 18 and 19 (it ran only 17 before).

### Fixed
- `horizonAge` no longer counts processes without a database except walsenders. A client connection
  that is still starting shows in `pg_stat_activity` with `state = 'starting'`, no database and
  usually a `backend_xmin` (on 19.0, about 10 500 of 10 600 connections to another database were
  seen so), and it was reported as a `client backend` holder of the current database while anyone
  connected anywhere on the server. Rows without a database now count only as a visible `walsender`
  or a hidden process whose pid is in `pg_stat_replication`, and only with `includeBackground: true`:
  PostgreSQL counts a process for a database's data horizon by its database, and only a walsender
  without a database (hot_standby_feedback) holds every database. Starting autovacuum workers and the
  autovacuum launcher with a snapshot no longer count either.
- `horizonAge` no longer reports an invalidated replication slot as a holder. `pg_replication_slots`
  keeps showing the `xmin`/`catalog_xmin` of an invalidated slot and their age only grows, but
  PostgreSQL leaves such a slot out of the horizon (`ReplicationSlotsComputeRequiredXmin`: "invalidated
  slots need not apply"), so the report named a holder that held nothing. The marker follows the
  server's view: `invalidation_reason` is not null on 17+; `conflicting` is true for a logical slot on
  16, and a physical slot there reads `wal_status = 'lost'`; on 15 a null `restart_lsn` with
  `wal_status = 'lost'`. `wal_status` alone is not enough on 16+: a slot invalidated as `rows_removed`,
  `wal_level_insufficient` or `idle_timeout` keeps its `restart_lsn` and reads `unreserved` while a
  process has it acquired. Limits, on 16 and for physical slots only: a physical slot invalidated by
  removed WAL that a standby streams from again reads like a valid slot while connected, and is counted;
  once disconnected it reads `lost` with a `restart_lsn` exactly like a physical slot whose WAL is gone
  but which is not invalidated yet, so the latter is excluded for that short window.
- `horizonAge` counts a replication slot by its `xmin` only, whatever its database. It counted slots of
  the current database or none by `greatest(age(xmin), age(catalog_xmin))`, which matched the server
  in neither direction: PostgreSQL applies the `xmin` of every slot of the cluster to the data horizon
  of every database, and `catalog_xmin` only to system catalogs and `user_catalog_table` tables
  (`ComputeXidHorizons`). So an ordinary logical slot of this database (only `catalog_xmin`) was
  reported as a holder of a horizon it does not hold — on 19.0 with `wal_level=logical` such a slot
  read as a holder of age 30 while `VACUUM` of a plain table removed all 500 dead rows with a removable
  cutoff 1 xid old (the cutoff of `pg_class` stayed at the slot's `catalog_xmin`, 29 xids old) — and a
  slot of another database with an `xmin` was missed. `catalog_xmin` is not
  reported; the report is about ordinary tables. Limit: a logical slot being created with an exported
  snapshot holds the data horizon by an `effective_xmin` the view does not show, and is not counted.
- Tests: the `horizonAge` specs with `includeBackground: true` no longer compare an exact list built
  from the real `pg_stat_activity`, where a real autovacuum worker visiting the test's fresh database
  would add a row and fail the run. They assert the rows the test controls (substituted pids, the
  real holder, every client backend, hidden connections, prepared transactions and slots) exactly and
  tolerate only a real visible background process; the forbidden rows stay asserted absent, and the
  default-mode assertions stay exact.

## [0.4.0] — 2026-11-29

### Changed (breaking)
- All messages are now in English: `FaultAssertionError` texts (for example
  `work: did not settle before the deadline`, `the sets do not match: missing …, unexpected …`),
  thrown `TypeError`/`RangeError`/`Error` texts, `BackendTerminationError` messages, refusal
  texts of `LineReader`/`waitForLine`, code comments and test names. The default `label` of
  `expectSettlesBefore` and `expectPendingThrough` is now `work`. This is breaking for anyone who
  matches message text; match error classes (`FaultAssertionError`, `BackendTerminationError`,
  `TypeError`, `RangeError`) instead.

### Migration
- Replace assertions or filters on the old Russian texts with the error class or the new English
  texts.

## [0.3.3] — 2026-11-21

### Fixed
- `dockerDnsArgs` no longer lets the host's search domains into the container: without `search` (or
  with an empty list) it adds `--dns-search .`. On a cloud machine getaddrinfo retried a silenced
  name with the host's suffix (`silent.test.<region>.compute.internal`), so the set of queries and
  the time to fail depended on the machine. Give `search` to set your own domains, as before.
- Container specs run as the host user (`scripts/in-linux-container.sh`); run as root they left
  root-owned files in the working tree on Linux.

## [0.3.2] — 2026-11-21

### Changed
- First public release as `@hoshinotatsuya/fault-kit`, MIT; documentation in English and
  Russian.
- The process-global registry of the exit guard is keyed by the new package name
  (`Symbol.for('@hoshinotatsuya/fault-kit/exit-guard@1')`). A process that loads both an older
  differently-scoped copy and this one keeps two registries; each still kills its own forgotten
  processes on exit.
- Development tooling raised: architecture gates `^0.12.2`, grouped test runner `^0.7.2`.
- CI moved to GitHub Actions; README examples live in `examples/`, are type-checked and run
  against real Postgres and Redis (`test:examples`; the process example in a Linux container,
  `test:examples:process`).

## [0.3.1]

### Fixed
- `spawnBehindShell` validates `killLimit` before spawning: an invalid value used to be rejected
  by the wrapper's constructor after the shell had already started, leaving it running without a
  reference.
- `terminateBackends`: an invalid filter is a `TypeError` with the value's text; string fields and
  `pid` were shown with `JSON.stringify` (which throws on BigInt and cycles), and a `pid` that is
  neither a number nor an iterable crashed with "is not iterable".
- Option refusals no longer throw a `TypeError` on a value without a prototype or with a throwing
  `toString`/`Symbol.toPrimitive` (`FaultProxy`, `FakeDnsServer`, `dockerDnsArgs`, holders,
  `terminateBackends`, `RedisFaults.pause`, `expectSettlesBefore`/`expectPendingThrough`,
  `ShellWrappedProcess`); `terminateBackends` gives `BackendTerminationError` when the caller's
  connection rejects with `null`.

## [0.3.0]

### Changed
- `ShellWrappedProcess.close()` decides "was the shell reaped" after reading the process table;
  `orphansOf(pid, { exited })` accepts a function.
- `LineReader`/`waitForLine` reject when the stream was destroyed or ended before the reader.
- `turnsDuring`: a check-phase section and the following timer or I/O are different turns.
- `expectSettlesBefore` and `{ turns: N }`: an outcome arriving through microtasks fits the window.
- `FakeDnsServer`: a query without a question gets FORMERR; OPT anywhere in the additional
  section; `ttlSeconds` above 2³¹−1 is refused at start.
- `FaultProxy.stats()` byte counters count completed writes only.

### Migration
- A spec asserting silence of `FakeDnsServer` on a question-less query must expect FORMERR; exact
  `turnsDuring` turn counts for work yielding by a timer after `setImmediate` grow.

## [0.2.1]

### Fixed
- jest 30.5: the exit guard subscribes to the real process again (jest 30.5 intercepted
  `process.getBuiltinModule`).

## [0.2.0]

### Migration
- `RedisFaults.pause(ms, mode)`: the mode is required (`REDIS_PAUSE_MODE.all` was the default).
- `terminateBackends`: only the current database by default (`database`, `anyDatabase`);
  partial failures are `BackendTerminationError`; Postgres 15+.
- `horizonAge`: client backends only by default (`includeBackground`); holders have
  `backendType` and `hidden`.
- Holder options split into `HolderOptions` and `LockHoldOptions` (`HoldOptions` removed).
- `expectPendingThrough` refuses windows that did not exist; `macrotasksDuring` replaced by
  `turnsDuring` (`{ value, turns, longestTurnShare }`).
- Empty filters and empty patterns are refused; `orphansOf(pid, { exited: true })` needs a
  snapshot; `membersDiff` uses deep equality; `ioredis` removed from peers.

### Added
- `killClients({ ip })`, `FakeDnsServer.silence('udp' | 'tcp')`, `errors()`, EDNS0 and TC,
  `dockerDnsArgs({ ndots, search })`, `turnsDuring`, `LineReader.maxUnread`, killing forgotten
  processes on exit, `test:process`.

### Fixed
- Many proxy, DNS, holder, Redis and process fixes (latency losing a closing reply, freeze
  letting RST/FIN through, `waitForLine` losing lines, holders without timeouts, `idleInTransaction`
  holding the horizon under REPEATABLE READ by default, and more).

## [0.1.1]

### Fixed
- A signal can no longer reach every process of the user: the pid is taken at creation and every
  `process.kill` refuses pid 0, ±1 and non-integers.

## [0.1.0]
- First version: TCP fault proxy, fake DNS server, Postgres holders, Redis faults, shell wrapper
  and orphan detection, deadline assertions without wall clocks.
