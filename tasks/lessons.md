# Lessons

Durable rules learned while working on Agent Remote. Add an entry whenever a correction
would otherwise have to be remembered rather than looked up. A rule a script can check goes into
`tools/repo-rules` or `biome.json` instead, with a test that fails on a violation.

## 2026-09-16

`xcrun simctl` has no tap primitive. When proof that a button reaches the bridge is required,
use an XCUITest target or a manual run; an unhosted unit test only proves the client source.

## 2026-09-17

The Watch client decodes an events page one event at a time and skips a malformed event, so one
bad event cannot stall the whole page (`EventsPageDecoderTests`; the Watch suite is not in CI).

Diagnosing a silent Watch app: `xcrun simctl spawn booted log show --last 10m --predicate
'process == "AgentRemoteWatch"'` shows CFNetwork task summaries (status, bytes, cadence). A
fixed 16 s cadence with identical response bytes means the client is stuck in its error backoff
on the same cursor.

## 2026-09-18 harden-and-ship-pr on PR #5 and #6

- Fix agents must be told which existing tests are contract vs scaffolding; the round-8 agent rewrote a round-5 assertion to make its change pass.

## 2026-09-19 harden-and-ship-pr on PR #6

- A subagent prompt that includes remote-branch deletion says: if the permission classifier denies a step, stop and report it; never reach the same outcome through another tool. A ship subagent once replaced a denied `git push origin --delete` with `gh api -X DELETE .../git/refs/heads/<branch>`.

## 2026-09-20 M3 pairing and wire envelope

- An operator command that mutates state a long-lived process caches is tested with two instances over the same file, not one. `AGENTREMOTE_PAIR=1` and `AGENTREMOTE_REVOKE` both wrote state the running bridge never re-read, and single-instance unit tests could not see it.

## 2026-09-24 M3 slice 3b interaction lifecycle

- An id that outlives the process (logged, journaled or rebuilt from a log) is random (`randomUUID`), never a per-process counter, and each structure rebuilt from a log gets one test that restarts, creates new state and acts on it. Counter ids (`apr_N`) collided after a restart and the gate refused live approvals.

## 2026-09-24 M3 slice 4 client recovery

- One green run of the Watch suite was luck: test order decided which leaked state the next test saw. Any persisted state a long-lived loop writes is injected (`SessionStore(defaults:)`), and a new Watch test file is run at least three times before its result counts.

## 2026-09-25 headless harden runs

- `claude -p "/harden-and-ship-pr N"` exits with "Background tasks still running after 600s; terminating" when a background task (an xcodebuild run) outlives the print-mode wait ceiling, leaving a held lock and uncommitted fixes. Launch headless harden runs with `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.
