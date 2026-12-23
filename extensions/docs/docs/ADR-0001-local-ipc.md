# ADR 0001: Native Messaging with a user-private Unix socket

Status: Accepted for the feasibility milestone.

## Context

The extension, MCP server, and bridge require authenticated local communication. The alternatives considered were an authenticated loopback HTTP service and Chrome Native Messaging.

## Decision

Use Chrome Native Messaging between the extension and a narrow native proxy. The proxy and MCP server connect to a bridge daemon through a Unix domain socket created inside the current user's application-support directory with owner-only permissions.

Each socket connection authenticates its initial `hello` handshake with a capability token retrieved from the operating system credential store. Subsequent requests use that authenticated connection and do not repeat the token. Native host origin is validated against the configured exact extension origin. Message size, shape, method, and properties are validated before routing.

## Rationale

- No listening TCP port or browser-origin surface.
- Chrome enforces the Native Messaging extension allowlist.
- The user-private socket gives the MCP process and extension proxy a shared, bidirectional coordination point.
- The daemon can serialize Zotero transactions and persist non-content idempotency state.

## Consequences

- Installation is more involved than a loopback HTTP server.
- A long-lived Chrome port is required while agent-driven insertion is available.
- The native host manifest must be generated from the actual unpacked or Store extension ID; no sibling extension ID is reused.

## Rejected alternative

An authenticated `127.0.0.1` HTTP service was simpler to inspect but added a network listener, CORS/origin handling, and a larger request surface. It may be reconsidered only with a separate threat-model update.
