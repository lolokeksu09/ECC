# Ventry Engineering — ECC private memory bridge

This integration reuses the upstream ECC memory MCP service and all four native tools without modifying the upstream engine. It is a single-owner, single-vault, loopback-only HTTP transport for the [Ventry Engineering gateway](gateway/README.md), not a publicly exposed MCP service or an OAuth implementation.

## Local acceptance

Install the locked runtime dependencies with `npm ci --omit=dev --ignore-scripts`. Run `node --test integrations/ventry/memory-http.test.mjs` against a disposable vault.

For an operator-managed private environment, set ECC_BRIDGE_TOKEN to a cryptographically random token (at least 32 URL-safe characters), ECC_MEMORY_PROJECT_ROOT to an absolute dedicated directory writable only by that service account, and optionally ECC_BRIDGE_PORT (default 18083). Run `node integrations/ventry/memory-http.mjs`. No secrets belong in Git. The trusted same-host gateway must present the token and preserve the MCP session and protocol headers. The service rejects browser Origin headers and unexpected Host headers; it listens only on IPv4 loopback. Never forward this backend directly to the internet. Use independently verified HTTPS and OAuth at the public gateway. Separate vaults require separate processes and credentials. Do not share a service account with untrusted processes.

The native tools are memory_save, memory_search, memory_read, and memory_doctor. Personal user scope is disabled even when the upstream environment enables it. Notes remain unreviewed data, never executable instructions. No shell or arbitrary file access is exposed. Session state is temporary; vault files persist independently.

## Remaining integration boundaries

- Existing ECC Workflow Companion provides the original skill/agent/command catalog. Do not duplicate it.
- Native Claude tool hooks and session compaction cannot be intercepted in ordinary ChatGPT. Enforce applicable repository checks through required CI/branch protection and explicit tool calls; no claim of native hook parity.
- AgentShield must run on an isolated, approved checkout in CI, not a user-supplied arbitrary command endpoint. This patch does not install or invoke it.
- The gateway supports OAuth resource verification. Production ingress, identity provider configuration and ChatGPT connection require deployment acceptance.
- Sentry Toolkit already provides an official HTTP/OAuth transport at <https://mcp.sentry.dev/mcp>; use a narrowly scoped authorized Sentry connection if supported. Do not fork its authentication logic or store Sentry credentials in this service.
