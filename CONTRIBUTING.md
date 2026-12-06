# Contributing

Updated 2026-12-07.

Agent Remote is in Phase 0, so the design documents move faster than the code. Reading
`docs/architecture.md` and `docs/protocol-v0.md` first will save time.

## Building

The TypeScript packages are a Bun workspace. From the repository root:

```
bun install
bun test          # protocol and bridge suites
bun run dev       # starts the mock bridge on http://localhost:8787
```

The shared Swift protocol package is separate and is built with Swift Package Manager:

```
cd protocol/swift
swift build
swift test
```

The Watch prototype is a standalone XcodeGen project described by
[`apps/watchos/project.yml`](apps/watchos/project.yml). Generate and build it with a compatible
Xcode/watchOS toolchain; the presence of generated project files is not evidence that it has
run on a simulator or physical Watch. See the [Watch prototype README](apps/watchos/README.md)
for its verified scope and current limitations.

## Code style

Apple clients and shared Apple code are written in Swift. The current bridge prototype and mock
provider are written in TypeScript and run on Bun. Bun remains the proposed production runtime
until ADR 005 is decided using real-provider and packaging evidence. The protocol itself is
defined by JSON Schema.

The JSON Schemas in `protocol/schema/` are the source of truth for the wire format. A wire-contract
change to an envelope or payload constraint starts there, then updates `docs/protocol-v0.md`, the
Swift and TypeScript bindings, and conformance tests in the same change. If a binding has drifted
from an already-correct schema, fix the binding and its tests without making an artificial schema
edit. A docs-only planning requirement does not change the wire contract.

Use `unknown` only where nothing narrower exists, and say why in a comment.

## Pull requests

Keep a pull request to one change. Say what it does and why in the description, and mention
which documents or schemas it affects.

Every change should come with the evidence that it works: a test, a log, or a description of
what was run and what it printed. New behaviour in the bridge or the protocol packages needs a
test in the same style as the existing ones, sized to the behaviour rather than to a coverage
target.

CI runs `bun run check` (Biome, typecheck, the repository rules in `tools/repo-rules`, tests) and
`swift test` in `protocol/swift` on every pull request; run them locally before pushing. The Watch
app is not built in CI: Watch changes need an Xcode build or test with a compatible installed
watchOS destination, and networking/background claims require a physical Watch result. Record the
exact checks and any unavailable toolchain or destination in the pull request. Do not invent a
command or substitute generated-project existence for a build result.

`style/noNonNullAssertion` is off because tests and harnesses use `!` on values they set up or
length-checked themselves.

Proposed ADRs may be refined while their evidence gates remain open; record the evidence that
supports acceptance when changing their status.
