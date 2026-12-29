# concord-bridge

A local stdio MCP server that dispatches a fleet agent as a headless worker
(`claude`, `codex` or `agy`) in its own git worktree, relays the worker's
questions back to the dispatching session, and records every run in a
hash-chained audit ledger.

## Build

`dist/` is gitignored and nothing builds it at launch, so build it once per
checkout, and again after pulling changes to `src/`:

```bash
npm --prefix tools/concord-bridge ci
npm --prefix tools/concord-bridge run build
```

This repository does not include an MCP host configuration. Configure your host
to launch this stdio server with the repository root as its working directory:

```bash
node tools/concord-bridge/dist/index.js
```

Use your host's local MCP configuration for that command and working directory.
There is no network fetch at launch. If `dist/index.js` is missing, the server
fails to start and the host shows the MCP server as failed.

Test and coverage (Istanbul, lcov at `coverage/lcov.info`):

```bash
npm --prefix tools/concord-bridge test
npm --prefix tools/concord-bridge run test:coverage
```

The tests create throwaway git repositories under the OS temp directory. They
never touch the checkout they run from.

## What it spawns

One process per dispatch and one per reply, always with `shell: false`:

| Harness | Command | Access mapping | Turn cap |
|---|---|---|---|
| claude | `claude -p --agent <role file> --model … --effort … --permission-mode plan\|acceptEdits --max-turns N --strict-mcp-config --mcp-config '{"mcpServers":{}}' --no-session-persistence -- <prompt>` | `read-only` becomes `plan`; both write tiers become `acceptEdits` | `--max-turns` |
| codex | `codex exec -m … -c model_reasoning_effort=… --sandbox read-only\|workspace-write -C <worktree> -- <prompt>` | `read-only` becomes `read-only`; both write tiers become `workspace-write` | not enforced (no flag) |
| antigravity | `agy run --model … --effort … -- <prompt>` | read-only refused; write tiers not enforced | not enforced |

For claude, the bridge reads the role's agent file in the dispatching checkout
(`.claude/agents/fleet-<role>.md`, else `.claude/agents/<role>.md`) and passes its
name with `--agent` and its `model`, `effort` and `maxTurns` pins. A role with no
agent file is refused on claude. `red-team-critical` runs as the `red-team` file
behind its admission gate. Codex and Antigravity pins stay in `src/config/fleet-matrix.ts`.

Only the claude flags were checked against a live CLI (Claude Code 2.1.307;
`--agent` against 2.1.346).
The codex flags come from the upstream CLI source. The `agy` argv is unverified.
Read-only roles that default to Antigravity must use an explicit Claude or Codex
override until Antigravity enforcement is verified.

Each worker gets a 30-minute SIGKILL timeout and a 2 MiB cap on combined
stdout and stderr. A worker reports a pause by printing
`[AWAITING_INPUT:<nonce>]` or `[PERMISSION_REQUIRED:<nonce>]`. The nonce is
random for each run and is given only in that run's prompt. The exit code is
checked first: a signal, a timeout, the output cap or a non-zero exit is
`FAILED`, whatever markers the output holds.

Workers cannot dispatch further workers. Claude workers load no MCP servers.
Every worker also runs with `CONCORD_BRIDGE_WORKER=1`. A bridge started inside
a bridge-created worktree refuses to dispatch, and so does one whose
environment carries that flag.

## Where it writes

| Path (repo root) | What |
|---|---|
| `.worktrees/<session-id>/` | one worktree per dispatch. Created with `git worktree add`, never reused; an existing target is refused |
| `.agent-bus/audit/ledger.jsonl` | append-only, mode 0600, one record per dispatch or reply. Each record holds `prev_hash` and `hash` (SHA-256), so `bridge_query_audit_log {"verify_chain": true}` detects edited, deleted or reordered lines. New records omit prompts, replies, worker output, and free-form failure details; only metadata and a derived escalation flag are stored. Queries project both new and legacy records through explicit metadata fields without returning extra stored fields; legacy records remain on disk and can contain secrets. Chain verification uses the original records |
| `.agent-bus/workers/<session-id>.json` | marker file for the recursion guard |

Both directories are gitignored at the repository root. The bridge never deletes
a directory except through `git worktree remove`.

## red-team-critical activation

A `red-team-critical` dispatch is admitted only when one of these holds:

- **RC-1 / RC-2.** A `context_files` entry that exists in the repository
  (canonicalized via `realpath` before prefix evaluation), or a path changed on
  the requested existing `branch`, falls under the core-crypto (RC-1) or
  key-custody (RC-2) prefixes in `src/gate/activation.ts`. Prompt text is never
  inspected.
- **RC-3.** `escalation_task_id` names a completed, zero-exit, in-process
  `red-team` run tracked by this bridge instance (and recorded in a valid
  audit-ledger hash chain) whose `stdout` contains a line-anchored structured
  `ESCALATE:` or `SEVERITY:` marker (`P0`, `P1`, `CRITICAL`, or `HIGH`).
  Escalations are single-use (consumed on RC-3 admission) and bound to the
  originating branch when `branch` is specified; disk-only or forged ledger
  entries are refused.
- **RC-4.** None of the above holds, and a human approves through **MCP
  elicitation** (`elicitation/create`, a yes/no form). If the MCP client does
  not declare the elicitation capability, the request errors or times out (5
  minutes), or the human declines, the dispatch is refused.

The audit record stores the criterion that admitted the dispatch.

RC-1 and RC-2 rest on paths the caller supplies. They are intent-routing
heuristics, not an authorization boundary. RC-4 is the only criterion that
requires explicit human authorization and cannot be satisfied by a model alone.
