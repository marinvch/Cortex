# Cortex for administrators

For the person who decides whether Cortex may run in an organisation, and who puts it on other
people's machines. The rules about Claude Code and Claude Desktop below are from Anthropic's docs as
read on 2026-12-26; each links to its page. Cortex has not been tested on a managed fleet, so try each
step on one machine first.

## What you are approving

[What it runs, reads, writes and sends](../../README.md#what-it-runs-reads-writes-and-sends) is the
short answer and [Privacy](privacy.md) the long one. A machine needs `git` and Node.js 20 or later,
and on Windows [Git for Windows](install.md#windows).
The plugin installs no packages, no hooks and no mods. `/setup-repo` can offer hooks and CI workflows for
a repository; they are files in that repository, written only after someone picks them.

## 1. Host a copy you have reviewed

Mirror the repository into your own, review a release, and let machines install from there:
[Running from your organisation's fork](install.md#running-from-your-organisations-fork) and
[A private copy](install.md#a-private-copy) have the commands.

The repository holds tests, evals and history an install never uses. To review and host less, build
only what runs, from a checkout of the release:

```bash
node tools/cortex-plugin-build.mjs --out ../cortex-plugin
```

It writes under 512 files, none of 256 KiB or more, and refuses to write if a skill, agent or script
names a path that is not there. The same commit gives the same bytes on any machine, so two people can
build it and compare; it warns if the checkout has uncommitted changes. The folder is a marketplace
too: commit it to your own repository and use that as
the source. If your teams stamp the `cortex-review.yml` workflow, tag that repository `vX.Y.Z` with
Cortex's version, because the workflow clones the tag.

## 2. Pin the version

An unpinned marketplace gives each machine whatever the branch holds that day. A full commit SHA
cannot be moved, by anyone:

```json
{ "source": "github", "repo": "your-org/cortex", "ref": "<full 40-character commit SHA>" }
```

A pin to a commit [needs Claude Code 2.1.324 or later](https://code.claude.com/docs/en/plugins/marketplace-reference)
on every machine. A tag also works, on older versions too, but a tag can be moved. Cortex's plugin
lives inside its marketplace repository, so this one pin covers both. To upgrade, review the new
release and change the SHA.

## 3. Put it on the machines

**Everyone.** In Claude Code's [managed settings](https://code.claude.com/docs/en/plugins/org), these two
keys register the marketplace and install the plugin when the next session starts. Users cannot turn
it off:

```json
{
  "extraKnownMarketplaces": {
    "cortex": {
      "source": { "source": "github", "repo": "your-org/cortex", "ref": "<commit SHA>" }
    }
  },
  "enabledPlugins": { "cortex@cortex": true }
}
```

If you also set the allowlist `strictKnownMarketplaces`, repeat the same source there, `ref` included:
an entry without a `ref` does not cover a source that has one.

**One repository.** This adds the same two keys to that repository's committed `.claude/settings.json`:

```bash
node index/cortex-shared-plugin.mjs <repo> --write --source your-org/cortex --ref <commit SHA>
```

It enables the plugin and does not install it: each person still runs
`claude plugin install cortex@cortex --scope project` once. An entry already in the file is left as it
is, pin included.

**Machines with no access to your git host.** Build a
[seed directory](https://code.claude.com/docs/en/plugins/org) into the image instead.

## 4. Decide what may leave the machine

- Set `CORTEX_PROFILE=work` on work machines, for example in the `env` block of managed settings. The
  default is `home`, which allows any destination.
- Deploy `~/.cortex/allowed-destinations`. On `work`, a push, pull, clone or tracker request to a
  host that is not on the list is refused, and no list means nothing is approved.
  [Approved destinations](privacy.md#approved-destinations-on-work) has the format.
- Behind a proxy, or with your own certificate, set three variables in the same `env` block:
  [Behind a company proxy](install.md#behind-a-company-proxy). Node ignores `HTTPS_PROXY` without them.

These settings guide Cortex's own code. They are not a sandbox: Claude can still run any command your
Claude Code permissions allow. Use Claude Code's own permission and sandbox settings for that.

## If your policy restricts MCP servers

Cortex's plugin starts a local MCP server with `node`. Several policies stop it:

| Policy | What happens to Cortex's server |
|---|---|
| Claude Code: a [`managed-mcp.json`](https://code.claude.com/docs/en/managed-mcp) file is deployed | It does not load. Plugin servers are suppressed |
| Claude Code: `allowedMcpServers` is set | It loads only if an entry matches it. An entry for a local server is the exact command, and an installed plugin's path differs per user and per version |
| Claude Code: `strictPluginOnlyCustomization` covers `mcp` | It loads: plugin servers are the ones still allowed |
| Enterprise Admin Console: [**Allow local MCP servers** is off](https://claude.com/docs/third-party/claude-desktop/admin-console-claude-code-reference) | It does not start in Claude Code either: the terminal, VS Code, `claude -p` and Agent SDK apps follow the switch when the developer is signed in to your organisation (Claude Code 2.1.335 or later). A plugin from your own marketplace is no exception |
| Claude Desktop: [`isLocalDevMcpEnabled` is `false`](https://claude.com/docs/third-party/claude-desktop/extensions), a key [the sample HIPAA policy](https://claude.com/docs/cowork/hipaa-setup) also sets | It does not load in the app when the plugin came from a marketplace, your own included. This key reaches the app only; the console switch above reaches the terminal too |

**The message people see** when the console switch is off is `Your organization blocks MCP servers that run on
this computer`, or `limited by your admin` beside `cortex` in `/mcp`. Nothing is broken on their machine, and
reinstalling changes nothing. The rituals still work; [below](#what-still-works-without-the-server) is what
replaces the server.

**To keep only Cortex's server running with that switch off**, add its exact command to `allowedMcpServers` in
the JSON on the console's **Claude Code** page. An installed plugin's folder is
`~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`, so for macOS and Linux:

```json
{
  "allowManagedMcpServersOnly": true,
  "allowedMcpServers": [
    { "serverCommand": ["node", "${HOME}/.claude/plugins/cache/cortex/cortex/<version>/mcp/server.js"] },
    { "serverUrl": "*" }
  ]
}
```

- `serverUrl` `*` keeps every remote server you have not blocked. Replace it to allow only some.
- On Windows begin the path with `C:/Users/${USERNAME}`, with forward slashes.
- An entry that uses `${CLAUDE_PLUGIN_ROOT}` does not match. **The version is in the path, so change the entry with
  every Cortex update**, or the server stops. A [pinned version](#2-pin-the-version) makes that one step of the upgrade.
- The list is ignored if **Allowed plugin MCP servers** on the console's Connectors page is filled in, and it
  replaces an `allowedMcpServers` list the computer already has: copy those entries over first, and then leave
  out the `serverUrl` `*` entry, which would allow every remote server that list kept out.

Cortex has not been tested under this policy. The rules are from Anthropic's pages; the entry follows their
example.

**To allow it in Claude Code with no console**, define the server in `managed-mcp.json` yourself, pointing at a copy
only administrators can change. Users then start Claude Code at the root of the repository:

```json
{
  "mcpServers": {
    "cortex": {
      "command": "node",
      "args": ["/opt/cortex/mcp/server.js"],
      "env": { "CORTEX_ROOT": ".cortex" }
    }
  }
}
```

**The organization plugins directory** (`org-plugins/`) is a Claude Desktop feature for third-party
providers. Local servers of the plugins in it start even when `isLocalDevMcpEnabled` is `false`. It is
only a partial answer for Cortex:
[Code sessions do not load skills, agents or hooks from it](https://claude.com/docs/third-party/claude-desktop/organization-plugins),
so the rituals would be missing where people work on code. It also reads servers from a `.mcp.json`
file in the plugin's folder, and Cortex declares its server in `plugin.json`, so you would add that
file yourself. Nobody has tested Cortex there. Use a marketplace for Code sessions.

### What still works without the server

The rituals are instructions and scripts, and the context files are plain files in the repository.
Indexing, the findings report, setup, review, change impact and the repo map do not use the server.
What the server adds has a command for most of it. Run these from the repository root, where
`<cortex>` is your copy:

| Server tool | Without it |
|---|---|
| `remember` | `node <cortex>/index/cortex-memory.mjs append "text"` |
| `recall_memory` | `node <cortex>/index/cortex-memory.mjs recent`, or read `.cortex/memory/` |
| `graph` | `node <cortex>/mcp/cortex.js graph stats` (and the other operations it lists) |
| `ask`, `inbox`, `answer`, `contract` | the same words after `node <cortex>/mcp/cortex.js`, with `CORTEX_ROOT=.cortex` set |
| `catch_me_up` | `node <cortex>/mcp/cortex.js catch-up --since <YYYY-MM-DD>` |
| `recall`, `capture`, `list_projects`, `get_project_context` | no command. Claude can still search and read the files |

The secret scan and the approved-destination check are in the scripts too, so these commands keep them.

## Check it on one machine

1. `claude plugin list` shows `cortex` and the version you pinned.
2. `/mcp` in a session shows the `cortex` server as connected, or not listed if you blocked it.
3. In a test repository, `/cortex:setup-repo` prints its findings and stops to ask before it changes anything.

## Remove it

Set `"cortex@cortex": false` in managed `enabledPlugins`; that blocks it at every scope. Repositories
keep what was written into them until someone runs
[`cortex remove`](what-lands.md#checking-and-removing-a-delivery).
