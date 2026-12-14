# Security policy

fault-kit is meant for specs, not for production code. A vulnerability is a way for it to act
outside the spec that uses it: a listener reachable beyond loopback, input that the process
wrapper runs as shell code, a signal or a kill that reaches processes it did not start, or a
Postgres or Redis helper that acts on a server or a session it was not given.

## Reporting

Please report vulnerabilities privately through GitHub: the **Security** tab of this repository,
**Report a vulnerability** (a private security advisory). Do not open a public issue or pull request
for something that acts outside the spec.

A useful report says which version, which helper, the platform (Linux, macOS, a container) and the
Node version, and the smallest spec that shows the effect outside the spec.

## What to expect

- An acknowledgement within 7 days.
- A fix, or an explanation of why the behaviour is intended, within 30 days of the acknowledgement;
  a limit the README documents is not a vulnerability unless the report shows the documentation is
  wrong.
- A release with a CHANGELOG entry that credits the reporter, unless they ask not to be named, and a
  published advisory once the fixed version is on npm.

## Supported versions

Only the latest release on npm gets fixes. The package is pre-1.0, so a fix may come in a minor
version that changes the API; such a version has a **Migration** section in the CHANGELOG.
