# Release 0.8.2

Native approvals and questions now wait up to seven days for a person, as they would in a native client. They previously expired after five minutes, and a first turn's requests also expired at its start's `not_after`. A start's `not_after` now limits only when its first turn may begin. The consuming app owns its execution deadlines and cancels the turn when one passes; the seven-day bound only stops an abandoned request from holding the provider turn forever.

A consumer that rejected request lifetimes beyond its own deadline must accept the longer lifetime before its runners update. P2A does this by pausing a turn's working deadline while a person answers.

Protocol and SDK wire contracts are unchanged. MCP tool reviews keep their lease-bound lifetime. No database migration is included.
