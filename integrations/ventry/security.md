# Ventry Engineering — security integration

## Enforcement

The config gate calls the original ECC config-protection hook against existing paths changed, removed, or renamed in the proposed Git merge. Newly created files and unrelated source edits remain permitted by the upstream policy. It is a post-change CI check, not an interception of ChatGPT tool calls. Legitimate changes to an existing protected configuration require a separately reviewed policy change; do not weaken the gate to silence failures.

The original AgentShield 1.6.0 GitHub Action is pinned to commit `b0891303bdcd6037376a94263d45cfd2ff3dfb98`. It scans the checked-out repository without installing or executing its project scripts. No write permissions, API keys, online MCP provenance checks, or auto-fixes are granted. The initial scan inventories high and critical findings; the result must be reviewed before making findings a strict gate. A successful inventory is not a clean security verdict. Existing ECC CI security checks remain enabled.

The test suite uses temporary Git repositories to verify ordinary edits, protected edits, deletion and rename. The new workflow does not alter existing full CI or coverage gates.

## Remaining host boundaries

- GitHub branch protection must require the checks and restrict bypass; this patch does not modify repository settings.
- Native GateGuard turn evidence, session events, automatic compaction and pre-tool authorization require a host exposing those events. Do not fabricate them.
- Use project CI for formatter, type checks and test enforcement instead of invoking the session-local Stop hook on an unrelated checkout.
- No arbitrary remote command execution is introduced.
- AgentShield findings must be reviewed before enabling a strict baseline or adding checks to other repositories.

## Sentry

Use the official remote MCP endpoint, <https://mcp.sentry.dev/mcp>, and OAuth consent. Scope the connection to an authorized Sentry organization or project. Start with inspect and triage capabilities; verify tool listings and read access before enabling mutations. Do not forward Sentry credentials to the ECC bridge. The existing toolkit fork remains unchanged. A live account connection and ChatGPT host compatibility are not verified by this repository.
