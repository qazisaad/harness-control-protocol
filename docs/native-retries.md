# Native retry observations

A profile advertising `native_retry_observations: "session"` can publish `native.retry.updated` with a public `HarnessNativeRetryObservation`. It reports an observed retry, rather than an app command or permission to replay a prompt. The runner requires an initialized live native conversation owner.

The observation preserves native attempt count, maximum retries, retry delay, HTTP status (including null when no response arrived), a bounded error code and optional first-response timeout measurements. `max_retries` keeps the native meaning; it is not renamed to total attempts. Missing first-response measurements remain absent. Raw native error descriptions, headers and credentials do not enter the contract.

The current scope is explicitly `session` with `correlation: "unattributed"`; the event cannot contain `turn_id`. Claude's installed SDK retry frames have no originating prompt or child identifier. A notice may concern background work even while another root is active. Consumers can display native session retry progress without treating it as a terminal root failure or moving it onto the newest user message. A later reply proves only the reply's own correlation, not which uncorrelated retry it resolved; there is no fabricated recovery event.

Claude interactive projects recognized SDK error codes after initialization, including between roots. Repeated identical item identities are deduplicated. Conflicting reuse and bounded registry overflow fence the owner; malformed evidence emits a bounded warning without making arbitrary native strings public. Another native session's frames fail ownership checks. Other profiles do not advertise this path unless implemented.

Validation uses installed SDK types, native message-stream fixtures, protocol/schema conformance and the independent packed WebSocket consumer. It does not deliberately induce provider throttling or claim a live retry was observed.

## Turn liveness

Retry observations stay session-scoped, but the runner's per-turn liveness owner (`NativeTurnMonitor`) also uses them. A Codex `error` notice with `willRetry` for the active native turn, or a Claude `api_retry` frame while the active root has no running tool or pending user decision, starts a fixed 10-minute retry budget from the first notice. Only model output clears it; repeated notices cannot extend it. When it expires the turn fails with `native_retry_exhausted` and `exit_reason: "timeout"`. Separately, a turn that sends no native frame for 10 minutes while no tool, command or user decision is pending fails with `native_turn_unresponsive`. Running tools and pending decisions suspend the silence clock, so long legitimate work is never ended by it. Both stops go through the same abort path as a user cancel. A cancelled or failed turn whose prompt the native agent never recorded carries `final_output.prompt_dropped: true`.
