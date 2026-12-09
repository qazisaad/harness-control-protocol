# 0.11.0

Protocol, SDK and runner are released together at 0.11.0. The wire version remains `hcp.v0`. This release replaces native instruction roles with explicit instruction placements, a **breaking** change to the session start payload and provider capabilities, so **`protocol_schema_sha256` changes**.

## Breaking: instruction placements replace instruction roles

The old contract named a native role (`instructions: {system?, developer?}` or a plain string, gated by `instruction_roles`). A role meant different things per driver: `system` replaced the base prompt for Claude and Codex but was appended to the agent's base prompt by OpenCode, and the plain string meant append for Claude, developer instructions for Codex and was rejected everywhere else. A control plane could not tell from capabilities whether a driver could replace its built-in prompt.

### Protocol

- `harness.session.start.instructions` is now `{text, placement}`. `text` is 1 to 131072 characters. `placement` is `append` or `replace`. The role object and the plain-string form are removed and rejected by strict parsers.
  - `append` delivers the text in addition to the harness's native base prompt.
  - `replace` makes the text the entire native base/system prompt, removing the harness's built-in prompt.
- `execution_capabilities.instruction_roles` is removed. `execution_capabilities.instruction_placements` lists the placements a provider delivers (one or two unique values). Omission means the provider accepts no instructions.
- New exports: `HarnessInstructionPlacement`, `HARNESS_INSTRUCTION_PLACEMENTS` and `harnessInstructionPlacementSchema`. `HarnessInstructions` is now `{text: string; placement: HarnessInstructionPlacement}`.

### Runner

- Start validation rejects instructions whose placement the adapter does not advertise with `instruction_placement_unsupported`, before any native launch. This replaces `instruction_role_unsupported` and `instructions_unsupported`.
- Custom adapters declare `instructionPlacements` instead of `instructionRoles`.
- Text and placement are both part of the continuation and idle configuration-transition binding. Changing either fails with `native_continuation_binding` or `native_configuration_transition_binding`.

| Driver | Placements | `append` | `replace` |
| --- | --- | --- | --- |
| Claude | `append`, `replace` | `claude_code` preset with the text appended | the text is the whole system prompt |
| Codex | `append`, `replace` | native developer instructions; base instructions untouched | native base instructions; developer instructions empty |
| OpenCode | `append` | native `system` field, confirmed by admitted-message readback | rejected |
| Antigravity, ACP agent | none | rejected | rejected |

Omitting instructions keeps native defaults on every driver.

### Migrating

| Before | After |
| --- | --- |
| `"text"` sent to Claude | `{text, placement: "append"}` |
| `"text"` sent to Codex | `{text, placement: "append"}` |
| `{system: text}` sent to Claude or Codex | `{text, placement: "replace"}` |
| `{system: text}` sent to OpenCode | `{text, placement: "append"}` |
| `{developer: text}` sent to Codex | `{text, placement: "append"}` |
| `{system, developer}` sent to Codex | no single equivalent; send one `{text, placement: "replace"}` that contains both |

Retained native conversations started with the old shape cannot be resumed under the new binding. Start a new conversation, or retire and reopen it with the new instructions.

## Also in this release

- **Event retention until commit.** Control planes may send `host.events.committed` with the resume cursor shape after each durable commit. Runners that advertise the `committed_event_cursor` hello capability then keep every later event for replay, up to 8,192 per session, so a reconnect in the middle of a long streamed turn no longer hits a retention gap. `host.accepted.resume` advances the cursor without opting in, so control planes that never commit keep the plain 512-event window. The SDK adds `HcpHostConnection.commitEvents`, gated on the capability. See [reliability and snapshots](../reliability-and-snapshots.md).

## Upgrade together

- `protocol_schema_sha256` is now `65b30df18ab790b400c91f30943e014b1f9b9d0587ad9ca109cce3b7b8b2b43c`. A control plane that pins the digest must move its pin, its generated schema and its runner install command to 0.11.0 in one release, and must send the new instructions shape only to 0.11.0 runners.

No database migration is included.
