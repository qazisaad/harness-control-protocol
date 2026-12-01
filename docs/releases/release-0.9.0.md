# Release 0.9.0

Native approvals now carry every decision the providers offer, so a control plane can show the same choices as the native app.

## Protocol

- `allowed_decisions` and approval responses add `accept_always` and `decline_always`. They apply a rule the native agent proposed and keeps beyond the current session. `cancel` still declines and interrupts the native turn.
- `approval.requested` adds optional `decision_labels`: provider wording for an offered decision, such as the exact rule an always decision saves. Labels may name offered decisions only.
- Rejection feedback is accepted with `decline`, `decline_always` and `cancel`.
- The decision list is exported once as `HARNESS_APPROVAL_DECISIONS` / `harnessApprovalDecisionSchema`.

The wire version remains `hcp.v0`. Strict pre-0.9 parsers reject the new decisions and labels, so a control plane must use the 0.9.0 schema before admitting runners that offer them.

## Runner

Remembered decisions (`accept_for_session`, `accept_always`, `decline_always`) are offered only when the provider advertised them and the session runs under a non-isolated execution profile. HCP never composes a native rule; it returns the provider's own proposal.

- **Codex:** proposed exec-policy amendments and network-policy allow amendments become `accept_always`, and network deny amendments become `decline_always`, each labeled with its command prefix or host. Permission requests offer `accept_for_session` with native session scope.
- **Claude:** the narrowest proposed saved-settings allow rule for the requested tool becomes `accept_always`, labeled with the rule and its settings scope. Session rules keep `accept_for_session`.
- **ACP:** option names label each decision. `allow_always` and `reject_always` map to `accept_always` and `decline_always`. ACP's single isolated profile does not offer them.
- **OpenCode:** the remembered session decision is labeled with its native patterns.

No database migration is included.
