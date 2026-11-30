# Release 0.9.0

Adds `hcp-runner setup <control-plane-url>`: one app-pinned command discovers coding agents, reuses saved setup, opens browser approval, updates the managed runtime, and starts a verified background service on macOS/Linux. Windows remains in the terminal; `--foreground` chooses terminal mode explicitly. Node.js 22+ remains required.

Updates use the existing side-by-side installation and reconnect/rollback gate. Existing services are restored if pairing fails. Setup never kills a terminal runner; its owner must stop it first. Service mutations are serialized because every installed service uses the shared runtime pointer. Stop/reinstall now waits for the old connection owner to exit after the OS accepts the stop request.

Protocol and SDK wire contracts are unchanged. All three packages retain one coordinated release version. No desktop companion, browser native integration, or new database migration is included.
