# 0036. A shared server checks the organisation's own tokens, and only reads

**Date:** 2026-12-28
**Status:** proposed · issue #720. No code is written until this is accepted.

## Context

The MCP server speaks stdio, so every developer runs their own copy over their own clone. A team that wants
one knowledge service in every IDE cannot host it.

Going from a child process to a network service changes who is asking. Over stdio the caller is the person
whose machine it is, and file permissions already decided what they may read. Over HTTP the server decides.
Today it has no notion of a caller at all: a team-brain is readable as a whole or not at all.

What the outside world looks like, read on 2026-12-28:

- The current MCP revision is [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28). Its
  HTTP transport, Streamable HTTP, has no sessions and no handshake. `mcp/lib/stdio.js` speaks 2025-06-18 and
  older, so a new transport is also a new protocol revision.
- Authorization is optional there. A server that has it is an OAuth 2.1 resource server: it "**MUST** validate that access tokens were issued specifically for them as the
  intended audience", publishes protected resource metadata (RFC 9728), and never passes a client's token on
  ([authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)).
- **The specification says nothing about a proxy that signs people in on the server's behalf.**
- Claude Code, VS Code and Cursor document remote HTTP servers with OAuth. The extension for sign-in managed by
  an identity provider is stable, and the published client table shows no client that supports it.

## Decision

1. **Stdio stays the default, and HTTP is off unless it is started by name** (`cortex serve --http`) with an issuer,
   an audience and a role file. Any of the three missing is a refusal to start, never an open server.
2. **The server checks the organisation's access tokens itself**, as an OAuth resource server. For each request it
   verifies signature, issuer, audience and expiry against the identity provider's published keys. `node:crypto`
   does that, so [ADR 0004](0004-no-runtime-dependencies.md) stands. Cortex issues no token, holds no
   password and keeps no session.
3. **It only reads.** `recall`, `graph`, `contract` and `inbox` are served. `capture`, `remember`, `ask` and
   `answer` are not in the tool list: they commit under an author, and a shared process would sign for everyone.
   Writing stays on the developer's machine, where [ADR 0033](0033-a-decision-needs-a-name-on-the-roster-and-that-is-not-authentication.md) holds.
4. **A role file maps the provider's groups to projects.** It lives in the team-brain and changes by pull request. No
   matching group reads nothing. The filter is applied where notes are loaded, before anything is ranked or
   counted, so a refused project does not show in a result, a total or an error.
5. **Every call writes one audit line**: time, the token's subject, the tool, the projects read, how many results,
   and allowed or refused. Never the question or the content, because the log would become a second copy
   of the knowledge with weaker rules. A line that cannot be written refuses the call.
6. **It listens on localhost unless told otherwise**, checks `Origin`, and expects TLS to end in front of it. It refuses to
   start on a `home` or `lab` profile.

## Threat model

| Threat | What stops it |
|---|---|
| A caller with no or another service's token | Every request is verified, and a token for another audience is a 401 |
| A signed-in person reading a project that is not theirs | Decision 4. The server's checkout is not reachable any other way |
| A forged identity header | No header names a caller. Only the token does |
| A web page reaching a local server (DNS rebinding) | `Origin` is checked, and the default is localhost |
| A stolen token | Short life and expiry are the provider's. The server stores none and logs none |
| Someone who left keeps reading | The token expires, and the role file names groups, not people |
| A note that carries instructions to the reader's agent | Unchanged: results are marked as other people's text, as over stdio |
| The server's host is taken over | **Not stopped.** It can read the whole team-brain. It holds a read-only deploy key, so it cannot change it |
| Who reads what is itself sensitive | The audit log names people. The organisation sets who sees it and how long it is kept |

## Alternatives rejected

| Option | Why not |
|---|---|
| Trust a header set by a sign-in proxy | Anyone who reaches the port past the proxy is whoever they say they are. The specification does not cover it either. A proxy may still stand in front, for TLS and network rules. |
| One shared token | It cannot tell people apart, so there are no roles, no useful audit, and one leak is everybody. |
| Cortex signs people in | A password store and a login page in a tool that has none. The organisation has both already. |
| Serve the write tools too | Every commit would come from the service, and an ask or a decision could not be traced to a person. |
| Dynamic client registration | Deprecated in the current revision. Clients are registered with the provider ahead of time. |
| Rely on the enterprise sign-in extension | No client is listed as supporting it. It can be added later without changing decision 2. |
| Git access is enough, host nothing | It is, for most teams, and stays the recommendation. This is for people who have an IDE and no clone. |

## Consequences

- Cortex would run a network service for the first time. A mistake in the role filter leaks another team's
  notes, so that filter needs its own tests and an outside review before a release.
- Both protocol revisions have to be served, because a client that knows only the older one fails against the new.
- Roles are only as fine as projects. A note that some of a project's readers must not see does not belong in it.
- Not every provider puts groups in an access token, and a client refuses one that does not announce PKCE. Both have to
  be checked against the organisation's provider before anything is built.

## Open before this is accepted

- Which organisation will try it, and with which identity provider. Without one, this stays a design.
- Whether reading by project is fine enough for them.
