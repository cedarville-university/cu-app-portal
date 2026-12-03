# CU Launch plugin release evidence

Record safe identifiers and outcomes only. Leave a gate pending until its evidence exists. Never include tokens, credentials, environment values, or raw provider payloads.

| Release identity | Value |
| --- | --- |
| Reviewed backend commit | |
| Required database migration version (or none) | |
| Deployed backend commit / deployment run | |
| Publishing worker image / deployment run, when affected | |
| MCP server version | |
| Tool-catalog revision | |
| Normalized catalog SHA-256 | |
| Reviewed plugin package version | |
| Workspace sync time | |
| Fresh host chat verification time | |

| Gate | Status | Safe evidence |
| --- | --- | --- |
| Relevant tests and production/worker builds | Pending | |
| Backend deployment and ordinary portal health | Pending | |
| Authenticated deployed discovery matches reviewed catalog | Pending | |
| Reviewed plugin package synced without changing identity/sharing | Pending | |
| New tools visible in a fresh pilot chat | Pending | |
| Safe authorized read/validation denial in that host | Pending | |
| Approved disposable-app scenario and denied-access checks | Pending | |

The release verifier reports backend verification and leaves `pluginHostVerified: false`. Record host evidence here separately. An unchanged active chat catalog is not proof that backend deployment failed; a passing backend digest is not proof that the host refreshed.

Record operator initials, timestamps with timezone, outstanding limitations, and any rollback decision. Do not delete pilot resources without the separate applicable deletion approval.
