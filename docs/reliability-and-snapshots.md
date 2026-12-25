# Reliability And Snapshots

HCP uses at-least-once command and event delivery. A control plane may resend a command or receive the same event more than once. The runner makes those retries safe by persisting event windows and settled idempotency receipts before it sends their corresponding network messages.

## Command Acceptance

`hcp.command.ack` means the runner accepted responsibility for a command. It does not mean the provider turn or local action completed.

```text
Control plane sends harness.turn.send
  -> runner validates and reserves the turn identity
  -> runner persists the command ACK receipt
  -> runner sends hcp.command.ack
  -> runner emits sequenced turn.started and terminal events independently
```

If the same command ID and payload arrive again within the receipt retention window, the runner returns `duplicate: true` without executing it again. A reused command ID with a different payload is rejected. Settled command and local-action receipts are retained for at least 24 hours by the default store.

A local action that can change the machine (file write or patch, shell, dev server) also has a receipt saved before it runs. If the runner stops before it saves the result, a repeated request returns `local.action.error` with `error.details.outcome: "unknown"` and `retryable: false`. The action may have taken effect, so the runner never runs that request ID again within the retention window. Reads are repeated instead. A control plane that wants to try again must check the machine and send a new request ID.

## Cursor Ownership

Cursor direction is explicit:

```text
Runner host.hello
  -> advertises retained_events ranges
Control plane host.accepted
  -> supplies resume.last_event_sequence values it durably applied
Runner
  -> replays events after each supplied sequence
```

The runner never claims to know what the control plane persisted. The control plane must advance its cursor only after its event projection and cursor update are durably committed together.

During a connection, a control plane may also send `host.events.committed` with the same per-session cursor shape, after each durable commit. A runner that lists the `committed_event_cursor` hello capability then keeps every event after that cursor for replay, beyond its usual recent-event window, up to a hard bound (8,192 events per session by default). This covers a disconnect in the middle of a long streamed turn: events the control plane received but had not yet committed are still replayable from its last cursor. Send it only to runners that advertise the capability (`HcpHostConnection.commitEvents` checks this), and never for a cursor that is not yet durable. A runner whose control plane never sends it keeps the plain recent-event window.

When a requested cursor is outside the advertised range, the runner sends `host.replay.unavailable`. This message is deliberately outside the per-session event sequence, because a missing sequence cannot safely report its own gap. The control plane can request `harness.session.snapshot`, recover through another durable source, or mark the session uncertain.

## Snapshot Omission Semantics

A session snapshot is a retained canonical event slice. It is not product chat storage.

- `completeness: "complete"` always starts at sequence 1 and uses `omission_semantics: "replace"`.
- `completeness: "partial"` uses `omission_semantics: "preserve"` and cannot delete omitted projected state.
- A partial snapshot names `retention_gap` or `size_limit`; either reason means the control plane must preserve state it cannot see.
- `tombstones` are the only deletion signal inside a partial projection.
- Snapshot events are contiguous, belong to one session, and end at `through_sequence`.

Control planes should reduce snapshot events through the same production event reducer used for live and replayed `harness.event` messages.

`HcpSessionEventReducer` in `@harness-control/protocol` is the reference implementation. It classifies each event as applied, duplicate, gap, or conflict; applies complete snapshots as replacement; applies partial snapshots as preservation-only deltas; returns tombstones to the caller's entity projector; and produces the cursor for the next `host.accepted` message. The mock control plane uses this reducer rather than a separate test-only projection.

## Durable Runner State

The CLI uses an atomic JSON state store at:

```text
~/.hcp-runner/state/<runner-id>.json
```

Set `state_path` in runner config to override that location. The file contains retained session events, command receipts, and local-action receipts. It does not contain provider credentials, product messages, workflow queues, or full terminal history.

While the runner works, each change is appended as one line to `<state file>.journal` instead of rewriting the whole file, so an event costs the same no matter how much history is retained. A write is complete before the runner sends the event. The journal is folded into a new state file once it outgrows it, and when the runner stops cleanly. The state file names the journal that belongs to it, so a journal left by an earlier file is never applied, and a last line cut off by a crash is ignored. Copy or move both files together, and only while the runner is stopped.

A runner older than this format refuses a state file whose journal is still open (`version: 2`) rather than losing receipts. Stop the newer runner cleanly before going back; it leaves a `version: 1` file that every release reads.

If the state file is malformed, startup fails rather than silently discarding idempotency history. Applications embedding `HarnessSessionManager` can inject a `RunnerStateStore`; the default in-memory store is intended for tests and short-lived embedding only.
